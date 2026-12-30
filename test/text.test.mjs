import assert from "node:assert/strict";
import test from "node:test";
import { assertStoreImage, dimensions } from "../src/png.mjs";
import { checkCaption, hintsFor, lint, lintLocale, usage } from "../src/text.mjs";
import { png } from "./helpers.mjs";

const good = {
  title: "Tick Tock",
  subtitle: "Learn to tell the time",
  description: "Practise reading the clock one step at a time.",
  keywords: ["clock", "time", "learn"],
};

test("accepts store text within the limits", () => {
  assert.deepEqual(lintLocale("en-US", good), { errors: [], warnings: [] });
});

test("counts characters for text and bytes for keywords", () => {
  const { errors } = lintLocale("sv", {
    ...good,
    title: "x".repeat(31),
    subtitle: "😀".repeat(30),
    keywords: ["å".repeat(51)],
  });
  assert.deepEqual(errors, ["title is 31 characters, limit 30", "keywords use 102 of 100 bytes"]);
  assert.deepEqual(usage({ keywords: ["åä", "ö"] }).keywords, { used: 7, max: 100, unit: "bytes" });
});

test("requires a description and a known locale", () => {
  const { errors } = lintLocale("sv-SE", { title: "Klocka" });
  assert.deepEqual(errors, ['"sv-SE" is not an App Store Connect locale', "description is missing"]);
});

test("rejects multi-line titles, stray whitespace and malformed keywords", () => {
  const { errors } = lintLocale("sv", { ...good, title: "A\nB", subtitle: " x", keywords: ["a,b", " c"] });
  assert.deepEqual(errors, [
    "title must be a single line",
    "subtitle starts or ends with whitespace",
    "a keyword has stray spaces or a comma",
  ]);
});

test("warns about wording App Review rejects, but lets a description name a price", () => {
  assert.deepEqual(hintsFor("Now free for kids on Android, the #1 app").map((h) => h.id), [
    "price", "kids", "platform", "claim",
  ]);
  assert.deepEqual(hintsFor("Gratis för barn").map((h) => h.id), ["price", "kids"]);
  assert.deepEqual(hintsFor("Gratis för barn", { kidsCategory: true }).map((h) => h.id), ["price"]);
  for (const text of ["A game for little ones", "An app for your child", "Barnspel för barnen"])
    assert.deepEqual(hintsFor(text).map((h) => h.id), ["kids"], text);
  const info = {
    ...good,
    subtitle: "Free for kids",
    description: "The best clock game for kids. Costs $2 per month. Also on Android.",
  };
  const { warnings } = lintLocale("en-US", info);
  assert.deepEqual(warnings.map((w) => w.slice(0, w.indexOf(".") + 1)), [
    "subtitle: Mentions a price or 'free'.",
    "subtitle: Says the app is for children.",
    "description: Says the app is for children.",
    "description: Names another mobile platform (guideline 2.",
  ]);
  assert.equal(lintLocale("en-US", info, { kidsCategory: true }).warnings.length, 2);
});

test("warns when a keyword repeats the title or is duplicated", () => {
  const { warnings } = lintLocale("en-US", { ...good, title: "Clock Smart", keywords: ["clock", "Time", "time"] });
  assert.equal(warnings.length, 2);
});

test("captions hold one or two clean lines", () => {
  assert.deepEqual(checkCaption("One\nTwo"), []);
  assert.deepEqual(checkCaption(""), ["is empty"]);
  assert.deepEqual(checkCaption("a\nb\nc"), ["has more than two lines"]);
  assert.deepEqual(checkCaption("a\n"), ["has an empty line or stray spaces"]);
});

test("lint covers every locale in the store file, also those without screenshots", () => {
  const config = {
    locales: ["sv", "en-US"],
    metadata: { sv: good, da: { ...good, title: "x".repeat(31) } },
    theme: { layout: "caption-top" },
    screens: [{ id: "home", caption: { sv: "Gratis idag", "en-US": "Learn" } }],
  };
  const result = lint(config);
  assert.deepEqual(result.errors, [
    "da: title is 31 characters, limit 30",
    "en-US: store.config.json has no text for this locale",
  ]);
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /^da: has store text but no screenshots/);
  assert.match(result.warnings[1], /^sv: caption of "home": Mentions a price/);
  assert.equal(lint(config, { strict: true }).errors.length, 4);
  assert.deepEqual(lint({ ...config, metadata: {} }).warnings.slice(0, 1), ["no store.config.json found, so store text was not checked"]);
});

test("store images must be opaque RGB of the exact size and complete", () => {
  const image = png(40, 80);
  assert.deepEqual(dimensions(image), [40, 80]);
  assertStoreImage(image, [40, 80]);
  assert.throws(() => assertStoreImage(image, [40, 81]), /40x80, expected 40x81/);
  assert.throws(() => assertStoreImage(png(40, 80, { colorType: 6 }), [40, 80]), /alpha/);
  assert.throws(() => assertStoreImage(image.subarray(0, image.length - 4), [40, 80]), /incomplete/);
  assert.throws(() => dimensions(Buffer.from("not an image")), /Not a PNG/);
});

test("finds a price however it is written, and not in a word that only contains \"free\"", () => {
  for (const text of ["Only SEK 49", "Nu 49:-", "Från kr 49", "USD 5 a month", "It is free", "Helt gratis"])
    assert.deepEqual(hintsFor(text).map((h) => h.id), ["price"], text);
  for (const text of ["A sugar-free recipe app", "Freedom to read", "49 lessons"])
    assert.deepEqual(hintsFor(text).map((h) => h.id), [], text);
});

test("a caption cannot hide characters nobody sees on the review page", () => {
  assert.deepEqual(checkCaption("Hi\u200Bthere"), ["contains invisible characters"]);
  assert.deepEqual(checkCaption("\u2060Hi"), ["contains invisible characters"]);
  assert.deepEqual(checkCaption("Hi\u0085there"), ["contains control characters"]);
});

test("a missing store file is a note, not something --strict fails on", () => {
  const config = { metadata: {}, metadataFile: null, locales: ["sv"], theme: { layout: "caption-top" }, screens: [{ id: "home", caption: "Hej" }] };
  assert.deepEqual(lint(config, { strict: true }), { errors: [], warnings: ["no store.config.json found, so store text was not checked"] });
  assert.deepEqual(lint({ ...config, metadataFile: "/x/store.config.json" }).warnings, ["the store file has no apple.info, so store text was not checked"]);
  const priced = { ...config, screens: [{ id: "home", caption: "Gratis" }] };
  assert.equal(lint(priced, { strict: true }).errors.length, 1);
});
