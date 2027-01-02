import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { approve, verify } from "../src/approve.mjs";
import { load } from "../src/config.mjs";
import { exportProof } from "../src/export.mjs";
import { sha256 } from "../src/png.mjs";
import { approvalCode, buildKey, captureKey, imagePath, manifestDigest, manifestFor, originOf, publish, stageDir, withLock, writeProof } from "../src/proof.mjs";
import { lint } from "../src/text.mjs";
import { app, cli, png, tmp } from "./helpers.mjs";

const built = (overrides = {}) => ({
  sha: "a".repeat(40),
  verified: true,
  dirty: false,
  lockfile: { file: "package-lock.json", sha256: "b".repeat(64) },
  toolchain: { xcode: "Xcode 1 Build version 1A1", cocoapods: "1.16.2", node: "v22.13.0", arch: "arm64" },
  fingerprint: { bundleId: "com.example.app", version: "1.2.0", build: "7", js: "c".repeat(64), executable: "d".repeat(64) },
  ...overrides,
});

// A proof with synthetic images, made the way "shotseal run" makes one.
const code = (config) => approvalCode(manifestDigest(join(config.outDir, "proof")));
const sign = (config, options = {}) => approve(config, { code: code(config), by: "Reviewer", ...options });

function proof(dir, { build = built(), seed = 0 } = {}) {
  const config = load({ app: dir });
  mkdirSync(config.outDir, { recursive: true });
  writeFileSync(join(config.outDir, ".shotseal-output"), "");
  const stage = stageDir(config.outDir);
  const shots = [];
  for (const locale of config.locales)
    for (const [i, screen] of config.screens.entries()) {
      const shot = { locale, device: "iphone-6.9", screen: screen.id, index: i + 1 };
      const raw = png(1320, 2868, { seed: seed + shots.length });
      const image = png(1320, 2868, { seed: seed + shots.length + 5 });
      for (const [kind, bytes] of [["raw", raw], ["screenshots", image]]) {
        mkdirSync(dirname(join(stage, imagePath(kind, shot))), { recursive: true });
        writeFileSync(join(stage, imagePath(kind, shot)), bytes);
      }
      shots.push({ ...shot, caption: "Hej", sha256: sha256(raw), outputSha256: sha256(image) });
    }
  const environment = { "iphone-6.9": { model: "Phone", runtime: "18.2", runtimeBuild: "22C1" } };
  writeProof(stage, manifestFor({ config, origin: originOf(config, build, environment), shots, findings: lint(config) }));
  return { config, dir: publish(config.outDir, stage) };
}

test("the manifest records what was built and is the same for the same inputs", () => {
  const dir = app();
  const first = readFileSync(join(proof(dir).dir, "manifest.json"), "utf8");
  const second = readFileSync(join(proof(dir).dir, "manifest.json"), "utf8");
  assert.equal(first, second);
  const manifest = JSON.parse(first);
  assert.deepEqual(manifest.source, { commit: "a".repeat(40), verified: true, dirty: false, lockfile: { file: "package-lock.json", sha256: "b".repeat(64) } });
  assert.equal(manifest.app.version, "1.2.0");
  assert.equal(manifest.capture.simulators["iphone-6.9"].runtime, "18.2");
  assert.equal(manifest.screenshots[0].file, "screenshots/sv/iphone-6.9/01-home.png");
  assert.equal(manifest.metadata.sv.title, "Exempel");
  assert.ok(!/\d{4}-\d\d-\d\dT/.test(first), "no timestamps");
  assert.ok(existsSync(join(dir, ".shotseal", "proof.previous", "manifest.json")));
  const page = readFileSync(join(dir, ".shotseal", "proof", "index.html"), "utf8");
  assert.ok(page.includes('src="screenshots/sv/iphone-6.9/01-home.png"'));
});

test("the review page escapes store text", () => {
  const dir = app({ sv: { description: '<script>alert("x")</script>' } });
  const page = readFileSync(join(proof(dir).dir, "index.html"), "utf8");
  assert.ok(!page.includes("<script>"));
  assert.ok(page.includes("&#60;script&#62;"));
});

