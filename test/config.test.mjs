import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { easImagePath, exportedPath, load, template, validate } from "../src/config.mjs";
import { app, tmp } from "./helpers.mjs";

test("fills in defaults from app.json and store.config.json", () => {
  const dir = app({ ios: { supportsTablet: true } });
  const config = load({ app: dir });
  assert.deepEqual(config.locales, ["sv", "en-US"]);
  assert.deepEqual(config.devices, ["iphone-6.9", "ipad-13"]);
  assert.equal(config.appearance, "light");
  assert.equal(config.theme.layout, "caption-top");
  assert.equal(config.app.bundleId, "com.example.app");
  assert.equal(config.outDir, join(dir, ".shotproof"));
  assert.equal(config.metadata.sv.title, "Exempel");
});

test("keeps the configuration outside the app when asked", () => {
  const dir = app();
  const elsewhere = tmp();
  mkdirSync(join(elsewhere, "cfg"));
  const file = join(elsewhere, "cfg", "shots.json");
  writeFileSync(file, JSON.stringify({ locales: ["sv"], screens: [{ id: "home", expect: "Hem", caption: "Hej" }] }));
  const config = load({ config: file, app: dir, out: join(elsewhere, "out") });
  assert.equal(config.outDir, join(elsewhere, "out"));
  assert.equal(config.app.name, "Example");
});

test("the hash follows captions and store text, not exported screenshot paths", () => {
  const before = load({ app: app() }).hash;
  assert.equal(load({ app: app() }).hash, before);
  assert.notEqual(load({ app: app({ sv: { subtitle: "Ny" } }) }).hash, before);
  assert.equal(load({ app: app({ sv: { screenshots: { APP_IPHONE_67: ["./a.png"] } } }) }).hash, before);
  assert.notEqual(
    load({ app: app({ config: { screens: [{ id: "home", expect: { sv: "Hem", "en-US": "Home" }, caption: { sv: "Hej då", "en-US": "Hello" } }] } }) }).hash,
    before,
  );
});

test("reports every problem in one message", () => {
  const base = {
    launchArgs: "-UITest",
    build: { env: { A: 1 }, passEnv: ["A B"], scheme: "x;y", configuration: "Release" },
    locales: ["sv", "xx"],
    devices: ["iphone-9"],
    appearance: "sepia",
    theme: { background: "red", text: "FFFFFF", accent: "FFBD46", layout: "caption-top", font: "comic" },
    screens: [
      { id: "Home", steps: [{ tap: "A", wait: "B" }, { scroll: "left" }, { link: "no-scheme" }], expect: { sv: "Hem" }, caption: "Hej" },
      { id: "home", expect: "Hem", caption: "a\nb\nc" },
    ],
  };
  assert.throws(() => validate(base), (error) => {
    for (const part of [
      "launchArgs must be a list of strings",
      "build.env must map names to strings",
      "build.passEnv must list environment variable names",
      "build.scheme must be a plain name",
      '"xx" is not an App Store Connect locale',
      'unknown display "iphone-9"',
      "appearance must be",
      "theme.background must be six hex digits",
      "theme.font must be one of",
      "screens[0].id must use lowercase",
      "screens[0].steps[0] needs exactly one of",
      'screens[0].steps[1].scroll must be "up" or "down"',
      "screens[0].steps[2].link must be a URL",
      "screens[0].expect has no text for xx",
      "screens[1].caption for sv has more than two lines",
    ])
      assert.ok(error.message.includes(part), part + "\n" + error.message);
    return true;
  });
});

test("refuses an iPad display for an app without tablet support, and too many screens", () => {
  assert.throws(() => load({ app: app({ config: { devices: ["ipad-13"], screens: [{ id: "a", expect: "x", caption: "y" }] } }) }), /supportsTablet/);
  const screens = Array.from({ length: 11 }, (_, i) => ({ id: "s" + i, expect: "x", caption: "y" }));
  assert.throws(() => load({ app: app({ config: { screens } }) }), /at most 10/);
});

test("rejects a misspelt key instead of ignoring it", () => {
  assert.throws(() => load({ app: app({ config: { device: ["iphone-6.9"] } }) }), /Unknown key in .*: device\. Known: /);
  const nested = { theme: { backgroud: "000000" }, build: { passenv: ["X"] }, screens: [{ id: "home", step: [{ tap: "Go" }], expect: "Home", caption: "Hello" }] };
  assert.throws(
    () => load({ app: app({ config: nested }) }),
    /build has an unknown key "passenv".*\n.*theme has an unknown key "backgroud".*\n.*screens\[0\] has an unknown key "step"/,
  );
});

test("everything in the store file counts as reviewed content, except exported screenshot paths", () => {
  const store = (extra) => {
    const dir = app();
    const file = join(dir, "store.config.json");
    const data = JSON.parse(readFileSync(file, "utf8"));
    extra(data.apple);
    writeFileSync(file, JSON.stringify(data));
    return load({ app: dir }).hash;
  };
  const before = store(() => {});
  assert.equal(store((apple) => (apple.info.sv.screenshots = { APP_IPHONE_67: ["./a.png"] })), before);
  // A set the export does not write, added by hand, is uploaded too and so counts.
  assert.notEqual(store((apple) => (apple.info.sv.screenshots = { APP_IPHONE_65: ["./a.png"] })), before);
  assert.equal(store((apple) => (apple.info.sv.screenshots = { APP_IPHONE_65: ["./store/screenshots/sv/iphone-6.3/01-home-0123abcd.png"] })), before);
  assert.notEqual(store((apple) => (apple.info.sv.privacyPolicyUrl = "https://example.com/p")), before);
  assert.notEqual(store((apple) => (apple.categories = ["EDUCATION"])), before);
});

