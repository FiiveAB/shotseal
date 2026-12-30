import { fields, locales } from "./apple.mjs";

const length = (value) => [...value].length;

// A step target or caption is either one string for every locale, a map from
// locale to string, or for targets { "id": "testID" }.
export function localized(value, locale) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !("id" in value)) return value[locale];
  return undefined;
}

// Wording App Review commonly rejects in metadata and screenshots. These are
// hints for a human, so they are warnings unless --strict is set.
const hints = [
  [
    "price",
    /\d+[.,]?\d*\s*(?:kr|sek|usd|eur|gbp|nok|dkk)\b|\b(?:kr|sek|usd|eur|gbp|nok|dkk)\s*\d|\d\s*:-|[$€£¥]\s*\d|\d\s*[$€£¥]|(?<![\p{L}\p{N}-])(?:free|gratis|kostenlos|gratuit)(?![\p{L}\p{N}-])/iu,
    "Mentions a price or 'free'. Prices differ per storefront and belong in the price field (guideline 2.3.7).",
  ],
  [
    "kids",
    /\bfor (?:your |the )?(?:kids?|child|children|toddlers?|little ones)\b|\bför (?:små |de minsta )?barn(?:en)?\b|\bförskolebarn\b|\bfür kinder\b|\bpour (?:les )?enfants\b|\bpara niños\b/iu,
    "Says the app is for children. That wording is reserved for apps in the Kids Category (guidelines 2.3.8 and 5.1.4). Set kidsCategory to true if the app is in it.",
  ],
  [
    "platform",
    /\b(?:android|google play|play store|windows phone|huawei appgallery)\b/iu,
    "Names another mobile platform (guideline 2.3.10).",
  ],
  [
    "claim",
    /#\s?1\b|\b(?:best|number one|no\.? ?1|bäst i test|bästa|guaranteed|garanterat)\b/iu,
    "Makes a ranking or guarantee claim. Claims that cannot be verified are not allowed (guideline 2.3.7).",
  ],
  ["markup", /<\/?[a-z][^>]*>/iu, "Contains HTML. The App Store shows it as text."],
];

const control = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/u;
const invisible = /[\u200B\u2060\uFEFF]/u;

function clean(text) {
  return text
    .normalize("NFKC")
    .replace(/[\u200B-\u200D\uFEFF]/gu, "")
    .replace(/\s+/gu, " ");
}

export function hintsFor(text, { kidsCategory = false } = {}) {
  const plain = clean(text);
  return hints
    .filter(([id, pattern]) => !(kidsCategory && id === "kids") && pattern.test(plain))
    .map(([id, , message]) => ({ id, message }));
}

export function checkCaption(value) {
  const problems = [];
  if (typeof value !== "string" || !value.trim()) return ["is empty"];
  const lines = value.split("\n");
  if (lines.length > 2) problems.push("has more than two lines");
  if (lines.some((line) => !line.trim() || line !== line.trim()))
    problems.push("has an empty line or stray spaces");
  if (control.test(value) || value.includes("\t")) problems.push("contains control characters");
  if (invisible.test(value)) problems.push("contains invisible characters");
  return problems;
}

// `info` uses the field names of Expo's store.config.json (apple.info.<locale>).
export function lintLocale(locale, info, options) {
  const errors = [];
  const warnings = [];
  if (!Object.hasOwn(locales, locale))
    errors.push(`"${locale}" is not an App Store Connect locale`);
  for (const [name, rule] of Object.entries(fields)) {
    let value = info?.[name];
    if (name === "keywords") {
      if (value === undefined) continue;
      if (!Array.isArray(value) || value.some((k) => typeof k !== "string")) {
        errors.push("keywords must be a list of strings");
        continue;
      }
      const joined = value.join(",");
      const bytes = Buffer.byteLength(joined);
      if (bytes > rule.max) errors.push(`keywords use ${bytes} of ${rule.max} bytes`);
      const lower = value.map((k) => k.toLowerCase());
      if (new Set(lower).size !== lower.length) warnings.push("keywords contain a duplicate");
      if (value.some((k) => k !== k.trim() || k.includes(",")))
        errors.push("a keyword has stray spaces or a comma");
      if (value.some((k) => length(k.trim()) < 3 && /^[\p{Script=Latin}\d\s]*$/u.test(k)))
        warnings.push("a keyword is shorter than three characters");
      const titleWords = new Set(
        String(info.title ?? "").toLowerCase().split(/\s+/u).filter((w) => length(w) > 2),
      );
      if (lower.some((k) => titleWords.has(k)))
        warnings.push("a keyword repeats a word from the title, which the App Store already indexes");
      value = joined;
    } else {
      if (value === undefined || value === "") {
        if (rule.required) errors.push(name + " is missing");
        continue;
      }
      if (typeof value !== "string") {
        errors.push(name + " must be text");
        continue;
      }
      if (value !== value.trim()) errors.push(name + " starts or ends with whitespace");
      if (control.test(value)) errors.push(name + " contains control characters");
      if (rule.singleLine && value.includes("\n")) errors.push(name + " must be a single line");
      const size = length(value);
      if (size > rule.max) errors.push(`${name} is ${size} characters, limit ${rule.max}`);
      if (rule.min && size < rule.min) errors.push(`${name} is shorter than ${rule.min} characters`);
    }
    // A description may state a price or make a claim; names, subtitles and keywords may not.
    const long = name === "description" || name === "releaseNotes";
    for (const hint of hintsFor(value, options))
      if (!long || !["price", "claim"].includes(hint.id)) warnings.push(`${name}: ${hint.message}`);
  }
  return { errors, warnings };
}

export function usage(info) {
  const out = {};
  for (const [name, rule] of Object.entries(fields)) {
    const value = info?.[name];
    if (value === undefined) continue;
    const text = Array.isArray(value) ? value.join(",") : String(value);
    out[name] = {
      used: rule.bytes ? Buffer.byteLength(text) : length(text),
      max: rule.max,
      unit: rule.bytes ? "bytes" : "characters",
    };
  }
  return out;
}

// Everything that can be judged without a simulator: all store text in the
// file, since all of it is uploaded, and the captions drawn on the images.
export function lint(config, { strict = false } = {}) {
  const errors = [];
  const warnings = [];
  const stored = Object.keys(config.metadata);
  // Not a finding about the text, so --strict does not turn it into an error.
  const notes = stored.length
    ? []
    : [config.metadataFile ? "the store file has no apple.info, so store text was not checked" : "no store.config.json found, so store text was not checked"];
  for (const locale of stored) {
    const result = lintLocale(locale, config.metadata[locale], config);
    errors.push(...result.errors.map((m) => `${locale}: ${m}`));
    warnings.push(...result.warnings.map((m) => `${locale}: ${m}`));
    if (!config.locales.includes(locale)) warnings.push(`${locale}: has store text but no screenshots are made for it`);
  }
  for (const locale of config.locales) {
    if (stored.length && !config.metadata[locale]) errors.push(`${locale}: store.config.json has no text for this locale`);
    if (config.theme.layout === "none") continue;
    for (const screen of config.screens) {
      for (const hint of hintsFor(localized(screen.caption, locale) ?? "", config))
        if (hint.id !== "markup") warnings.push(`${locale}: caption of "${screen.id}": ${hint.message}`);
    }
  }
  return strict ? { errors: [...errors, ...warnings], warnings: notes } : { errors, warnings: [...notes, ...warnings] };
}