test("the review page also lists what else the store file uploads", () => {
  const dir = app();
  const file = join(dir, "store.config.json");
  const store = JSON.parse(readFileSync(file, "utf8"));
  store.apple.info.sv.privacyPolicyUrl = "https://example.com/<privacy>";
  store.apple.info.sv.screenshots = { APP_IPHONE_65: ["./by-hand.png"], APP_IPHONE_67: ["./replaced-by-the-export.png"] };
  store.apple.categories = ["EDUCATION"];
  store.apple.review = { firstName: "Test", phone: "+10000000000", demoUsername: "demo", demoPassword: "hunter2-not-real", notes: "Tap Start" };
  writeFileSync(file, JSON.stringify(store));
  const made = proof(dir);
  const page = readFileSync(join(made.dir, "index.html"), "utf8");
  assert.match(page, /Other store settings/);
  assert.ok(page.includes("https://example.com/&#60;privacy&#62;") && page.includes("EDUCATION") && page.includes("./by-hand.png"));
  assert.ok(!page.includes("replaced-by-the-export"));
  // The review contact and demo account are covered by the hash but kept out of the proof.
  for (const written of [page, readFileSync(join(made.dir, "manifest.json"), "utf8")])
    for (const secret of ["hunter2-not-real", "+10000000000", "Tap Start"]) assert.ok(!written.includes(secret), secret);
  assert.match(page, /demoPassword&#34;: &#34;set, not shown/);
  const before = load({ app: dir }).hash;
  store.apple.review.demoPassword = "changed";
  writeFileSync(file, JSON.stringify(store));
  assert.notEqual(load({ app: dir }).hash, before);
});

test("a new capture is needed for new steps, not for new captions", () => {
  const config = load({ app: app() });
  const key = captureKey(config);
  assert.equal(captureKey({ ...config, screens: [{ ...config.screens[0], caption: "Other" }], theme: {} }), key);
  assert.notEqual(captureKey({ ...config, screens: [{ ...config.screens[0], steps: [{ tap: "x" }] }] }), key);
  assert.notEqual(captureKey({ ...config, appearance: "dark" }), key);
});

test("verify passes only for an approved, untouched, current proof", () => {
  const dir = app();
  const { config, dir: proofDir } = proof(dir);
  assert.deepEqual(verify(config).problems, ['nobody has approved the proof. Run "shotseal approve".']);
  const approval = sign(config, { note: "ok", now: new Date(0) });
  assert.deepEqual(
    [approval.approvedBy, approval.approvedAt, approval.screenshots, approval.version, approval.note],
    ["Reviewer", "1970-01-01T00:00:00.000Z", 2, "1.2.0", "ok"],
  );
  assert.equal(verify(config).ok, true);

  const image = join(proofDir, "screenshots/sv/iphone-6.9/01-home.png");
  const original = readFileSync(image);
  writeFileSync(image, png(1320, 2868, { seed: 9 }));
  assert.deepEqual(verify(config).problems, ["sv iphone-6.9 home: screenshots/sv/iphone-6.9/01-home.png changed after the proof was made"]);
  writeFileSync(image, original);
  writeFileSync(join(proofDir, "screenshots/sv/iphone-6.9/11-extra.png"), original);
  assert.deepEqual(verify(config).problems, ["screenshots/sv/iphone-6.9/11-extra.png is not listed in the manifest"]);
});

test("approval needs the code of the proof that is there now, and the page the reviewer sees must be its own", () => {
  const dir = app();
  const first = proof(dir);
  const seen = code(first.config);
  assert.match(readFileSync(join(first.dir, "index.html"), "utf8"), new RegExp(`Approval code <b>${seen}</b>`));
  assert.throws(() => approve(first.config, { by: "R" }), /not the approval code of the current proof/);
  assert.throws(() => approve(first.config, { code: "00000000", by: "R" }), /not the approval code/);
  // A new proof was made while the reviewer had the old page open.
  proof(dir, { seed: 3 });
  assert.throws(() => approve(first.config, { code: seen, by: "R" }), /not the approval code of the current proof/);
  assert.equal(approve(first.config, { code: " " + code(first.config).toUpperCase() + " ", by: "R" }).screenshots, 2);

  writeFileSync(join(first.dir, "index.html"), "<p>looks fine</p>");
  assert.deepEqual(verify(first.config).problems, ["index.html is not the review page of this proof"]);
  assert.throws(() => sign(first.config), /index.html is not the review page/);
});

test("an approval lapses when the store text, the version or the proof changes", () => {
  const dir = app();
  const { config } = proof(dir);
  sign(config);
  const store = JSON.parse(readFileSync(join(dir, "store.config.json"), "utf8"));
  store.apple.info.sv.privacyPolicyUrl = "https://example.com/privacy";
  writeFileSync(join(dir, "store.config.json"), JSON.stringify(store));
  assert.deepEqual(verify(load({ app: dir })).problems, ["the configuration or store text changed after the proof was made"]);

  const other = app();
  const made = proof(other);
  sign(made.config);
  proof(other, { seed: 3 });
  assert.deepEqual(verify(made.config).problems, ["the approval is for another proof. Review the new one and approve again."]);
  writeFileSync(join(other, "app.json"), JSON.stringify({ expo: { name: "Example", version: "1.3.0", ios: { bundleIdentifier: "com.example.app" } } }));
  const bumped = load({ app: other });
  assert.ok(verify(bumped).problems.includes("the proof is for version 1.2.0, app.json says 1.3.0"));
  assert.throws(() => sign(bumped), /the proof is for version 1.2.0, app.json says 1.3.0/);
  assert.notEqual(buildKey(bumped), buildKey(made.config));
});

test("approval is refused for errors, tampering and unverified builds", () => {
  const broken = app({ sv: { title: "x".repeat(31) } });
  assert.throws(() => sign(proof(broken).config), /1 unresolved error/);
  const unverified = proof(app(), { build: built({ verified: false, lockfile: null }) });
  assert.throws(() => sign(unverified.config), /--allow-unverified/);
  assert.equal(sign(unverified.config, { allowUnverified: true }).screenshots, 2);
  const tampered = proof(app());
  writeFileSync(join(tampered.dir, "raw/sv/iphone-6.9/01-home.png"), "x");
  assert.throws(() => sign(tampered.config), /changed after the proof was made/);
  assert.throws(() => approve(load({ app: app() }), {}), /Run "shotseal run" first/);
});

test("a manifest entry cannot name a path shotseal would not write", () => {
  for (const edit of [
    (shot) => (shot.file = "../../app.json"),
    (shot) => (shot.screen = "../../x"),
    (shot) => (shot.locale = "../sv"),
    (shot) => (shot.raw = "raw/sv/iphone-6.9/02-home.png"),
  ]) {
    const { config, dir } = proof(app());
    const file = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    edit(manifest.screenshots[0]);
    writeFileSync(file, JSON.stringify(manifest));
    assert.ok(verify(config).problems.some((problem) => problem.endsWith("the manifest entry is not one shotseal writes")));
  }
});

test("exports only approved proofs, in the fastlane layout, and points out other images there", () => {
  const dir = app();
  const { config } = proof(dir);
  assert.throws(() => exportProof(config, { to: "fastlane" }), /Nothing was exported:\n  - nobody has approved/);
  assert.throws(() => exportProof(config, { to: "ftp" }), /--to must be one of fastlane, eas/);
  sign(config);
  const target = join(dir, "fastlane", "screenshots");
  mkdirSync(join(target, "sv"), { recursive: true });
  writeFileSync(join(target, "sv", "mine.png"), "kept");
  // Another tool's images anywhere in the directory would be uploaded too.
  mkdirSync(join(target, "de-DE"));
  writeFileSync(join(target, "de-DE", "old.png"), "kept");
  writeFileSync(join(target, "sv", "iphone-6.9-01-home.png"), "someone else's");
  assert.throws(() => exportProof(config, { to: "fastlane" }), /iphone-6.9-01-home.png already exists and was not written by shotseal/);
  assert.equal(readFileSync(join(target, "sv", "iphone-6.9-01-home.png"), "utf8"), "someone else's");
  rmSync(join(target, "sv", "iphone-6.9-01-home.png"));
  const result = exportProof(config, { to: "fastlane" });
  assert.deepEqual([result.files, result.strays], [2, ["de-DE/old.png", "sv/mine.png"]]);
  exportProof(config, { to: "fastlane" });
  assert.deepEqual(readdirSync(join(target, "sv")), ["iphone-6.9-01-home.png", "mine.png"]);
  assert.deepEqual(readdirSync(join(target, "en-US")), ["iphone-6.9-01-home.png"]);
});

test("exports for EAS: paths from the project directory, own files replaced, other sets kept, approval still valid", () => {
  const dir = app();
  const storeFile = join(dir, "store.config.json");
  const edit = (change) => {
    const store = JSON.parse(readFileSync(storeFile, "utf8"));
    change(store.apple.info);
    writeFileSync(storeFile, JSON.stringify(store));
  };
  edit((info) => (info.sv.screenshots = { APP_IPHONE_65: ["./old/a.png"], APP_IPHONE_67: ["./old/b.png"] }));
  const first = proof(dir);
  sign(first.config);
  const result = exportProof(first.config, { to: "eas" });
  const read = () => JSON.parse(readFileSync(storeFile, "utf8")).apple.info;
  const [path] = read().sv.screenshots.APP_IPHONE_67;
  assert.match(path, /^\.\/store\/screenshots\/sv\/iphone-6\.9\/01-home-[0-9a-f]{8}\.png$/);
  assert.ok(existsSync(join(dir, path)));
  assert.deepEqual(read().sv.screenshots.APP_IPHONE_65, ["./old/a.png"]);
  assert.deepEqual(result.strays, ["./old/a.png"]);
  assert.equal(read().sv.title, "Exempel");
  assert.equal(result.storeFile, realpathSync(storeFile));
  assert.equal(verify(load({ app: dir })).ok, true);

  // The next proof no longer covers Swedish: its exported files and their listing go.
  writeFileSync(join(dir, "shotseal.config.json"), JSON.stringify({ locales: ["en-US"], screens: [{ id: "home", expect: "Home", caption: "Hello" }] }));
  const second = proof(dir, { seed: 2 });
  sign(second.config);
  exportProof(second.config, { to: "eas" });
  assert.ok(!existsSync(join(dir, path)));
  assert.deepEqual(read().sv.screenshots, { APP_IPHONE_65: ["./old/a.png"] });
  assert.equal(read()["en-US"].screenshots.APP_IPHONE_67.length, 1);
});

test("verify --to fastlane checks the actual upload directory without changing it", () => {
  const dir = app();
  const { config } = proof(dir);
  sign(config);
  const check = () => cli("verify", "--app", dir, "--to", "fastlane");
  const target = join(dir, "fastlane", "screenshots");
  assert.equal(check().status, 1);
  assert.equal(existsSync(target), false);
  exportProof(config, { to: "fastlane" });
  assert.equal(check().status, 0);

  const extra = join(target, "en-US", "extra.JPG");
  writeFileSync(extra, "unreviewed");
  const withExtra = check();
  assert.equal(withExtra.status, 1);
  assert.match(withExtra.stdout, /en-US\/extra.JPG/);
  rmSync(extra);
  const copy = join(target, "sv", "iphone-6.9-01-home.png");
  writeFileSync(copy, "edited");
  assert.equal(cli("verify", "--app", dir).status, 0);
  const changed = check();
  assert.equal(changed.status, 1);
  assert.match(changed.stdout, /iphone-6.9-01-home.png.*changed/);
  assert.equal(readFileSync(copy, "utf8"), "edited");
  rmSync(copy);
  assert.equal(check().status, 1);
  assert.equal(existsSync(copy), false);
});

test("verify --to eas checks the exported files and every ordered display list, including a custom directory", () => {
  const screens = [{ id: "home", expect: "Home", caption: "Hi" }, { id: "next", expect: "Go", caption: "Next" }];
  const dir = app({ config: { screens } });
  const { config } = proof(dir);
  const check = () => cli("verify", "--app", dir, "--to", "eas", "--dir", "promo shots");
  sign(config);
  exportProof(config, { to: "eas", dir: "promo shots" });
  assert.equal(check().status, 0);
  assert.equal(cli("verify", "--app", dir, "--to", "eas").status, 1);

  const file = join(dir, "store.config.json");
  const before = readFileSync(file, "utf8");
  const store = JSON.parse(before);
  const sets = store.apple.info.sv.screenshots;
  const paths = sets.APP_IPHONE_67;
  for (const edited of [
    { APP_IPHONE_67: [...paths].reverse() },
    { APP_IPHONE_67: [paths[0], paths[0]] },
    { APP_IPHONE_67: paths, APP_IPHONE_65: [paths[0]] },
    {},
  ]) {
    store.apple.info.sv.screenshots = edited;
    writeFileSync(file, JSON.stringify(store));
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /sv.*APP_IPHONE/);
    assert.equal(readFileSync(file, "utf8"), JSON.stringify(store));
  }
  writeFileSync(file, before);
  writeFileSync(join(dir, paths[0]), "edited");
  assert.equal(check().status, 1);
});

