import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { app, cli, png, tmp } from "./helpers.mjs";

const mac = process.platform === "darwin";
const dir = tmp();
process.env.SHOTPROOF_CACHE = join(dir, "cache");
const { preflight, render } = await import("../src/render.mjs");

const theme = { layout: "caption-top", background: "1B1B2F", text: "FFFFFF", accent: "FFBD46", font: "default", frame: "101014", brand: true };
const config = (overrides = {}, caption = { sv: "Lär dig klockan\ni din egen takt", ja: "時計を学ぼう", "ar-SA": "تعلم قراءة الساعة" }) => ({
  theme: { ...theme, ...overrides },
  app: { name: "Example" },
  screens: [{ caption }],
});
const shot = (device, locale, size) => {
  const file = join(dir, device + ".png");
  writeFileSync(file, png(...size, { seed: 3 }));
  return { device, locale, index: 1, screen: "home", file };
};
const quiet = { log() {} };

test("renders store-sized opaque images, the same bytes every time", { skip: !mac }, () => {
  const shots = [shot("iphone-6.9", "sv", [1320, 2868]), shot("ipad-13", "ja", [2064, 2752]), shot("iphone-6.3", "ar-SA", [1206, 2622])];
  const first = render(config(), shots, (s) => join(dir, "a-" + s.device + ".png"), quiet);
  const second = render(config(), shots, (s) => join(dir, "b-" + s.device + ".png"), quiet);
  assert.deepEqual(first.map((s) => s.outputSha256), second.map((s) => s.outputSha256));
  assert.equal(first[0].caption, "Lär dig klockan\ni din egen takt");
  assert.equal(new Set(first.map((s) => s.outputSha256)).size, 3);
});

test("every layout and font gives a valid image, and they differ", { skip: !mac }, () => {
  const shots = [shot("iphone-6.9", "sv", [1320, 2868])];
  const hashes = [{}, { layout: "caption-bottom" }, { layout: "none" }, { font: "rounded" }, { font: "serif" }, { frame: null }, { brand: false }].map(
    (overrides, i) => render(config(overrides), shots, () => join(dir, "layout-" + i + ".png"), quiet)[0].outputSha256,
  );
  assert.equal(new Set(hashes).size, hashes.length);
});

test("says which caption does not fit instead of shrinking it to nothing", { skip: !mac }, () => {
  const long = "A caption far too long to ever fit on one line of a phone screenshot, whatever the size";
  assert.throws(
    () => render(config({}, long), [shot("iphone-6.9", "sv", [1320, 2868])], () => join(dir, "long.png"), quiet),
    /the caption "A caption far too long.*does not fit\. Shorten it\./,
  );
});

test("rejects a screenshot of the wrong size when no caption is drawn", { skip: !mac }, () => {
  assert.throws(
    () => render(config({ layout: "none" }), [shot("iphone-6.9", "sv", [1206, 2622])], () => join(dir, "wrong.png"), quiet),
    /the screenshot is 1206x2622, expected 1320x2868/,
  );
});

test("finds a caption that does not fit before anything is built, and names the screen", { skip: !mac }, () => {
  preflight({ ...config(), devices: ["iphone-6.9", "ipad-13"], locales: ["sv", "ja"], screens: [{ id: "home", caption: config().screens[0].caption }] }, quiet);
  assert.throws(
    () => preflight({ ...config({}, { sv: "Kort", ja: "とても長い見出しはここに収まりませんのでもっと短くしてくださいお願いしますね本当に" }), devices: ["iphone-6.9"], locales: ["sv", "ja"], screens: [{ id: "home", caption: { sv: "Kort", ja: "とても長い見出しはここに収まりませんのでもっと短くしてくださいお願いしますね本当に" } }] }, quiet),
    /^Error: Screen "home" \(ja, iphone-6\.9\): the caption .* does not fit/,
  );
});

test("init writes a starting point that loads, and keeps the output out of Git", () => {
  const appDir = app({ store: true });
  rmSync(join(appDir, "shotproof.config.json"));
  writeFileSync(join(appDir, ".gitignore"), "node_modules");
  assert.match(cli("init", "--app", appDir).stdout, /Added \.shotproof\/ to/);
  assert.equal(readFileSync(join(appDir, ".gitignore"), "utf8"), "node_modules\n.shotproof/\n");
  const file = join(appDir, "shotproof.config.json");
  assert.match(cli("lint", "--app", appDir).stderr, /screens\[0\]\.expect is still the placeholder from "shotproof init"/);
  const written = JSON.parse(readFileSync(file, "utf8"));
  written.screens[0] = { ...written.screens[0], expect: "Hem", caption: "Hej" };
  writeFileSync(file, JSON.stringify(written));
  // The locales come from the store file, not from the template.
  assert.match(cli("lint", "--app", appDir).stdout, /Store text and captions are within the limits/);
  assert.match(cli("init", "--app", appDir).stderr, /already exists/);
  assert.equal(readFileSync(join(appDir, ".gitignore"), "utf8"), "node_modules\n.shotproof/\n");
  assert.match(cli("approve", "--app", appDir).stderr, /No proof in .*\.shotproof\/proof\. Run "shotproof run" first\./);
});

test("the command line explains itself and fails with a reason", () => {
  assert.match(cli("--help").stdout, /Usage: shotproof <command>/);
  assert.match(cli("--version").stdout, /^\d+\.\d+\.\d+\n$/);
  const unknown = cli("upload");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /shotproof: Unknown command "upload"/);
  const missing = cli("lint", "--app", dir);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Run "shotproof init"/);
});
