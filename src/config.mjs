import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { displays, fields, locales, MAX_SCREENSHOTS } from "./apple.mjs";
import { checkCaption, localized } from "./text.mjs";
import { sha256 } from "./png.mjs";

export const CONFIG_FILE = "shotproof.config.json";

const hex = /^[0-9A-Fa-f]{6}$/;
const layouts = ["caption-top", "caption-bottom", "none"];
const fonts = ["default", "rounded", "serif"];
const stepKinds = ["tap", "wait", "scroll", "link"];
// Where "export --to eas" puts an image, below its target directory, and the
// pattern that recognises such a path in the store file. They have to agree:
// the approval ignores paths that match.
export const easImagePath = ({ locale, device, index, screen, sha256 }) =>
  `${locale}/${device}/${index}-${screen}-${sha256.slice(0, 8)}.png`;
export const exportedPath = new RegExp(
  `/[A-Za-z]{2,3}(-[A-Za-z0-9]+)*/(${Object.keys(displays).map((d) => d.replace(".", "\\.")).join("|")})/\\d{2}-[a-z0-9][a-z0-9-]*-[0-9a-f]{8}\\.png$`,
);
const keys = [
  "app", "metadata", "out", "locales", "devices", "appearance", "theme", "screens", "launchArgs", "kidsCategory", "build",
];