test("verify rejects ambiguous or unknown export targets and still requires an approved proof", () => {
  const dir = app();
  const { config } = proof(dir);
  const check = (...args) => cli("verify", "--app", dir, ...args);
  assert.match(check("--to", "fastlane").stdout, /nobody has approved/);
  sign(config);
  assert.equal(check("--dir", "images").status, 1);
  assert.equal(check("--to", "other").status, 1);
  exportProof(config, { to: "fastlane" });
  assert.equal(check("--to", "fastlane", "--commit").status, 1);
});

test("the EAS export needs store text for every locale it exports", () => {
  const dir = app({ store: false, config: { locales: ["sv", "en-US"] } });
  const { config } = proof(dir);
  sign(config);
  assert.throws(() => exportProof(config, { to: "eas" }), /reads screenshots from the store file, and there is none/);
  assert.ok(!existsSync(join(dir, "store.config.json")));
  assert.equal(verify(load({ app: dir })).ok, true);
});

test("two runs cannot write one output directory, and a dead run's lock is taken over", async () => {
  const { config } = proof(app());
  await withLock(config.outDir, async () => {
    await assert.rejects(withLock(config.outDir, () => {}), /Another shotseal run is using/);
  });
  writeFileSync(join(config.outDir, "lock"), "");
  await assert.rejects(withLock(config.outDir, () => {}), /If none is, delete/);
  writeFileSync(join(config.outDir, "lock"), "999999999");
  assert.equal(await withLock(config.outDir, () => "done"), "done");
  assert.ok(!existsSync(join(config.outDir, "lock")));
  // While one run is judging a dead lock, a second leaves it alone.
  writeFileSync(join(config.outDir, "lock"), "999999999");
  writeFileSync(join(config.outDir, "lock.takeover"), "1");
  await assert.rejects(withLock(config.outDir, () => {}), /Another shotseal run is using/);
  assert.equal(readFileSync(join(config.outDir, "lock"), "utf8"), "999999999");
  rmSync(join(config.outDir, "lock.takeover"));
  // A run whose lock was taken from it does not remove the new owner's.
  await withLock(config.outDir, () => writeFileSync(join(config.outDir, "lock"), "1"));
  assert.equal(readFileSync(join(config.outDir, "lock"), "utf8"), "1");
});