test("says what to do when files are missing", () => {
  const empty = tmp();
  assert.throws(() => load({ app: empty }), /Run "shotproof init"/);
});

test("refuses what \"shotproof init\" wrote until the screens are described", () => {
  assert.throws(
    () => load({ app: app({ config: template() }) }),
    /screens\[0\]\.expect is still the placeholder from "shotproof init".*\n.*screens\[0\]\.caption is still the placeholder/,
  );
});

test("explains values of the wrong type, repeated entries and a misspelt locale", () => {
  const screens = [{ id: "home", expect: "Home", caption: "Hello" }];
  for (const [config, message] of [
    [{ app: 5 }, /app must be a path/],
    [{ theme: null }, /theme must be an object/],
    [{ build: [] }, /build must be an object/],
    [{ out: 7 }, /out must be a path/],
    [{ metadata: 3 }, /metadata must be a path, or false/],
    [{ appearance: null }, /appearance must be "light" or "dark"/],
    [{ launchArgs: null }, /launchArgs must be a list of strings/],
    [{ kidsCategory: "yes" }, /kidsCategory must be true or false/],
    [{ locales: ["sv", "sv"] }, /locales lists a locale twice/],
    [{ devices: ["iphone-6.9", "iphone-6.9"] }, /devices lists a display twice/],
    [{ locales: [5] }, /locales must be a list of/],
    [{ locales: ["sv-SE"] }, /"sv-SE" is not an App Store Connect locale\. Did you mean "sv"\?/],
    [{ theme: { background: 123456, text: "FFFFFF", accent: "FFBD46" } }, /theme\.background must be six hex digits in quotes/],
    [{ screens: [{ id: "home", expect: 5, caption: "Hello" }] }, /screens\[0\]\.expect must be a text, a map from locale to text, or \{ "id": "testID" \}/],
    [{ locales: ["sv"], screens: [{ id: "home", expect: { sv: "Hem", "en-US": "Home" }, caption: "Hej" }] }, /screens\[0\]\.expect has a text for "en-US", which is not in locales/],
  ])
    assert.throws(() => load({ app: app({ config: { screens, ...config } }) }), message, JSON.stringify(config));
});

test("the approval ignores exactly the paths the EAS export writes", () => {
  const sha256 = "0123456789abcdef".repeat(4);
  for (const device of ["iphone-6.9", "iphone-6.3", "ipad-13"])
    for (const locale of ["sv", "en-US", "zh-Hans", "es-419"])
      assert.match("./store/screenshots/" + easImagePath({ locale, device, index: "03", screen: "set-clock", sha256 }), exportedPath);
  for (const path of ["./store/screenshots/sv/iphone-6.9/03-set-clock.png", "./old/a.png", "./sv/iphone-6.9/03-set-clock-0123456.png"])
    assert.doesNotMatch(path, exportedPath);
});

test("the example configuration in the repository is valid", () => {
  const example = JSON.parse(readFileSync(fileURLToPath(new URL("../examples/shotproof.config.json", import.meta.url)), "utf8"));
  const config = load({ app: app({ ios: { supportsTablet: true }, config: example }) });
  assert.deepEqual([config.locales, config.devices, config.screens.length], [["en-US", "sv"], ["iphone-6.9", "ipad-13"], 2]);
});

test("keeps the store file's content out of error messages and masks any kind of review value", () => {
  const dir = app();
  const storeFile = join(dir, "store.config.json");
  writeFileSync(storeFile, '{\n  "apple": { "review": {\n    "demoPassword":hunter2-not-real\n  } }\n}');
  assert.throws(() => load({ app: dir }), (error) => {
    assert.match(error.message, /store\.config\.json is not valid JSON/);
    assert.ok(!error.message.includes("hunter2"));
    return true;
  });
  for (const review of ["hunter2-not-real", ["hunter2-not-real"], 7]) {
    writeFileSync(storeFile, JSON.stringify({ apple: { review, info: { sv: { title: "Exempel", description: "En app." }, "en-US": { title: "Example", description: "An app." } } } }));
    const { storeOther } = load({ app: dir });
    assert.ok(!JSON.stringify(storeOther).includes("hunter2"), JSON.stringify(review));
    assert.ok(JSON.stringify(storeOther.apple.review).includes("set, not shown"), JSON.stringify(review));
  }
});

test("says near which line a JSON file is broken when Node says where", () => {
  const dir = app();
  writeFileSync(join(dir, "shotproof.config.json"), '{\n  "screens": [\n    { "id": "home", }\n  ]\n}');
  assert.throws(() => load({ app: dir }), /shotproof\.config\.json is not valid JSON(, near line 3)?\. An editor/);
});