// Node's message for invalid JSON quotes the text around the fault, which in
// a store file can be the demo account's password.
const readJson = (file) => {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    throw Error(`Cannot read ${file}: ${error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    // Node does not always say where.
    const at = /position (\d+)/.exec(error.message)?.[1];
    const line = at === undefined ? "" : `, near line ${text.slice(0, Number(at)).split("\n").length}`;
    throw Error(`${file} is not valid JSON${line}. An editor that checks JSON shows where.`);
  }
};

const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// What "shotproof init" writes. A run with these left in would build the app
// and only then fail.
const PLACEHOLDER = { expect: "Text that is visible on the first screen", caption: "What the app does\nin two short lines" };

function checkTarget(value, where, localeList, problems) {
  if (plain(value) && typeof value.id === "string" && value.id.trim()) return;
  if (value === undefined) return void problems.push(`${where} is required`);
  if (typeof value !== "string" && !plain(value))
    return void problems.push(`${where} must be a text, a map from locale to text, or { "id": "testID" }`);
  if (value === PLACEHOLDER.expect)
    return void problems.push(`${where} is still the placeholder from "shotproof init". Replace it with a text that screen shows`);
  for (const key of plain(value) ? Object.keys(value) : [])
    if (!localeList.includes(key)) problems.push(`${where} has a text for "${key}", which is not in locales`);
  for (const locale of localeList) {
    const text = localized(value, locale);
    if (typeof text !== "string" || !text.trim() || /[\r\n]/.test(text))
      problems.push(`${where} has no text for ${locale}`);
  }
}

const closest = (locale) => {
  const language = String(locale).toLowerCase().split(/[-_]/)[0];
  return Object.keys(locales).find((code) => code.toLowerCase() === language) ??
    Object.keys(locales).find((code) => code.toLowerCase().startsWith(language + "-"));
};

export function validate(config) {
  const problems = [];
  if (!Array.isArray(config.launchArgs) || config.launchArgs.some((arg) => typeof arg !== "string"))
    problems.push("launchArgs must be a list of strings");
  // A misspelt key would otherwise be ignored without a word.
  const strangers = (where, value, known) => {
    for (const key of Object.keys(value ?? {}))
      if (!known.includes(key)) problems.push(`${where} has an unknown key "${key}". Known: ${known.join(", ")}`);
  };
  strangers("build", config.build, ["env", "passEnv", "scheme", "configuration"]);
  strangers("theme", config.theme, ["background", "text", "accent", "frame", "layout", "font", "brand"]);
  const { env, passEnv, scheme, configuration } = config.build;
  if (!env || typeof env !== "object" || Object.values(env).some((v) => typeof v !== "string"))
    problems.push("build.env must map names to strings");
  if (!Array.isArray(passEnv) || passEnv.some((name) => typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
    problems.push("build.passEnv must list environment variable names");
  for (const [key, value] of [["scheme", scheme], ["configuration", configuration]])
    if (value !== undefined && (typeof value !== "string" || !/^[\w .+-]+$/.test(value)))
      problems.push(`build.${key} must be a plain name`);
  const strings = (value) => Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === "string");
  const list = strings(config.locales) ? config.locales : [];
  if (!list.length) problems.push('locales must be a list of locale codes, like ["sv"]');
  for (const locale of list)
    if (!Object.hasOwn(locales, locale)) {
      const hint = closest(locale);
      problems.push(`"${locale}" is not an App Store Connect locale.${hint ? ` Did you mean "${hint}"?` : ""}`);
    }
  if (new Set(list).size !== list.length) problems.push("locales lists a locale twice");
  const devices = strings(config.devices) ? config.devices : [];
  if (!devices.length) problems.push('devices must be a list of displays, like ["iphone-6.9"]');
  for (const device of devices)
    if (!Object.hasOwn(displays, device))
      problems.push(`unknown display "${device}". Known: ${Object.keys(displays).join(", ")}`);
  if (new Set(devices).size !== devices.length) problems.push("devices lists a display twice");
  if (!["light", "dark"].includes(config.appearance))
    problems.push('appearance must be "light" or "dark"');
  const theme = config.theme;
  for (const key of ["background", "text", "accent"])
    if (typeof theme[key] !== "string" || !hex.test(theme[key]))
      problems.push(`theme.${key} must be six hex digits in quotes, like "1F2A44"`);
  if (typeof theme.brand !== "boolean") problems.push("theme.brand must be true or false");
  if (theme.frame != null && (typeof theme.frame !== "string" || !hex.test(theme.frame)))
    problems.push('theme.frame must be six hex digits in quotes, or null for no outline');
  if (!layouts.includes(theme.layout))
    problems.push("theme.layout must be one of " + layouts.join(", "));
  if (!fonts.includes(theme.font)) problems.push("theme.font must be one of " + fonts.join(", "));
  if (!Array.isArray(config.screens) || !config.screens.length)
    problems.push("screens must list at least one screen");
  else if (config.screens.length > MAX_SCREENSHOTS)
    problems.push(`the App Store takes at most ${MAX_SCREENSHOTS} screenshots per display`);
  const ids = new Set();
  for (const [index, screen] of (Array.isArray(config.screens) ? config.screens : []).entries()) {
    const where = `screens[${index}]`;
    if (!screen || typeof screen !== "object") {
      problems.push(`${where} must be an object`);
      continue;
    }
    strangers(where, screen, ["id", "steps", "expect", "caption"]);
    if (screen.steps !== undefined && !Array.isArray(screen.steps)) {
      problems.push(`${where}.steps must be a list`);
      continue;
    }
    if (typeof screen.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(screen.id))
      problems.push(`${where}.id must use lowercase letters, digits and dashes`);
    else if (ids.has(screen.id)) problems.push(`${where}.id "${screen.id}" is used twice`);
    ids.add(screen.id);
    for (const [n, step] of (screen.steps ?? []).entries()) {
      const kinds = Object.keys(step ?? {}).filter((k) => stepKinds.includes(k));
      if (kinds.length !== 1 || Object.keys(step).length !== 1) {
        problems.push(`${where}.steps[${n}] needs exactly one of ${stepKinds.join(", ")}`);
        continue;
      }
      const [kind] = kinds;
      if (kind === "scroll") {
        if (!["up", "down"].includes(step.scroll))
          problems.push(`${where}.steps[${n}].scroll must be "up" or "down"`);
      } else if (kind === "link") {
        if (typeof step.link !== "string" || !/^[a-z][a-z0-9+.-]*:/i.test(step.link))
          problems.push(`${where}.steps[${n}].link must be a URL with a scheme`);
      } else checkTarget(step[kind], `${where}.steps[${n}].${kind}`, list, problems);
    }
    checkTarget(screen.expect, `${where}.expect`, list, problems);
    if (theme.layout !== "none") {
      if (screen.caption === PLACEHOLDER.caption)
        problems.push(`${where}.caption is still the placeholder from "shotproof init"`);
      for (const locale of list) {
        const caption = localized(screen.caption, locale);
        for (const issue of checkCaption(caption))
          problems.push(`${where}.caption for ${locale} ${issue}`);
      }
    }
  }
  if (problems.length) throw Error("Invalid configuration:\n  - " + problems.join("\n  - "));
  return config;
}

export function expoConfig(appDir) {
  const file = join(appDir, "app.json");
  if (!existsSync(file))
    throw Error(
      `No app.json in ${appDir}. shotproof reads the app name, version and bundle identifier from it.`,
    );
  const expo = readJson(file)?.expo ?? {};
  if (!expo.version || !expo.ios?.bundleIdentifier)
    throw Error("app.json needs expo.version and expo.ios.bundleIdentifier");
  return {
    name: expo.name,
    version: String(expo.version),
    bundleId: expo.ios.bundleIdentifier,
    tablet: expo.ios.supportsTablet === true,
    scheme: Array.isArray(expo.scheme) ? expo.scheme[0] : expo.scheme,
  };
}

export function load(options = {}) {
  const file = resolve(options.config ?? join(options.app ?? ".", CONFIG_FILE));
  if (!existsSync(file))
    throw Error(`No ${CONFIG_FILE} found at ${file}. Run "shotproof init" to create one.`);
  const raw = readJson(file);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error(file + " must hold a JSON object");
  // A misspelt key would otherwise be ignored without a word.
  const unknown = Object.keys(raw).filter((key) => !keys.includes(key));
  if (unknown.length)
    throw Error(`Unknown key${unknown.length > 1 ? "s" : ""} in ${file}: ${unknown.join(", ")}. Known: ${keys.join(", ")}`);
  const wrong = [
    ["app", "a path", typeof raw.app === "string"],
    ["out", "a path", typeof raw.out === "string"],
    ["metadata", "a path, or false", typeof raw.metadata === "string" || raw.metadata === false],
    ["theme", "an object", plain(raw.theme)],
    ["build", "an object", plain(raw.build)],
    ["kidsCategory", "true or false", typeof raw.kidsCategory === "boolean"],
    ["launchArgs", "a list of strings", Array.isArray(raw.launchArgs)],
    ["appearance", '"light" or "dark"', typeof raw.appearance === "string"],
  ].filter(([key, , ok]) => raw[key] !== undefined && !ok);
  if (wrong.length)
    throw Error(`Invalid configuration:\n  - ` + wrong.map(([key, kind]) => `${key} must be ${kind}`).join("\n  - "));
  const base = dirname(file);
  const appDir = realpathSync.native(
    options.app ? resolve(options.app) : raw.app ? resolve(base, raw.app) : base,
  );
  const app = expoConfig(appDir);
  const metadataFile = raw.metadata === false ? null : join(appDir, raw.metadata ?? "store.config.json");
  let metadata = {};
  let store = null;
  let storeOther = null;
  if (metadataFile && existsSync(metadataFile)) {
    store = readJson(metadataFile);
    if (!plain(store)) throw Error(metadataFile + " must hold a JSON object");
    const info = plain(store.apple?.info) ? store.apple.info : {};
    metadata = Object.fromEntries(
      Object.entries(info).map(([locale, text]) => [
        locale,
        Object.fromEntries(Object.keys(fields).filter((k) => text?.[k] !== undefined).map((k) => [k, text[k]])),
      ]),
    );
  } else if (raw.metadata) throw Error("metadata file not found: " + metadataFile);
  const config = {
    locales: raw.locales ?? (Object.keys(metadata).length ? Object.keys(metadata) : ["en-US"]),
    devices: raw.devices ?? (app.tablet ? ["iphone-6.9", "ipad-13"] : ["iphone-6.9"]),
    appearance: raw.appearance ?? "light",
    theme: {
      background: "1B1B2F",
      text: "FFFFFF",
      accent: "FFBD46",
      frame: "101014",
      layout: "caption-top",
      font: "default",
      brand: true,
      ...raw.theme,
    },
    screens: raw.screens,
    launchArgs: raw.launchArgs ?? [],
    kidsCategory: raw.kidsCategory === true,
    build: { env: {}, passEnv: [], configuration: "Release", ...raw.build },
  };
  validate(config);
  if (store) {
    // Everything in the file is uploaded with the screenshots, so all of it
    // counts as reviewed content, except the screenshot lists that
    // "export --to eas" writes: the sets this configuration produces, and
    // paths left by an earlier export.
    const produced = new Set(config.devices.map((device) => displays[device].displayType));
    for (const [locale, text] of Object.entries(store.apple?.info ?? {})) {
      if (!plain(text)) continue;
      const sets = Object.entries(plain(text.screenshots) ? text.screenshots : {})
        .filter(([type]) => !(produced.has(type) && config.locales.includes(locale)))
        .map(([type, paths]) => [type, Array.isArray(paths) ? paths.filter((path) => !exportedPath.test(path)) : paths])
        .filter(([, paths]) => !Array.isArray(paths) || paths.length);
      if (sets.length) text.screenshots = Object.fromEntries(sets);
      else delete text.screenshots;
    }
    // What the review page lists apart from the text fields. The review
    // contact and demo account stay out of the proof; the hash covers them.
    storeOther = structuredClone(store);
    for (const text of Object.values(storeOther.apple?.info ?? {})) for (const key of Object.keys(fields)) delete text?.[key];
    const review = storeOther.apple?.review;
    if (plain(review)) for (const key of Object.keys(review)) review[key] = "set, not shown";
    else if (review !== undefined) storeOther.apple.review = "set, not shown";
  }
  for (const key of ["background", "text", "accent", "frame"])
    config.theme[key] = config.theme[key]?.toUpperCase() ?? null;
  if (config.devices.some((d) => displays[d].family === "ipad") && !app.tablet)
    throw Error("An iPad display is configured but app.json has ios.supportsTablet off. Remove it from devices, or set expo.ios.supportsTablet to true.");
  const outDir = options.out
    ? resolve(options.out)
    : isAbsolute(raw.out ?? "") ? raw.out : join(base, raw.out ?? ".shotproof");
  return {
    ...config,
    file,
    appDir,
    app,
    metadata,
    storeOther,
    metadataFile: metadataFile && existsSync(metadataFile) ? metadataFile : null,
    outDir,
    hash: sha256(JSON.stringify([config, store, app])),
  };
}

export function template() {
  return {
    theme: { background: "1B1B2F", text: "FFFFFF", accent: "FFBD46", layout: "caption-top" },
    screens: [
      {
        id: "home",
        steps: [],
        ...PLACEHOLDER,
      },
    ],
  };
}