test("only an empty directory, or one shotseal made, becomes the output directory", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "stage-art"));
  writeFileSync(join(dir, "stage-art", "keep.psd"), "mine");
  await assert.rejects(withLock(dir, () => {}), /has files in it but not the .shotseal-output file/);
  const fresh = join(dir, "out");
  await withLock(fresh, () => {
    mkdirSync(join(fresh, "stage-notes"));
    const stage = stageDir(fresh);
    const next = stageDir(fresh);
    assert.deepEqual([existsSync(stage), existsSync(next), existsSync(join(fresh, "stage-notes"))], [false, true, true]);
  });
  assert.equal(await withLock(fresh, () => "again"), "again");
});

test("render refuses to restamp an old build after the build settings or the steps changed", { skip: process.platform !== "darwin" }, () => {
  const rewrite = (dir, change) => {
    const file = join(dir, "shotseal.config.json");
    const config = JSON.parse(readFileSync(file, "utf8"));
    change(config);
    writeFileSync(file, JSON.stringify(config));
  };
  const built = app();
  proof(built);
  rewrite(built, (config) => (config.build = { env: { APP_VARIANT: "staging" } }));
  assert.match(cli("render", "--app", built).stderr, /The build settings, the app version or its name changed since the build/);
  const stepped = app();
  proof(stepped);
  rewrite(stepped, (config) => (config.screens[0].steps = [{ scroll: "down" }]));
  assert.match(cli("render", "--app", stepped).stderr, /Locales, devices or steps changed since the capture/);
  assert.ok(existsSync(join(stepped, ".shotseal", "proof", "manifest.json")));
});

test("the EAS export changes nothing when the store file's screenshot lists are not lists", () => {
  for (const screenshots of ["./one.png", { APP_IPHONE_65: "./one.png" }, { APP_IPHONE_65: [5] }]) {
    const dir = app();
    const storeFile = join(dir, "store.config.json");
    const store = JSON.parse(readFileSync(storeFile, "utf8"));
    store.apple.info["en-US"].screenshots = screenshots;
    writeFileSync(storeFile, JSON.stringify(store));
    const before = readFileSync(storeFile, "utf8");
    const { config } = proof(dir);
    sign(config);
    assert.throws(() => exportProof(config, { to: "eas" }), /Nothing was exported: apple\.info\.en-US.* is not what EAS expects/);
    const checked = cli("verify", "--app", dir, "--to", "eas");
    assert.equal(checked.status, 1);
    assert.match(checked.stderr, /Verification failed.*apple\.info\.en-US/);
    assert.equal(readFileSync(storeFile, "utf8"), before);
    assert.ok(!existsSync(join(dir, "store", "screenshots")));
  }
});

test("an unreadable list of earlier exports stops the export with what to do", () => {
  const dir = app();
  const { config } = proof(dir);
  sign(config);
  exportProof(config, { to: "fastlane" });
  const ledger = join(dir, "fastlane", "screenshots", ".shotseal-export.json");
  for (const content of ["{", '{"files":"all"}', "[1]"]) {
    writeFileSync(ledger, content);
    assert.throws(() => exportProof(config, { to: "fastlane" }), /Nothing was exported: .*\.shotseal-export\.json, the list of what the last export wrote, cannot be read/, content);
  }
});

test("the command line names an option it does not know and a proof that is missing", () => {
  const unknown = cli("lint", "--bogus");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /shotseal: Unknown option '--bogus'.* Run "shotseal --help"\./);
  assert.match(cli("help").stdout, /Usage: shotseal <command>/);
  const dir = app();
  for (const command of ["approve", "verify", "export"]) {
    const result = cli(command, "--app", dir, ...(command === "export" ? ["--to", "fastlane"] : []));
    assert.equal(result.status, 1, command);
    assert.match(result.stderr + result.stdout, /No proof|no proof|shotseal run/, command);
  }
});

test("the EAS export takes an earlier export's images off every list, also when the target directory changed", () => {
  const dir = app();
  const storeFile = join(dir, "store.config.json");
  const read = () => JSON.parse(readFileSync(storeFile, "utf8")).apple.info;
  // The file can hold a demo account, so it keeps the permissions it has.
  chmodSync(storeFile, 0o600);
  const first = proof(dir);
  sign(first.config);
  exportProof(first.config, { to: "eas" });
  assert.equal(statSync(storeFile).mode & 0o777, 0o600);
  const [old] = read().sv.screenshots.APP_IPHONE_67;

  // Swedish is dropped, and the next export goes to another directory, so
  // the list of what the first export wrote is not seen.
  const store = JSON.parse(readFileSync(storeFile, "utf8"));
  store.apple.info.sv.screenshots.APP_IPHONE_65 = ["./marketing/sv/ipad-13/09-promo-deadbeef.png", "./old/a.png"];
  writeFileSync(storeFile, JSON.stringify(store));
  writeFileSync(join(dir, "shotseal.config.json"), JSON.stringify({ locales: ["en-US"], screens: [{ id: "home", expect: "Home", caption: "Hello" }] }));
  const second = proof(dir, { seed: 2 });
  sign(second.config);
  const result = exportProof(second.config, { to: "eas", dir: "shots" });
  assert.deepEqual(read().sv.screenshots, { APP_IPHONE_65: ["./old/a.png"] });
  assert.deepEqual(result.stale, ["./marketing/sv/ipad-13/09-promo-deadbeef.png", old]);
  assert.deepEqual(result.strays, ["./old/a.png"]);
  assert.match(read()["en-US"].screenshots.APP_IPHONE_67[0], /^\.\/shots\/en-US\/iphone-6\.9\/01-home-[0-9a-f]{8}\.png$/);
  assert.deepEqual(readdirSync(dir).filter((name) => name.includes("shotseal-tmp")), []);
  assert.equal(verify(load({ app: dir })).ok, true);
});
