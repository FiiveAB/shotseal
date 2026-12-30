import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { adopt, build, buildEnv, cacheKey, cacheRoot, lockfile, source } from "../src/build.mjs";
import { tmp } from "./helpers.mjs";

const mac = process.platform === "darwin";
// Without the shell's Git variables: an exported GIT_DIR, as inside a Git
// hook, would make these commands write to that repository.
const gitEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
const git = (dir, ...args) =>
  execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", env: gitEnv() });

function repo() {
  const root = realpathSync(tmp());
  const appDir = join(root, "apps", "mobile");
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, "app.json"), "{}");
  writeFileSync(join(appDir, "screen.js"), "committed");
  writeFileSync(join(root, "package-lock.json"), "{}");
  git(root, "init", "-q");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  return { root, appDir };
}

function plist(values) {
  return `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${Object.entries(values)
    .map(([k, v]) => `<key>${k}</key><string>${v}</string>`)
    .join("")}</dict></plist>`;
}

function fakeApp(dir, { bundleId = "com.example.app", version = "1.2.0", js = "bundle" } = {}) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "Info.plist"),
    plist({ CFBundleExecutable: "Example", CFBundleIdentifier: bundleId, CFBundleShortVersionString: version, CFBundleVersion: "7", DTPlatformName: "iphonesimulator" }),
  );
  writeFileSync(join(dir, "Example"), "binary");
  if (js) writeFileSync(join(dir, "main.jsbundle"), js);
  return dir;
}

// Stands in for npm, expo, pod and xcodebuild, and records what the build saw.
function tools(seen, app = {}) {
  return (bin, args, options) => {
    const name = basename(bin);
    seen.push(name);
    if (name === "npm") seen.tree = readFileSync(join(options.cwd, "apps", "mobile", "screen.js"), "utf8");
    if (name === "npm" && app.updates) mkdirSync(join(options.cwd, "node_modules", "expo-updates"), { recursive: true });
    if (name === "expo") {
      mkdirSync(join(options.cwd, "ios", "Example.xcworkspace"), { recursive: true });
      mkdirSync(join(options.cwd, "ios", "Example", "Supporting"), { recursive: true });
      if (app.updates !== "no settings file")
        writeFileSync(join(options.cwd, "ios", "Example", "Supporting", "Expo.plist"), plist({ EXUpdatesRuntimeVersion: "1" }));
      seen.untracked = existsSync(join(options.cwd, "notes.txt"));
    }
    if (name === "pod")
      seen.updates = readFileSync(join(options.cwd, "Example", "Supporting", "Expo.plist"), "utf8").replace(/\s+/g, "");
    if (name === "xcodebuild") {
      const derived = args[args.indexOf("-derivedDataPath") + 1];
      fakeApp(join(derived, "Build", "Products", "Release-iphonesimulator", "Example.app"), app);
      seen.env = options.env;
    }
  };
}

const config = (appDir) => ({
  appDir,
  app: { bundleId: "com.example.app", version: "1.2.0" },
  build: { env: { APP_VARIANT: "store" }, passEnv: ["NPM_TOKEN"], configuration: "Release" },
});

test("finds the commit, the app's place in the repo and uncommitted changes anywhere in it", () => {
  const { root, appDir } = repo();
  const clean = source(appDir);
  assert.deepEqual([clean.root, clean.prefix, clean.dirty], [root, "apps/mobile", false]);
  assert.match(clean.sha, /^[0-9a-f]{40}$/);
  writeFileSync(join(root, "package-lock.json"), "edited outside the app");
  assert.equal(source(appDir).dirty, true);
  assert.throws(() => source(tmpdir()), /not inside a Git repository/);
});

test("reads the lockfile from the commit, in the app or the repo root, and insists on one", () => {
  const { root, appDir } = repo();
  const committed = lockfile(source(appDir));
  assert.deepEqual([committed.bin, committed.dir], ["npm", ""]);
  // An uncommitted lockfile is not what the build installs from.
  writeFileSync(join(root, "package-lock.json"), "edited");
  writeFileSync(join(appDir, "pnpm-lock.yaml"), "");
  assert.equal(lockfile(source(appDir)).sha256, committed.sha256);
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "pnpm");
  assert.deepEqual([lockfile(source(appDir)).bin, lockfile(source(appDir)).dir], ["pnpm", "apps/mobile"]);
  git(root, "rm", "-q", "-r", "--cached", "package-lock.json", "apps/mobile/pnpm-lock.yaml");
  git(root, "commit", "-q", "-m", "none");
  assert.throws(() => lockfile(source(appDir)), /No committed lockfile found/);
});

test("uses the frozen install of the yarn version the repo is on", () => {
  const { root, appDir } = repo();
  git(root, "mv", "package-lock.json", "yarn.lock");
  git(root, "commit", "-q", "-m", "yarn");
  assert.deepEqual(lockfile(source(appDir)).args, ["install", "--frozen-lockfile"]);
  writeFileSync(join(root, ".yarnrc.yml"), "nodeLinker: node-modules");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "berry");
  assert.deepEqual(lockfile(source(appDir)).args, ["install", "--immutable"]);
});

test("gives the build tools a fixed environment, not the shell's", () => {
  const env = buildEnv(config("."), { PATH: "/bin", HOME: "/h", NPM_TOKEN: "t", SENTRY_AUTH_TOKEN: "s", EXPO_PUBLIC_API: "staging" });
  assert.deepEqual(env, {
    LANG: "en_US.UTF-8", PATH: "/bin", HOME: "/h", NPM_TOKEN: "t", APP_VARIANT: "store",
    CI: "1", EXPO_NO_TELEMETRY: "1", COCOAPODS_DISABLE_STATS: "true", SENTRY_DISABLE_AUTO_UPLOAD: "true",
  });
});

test("the cache key follows the commit, the toolchain, the build settings and passed variables", () => {
  const src = { sha: "a", prefix: "" };
  const tool = { xcode: "Xcode 1", cocoapods: "1.0", node: "v22", arch: "arm64" };
  const settings = { build: { env: {}, passEnv: ["NPM_TOKEN"] } };
  const base = cacheKey(src, tool, settings, { NPM_TOKEN: "a" });
  assert.equal(cacheKey(src, tool, settings, { NPM_TOKEN: "a", OTHER: "x" }), base);
  assert.notEqual(cacheKey({ ...src, sha: "b" }, tool, settings, { NPM_TOKEN: "a" }), base);
  assert.notEqual(cacheKey(src, { ...tool, xcode: "Xcode 2" }, settings, { NPM_TOKEN: "a" }), base);
  assert.notEqual(cacheKey(src, { ...tool, node: "v24" }, settings, { NPM_TOKEN: "a" }), base);
  assert.notEqual(cacheKey(src, tool, { build: { env: { A: "1" }, passEnv: ["NPM_TOKEN"] } }, { NPM_TOKEN: "a" }), base);
  assert.notEqual(cacheKey(src, tool, settings, { NPM_TOKEN: "b" }), base);
});

test("builds the committed tree only, then reuses the result", { skip: !mac }, () => {
  process.env.SHOTPROOF_CACHE = tmp("cache");
  const { appDir } = repo();
  writeFileSync(join(appDir, "screen.js"), "not committed");
  writeFileSync(join(appDir, "notes.txt"), "untracked");
  const seen = [];
  const first = build(config(appDir), { log() {}, run: tools(seen) });
  assert.deepEqual([...seen], ["npm", "expo", "pod", "xcodebuild"]);
  assert.equal(seen.tree, "committed");
  assert.equal(seen.untracked, false);
  assert.equal(seen.env.APP_VARIANT, "store");
  assert.equal(seen.env.SENTRY_DISABLE_AUTO_UPLOAD, "true");
  assert.match(seen.updates, /<key>EXUpdatesEnabled<\/key><false\/>/);
  assert.match(seen.updates, /<key>EXUpdatesCheckOnLaunch<\/key><string>NEVER<\/string>/);
  assert.deepEqual(
    [first.verified, first.cached, first.dirty, first.fingerprint.bundleId, first.lockfile.file],
    [true, false, true, "com.example.app", "package-lock.json"],
  );
  assert.ok(existsSync(join(first.app, "main.jsbundle")));

  const again = [];
  const second = build(config(appDir), { log() {}, run: tools(again) });
  assert.deepEqual([...again], []);
  assert.deepEqual([second.cached, second.app, second.fingerprint], [true, first.app, first.fingerprint]);

  // An uncommitted version bump is an error, not a reason to throw the build away.
  const bumped = { ...config(appDir), app: { bundleId: "com.example.app", version: "1.3.0" } };
  assert.throws(() => build(bumped, { log() {}, run: tools(again) }), /The commit builds com.example.app 1.2.0, but app.json in the working directory says com.example.app 1.3.0/);
  assert.deepEqual([[...again], existsSync(first.app)], [[], true]);

  // A cached app with any file edited, added or missing is thrown away, not trusted.
  for (const tamper of [
    (app) => writeFileSync(join(app, "logo.png"), "added"),
    (app) => rmSync(join(app, "main.jsbundle")),
  ]) {
    tamper(build(config(appDir), { log() {}, run: tools([]) }).app);
    const rebuilt = [];
    assert.equal(build(config(appDir), { log() {}, run: tools(rebuilt) }).cached, false);
    assert.equal(rebuilt.length, 4);
  }
});

test("keeps only the most recently used builds", { skip: !mac }, () => {
  const cache = (process.env.SHOTPROOF_CACHE = tmp("cache"));
  const { root, appDir } = repo();
  const built = [];
  for (let i = 0; i < 6; i++) {
    writeFileSync(join(appDir, "screen.js"), "version " + i);
    git(root, "commit", "-q", "-am", "change " + i);
    built.push(build(config(appDir), { log() {}, run: tools([]) }).app);
  }
  assert.equal(readdirSync(join(cache, "builds")).length, 5);
  assert.deepEqual(built.map((app) => existsSync(app)), [false, true, true, true, true, true]);
});

test("shows the end of the tool output when a build step fails", { skip: !mac }, () => {
  process.env.SHOTPROOF_CACHE = tmp("cache");
  const { appDir } = repo();
  const failing = (bin, args, options) => {
    writeSync(options.stdio[1], `export NPM_TOKEN=${options.env.NPM_TOKEN}\nerror: missing module\n`);
    throw Object.assign(Error("x"), { status: 1 });
  };
  process.env.NPM_TOKEN = "npm_not-a-real-token";
  try {
    // A variable named in passEnv is not printed, whatever the tool echoes.
    assert.throws(() => build(config(appDir), { log() {}, run: failing }), /npm exited with 1\)\.\nexport NPM_TOKEN=\*\*\*\nerror: missing module\nFull log: .*\.log/);
    // Also when the shown lines start in the middle of the value.
    process.env.NPM_TOKEN = "first-line\nsecond-line";
    const long = (bin, args, options) => {
      writeSync(options.stdio[1], `${options.env.NPM_TOKEN}\n${"line\n".repeat(24)}`);
      throw Object.assign(Error("x"), { status: 1 });
    };
    assert.throws(() => build(config(appDir), { log() {}, run: long }), (error) => !error.message.includes("second-line"));
  } finally {
    delete process.env.NPM_TOKEN;
  }
});

test("fails when the build is another app or version than app.json says, or has no bundle", { skip: !mac }, () => {
  process.env.SHOTPROOF_CACHE = tmp("cache");
  const { appDir } = repo();
  assert.throws(() => build(config(appDir), { log() {}, run: tools([], { version: "1.1.0" }) }), /The commit builds com.example.app 1.1.0, but app.json in the working directory says com.example.app 1.2.0/);
  assert.throws(() => build(config(appDir), { log() {}, run: tools([], { js: "" }) }), /no embedded JavaScript bundle/);
  assert.throws(
    () => build(config(appDir), { log() {}, run: () => { throw Object.assign(Error("x"), { status: 65 }); } }),
    /Installing dependencies with npm failed \(npm exited with 65\)/,
  );
});

test("sweeps only its own files, and refuses a cache directory that holds anything else", { skip: !mac }, () => {
  const cache = (process.env.SHOTPROOF_CACHE = tmp("cache"));
  const { appDir } = repo();
  const longAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  // Files that end up in a cache shotproof already uses are left alone too.
  cacheRoot();
  mkdirSync(join(cache, "work", "thesis"), { recursive: true });
  utimesSync(join(cache, "work", "thesis"), longAgo, longAgo);
  mkdirSync(join(cache, "work", "build-left-behind"));
  utimesSync(join(cache, "work", "build-left-behind"), longAgo, longAgo);
  mkdirSync(join(cache, "logs"));
  for (let i = 0; i < 12; i++) writeFileSync(join(cache, "logs", `notes-${i}.txt`), "");
  for (let i = 0; i < 12; i++) writeFileSync(join(cache, "logs", `${"a".repeat(32)}-${i}.log`), "");
  build(config(appDir), { log() {}, run: tools([]) });
  assert.deepEqual(readdirSync(join(cache, "work")), ["thesis"]);
  const logs = readdirSync(join(cache, "logs"));
  assert.deepEqual([logs.filter((f) => f.endsWith(".txt")).length, logs.filter((f) => f.endsWith(".log")).length], [12, 10]);

  // A directory that only has folders with the cache's own names is not a cache.
  const home = (process.env.SHOTPROOF_CACHE = tmp("home"));
  mkdirSync(join(home, "work", "build-scripts"), { recursive: true });
  utimesSync(join(home, "work", "build-scripts"), longAgo, longAgo);
  assert.throws(() => build(config(appDir), { log() {}, run: tools([]) }), /has files in it that shotproof did not put there/);
  assert.deepEqual(readdirSync(home), ["work"]);
  assert.ok(existsSync(join(home, "work", "build-scripts")));
  process.env.SHOTPROOF_CACHE = "relative/cache";
  assert.throws(() => build(config(appDir), { log() {}, run: tools([]) }), /must be an absolute path/);
});

test("stops when expo-updates is installed and could not be switched off", { skip: !mac }, () => {
  process.env.SHOTPROOF_CACHE = tmp("cache");
  const { appDir } = repo();
  assert.throws(() => build(config(appDir), { log() {}, run: tools([], { updates: "no settings file" }) }), /uses expo-updates, but its settings file/);
  assert.equal(build(config(appDir), { log() {}, run: tools([], { updates: true }) }).cached, false);
});

test("refuses repositories whose archive would differ from a checkout", { skip: !mac }, () => {
  process.env.SHOTPROOF_CACHE = tmp("cache");
  const local = repo();
  mkdirSync(join(local.root, ".git", "info"), { recursive: true });
  writeFileSync(join(local.root, ".git", "info", "attributes"), "apps/mobile/screen.js export-ignore\n");
  assert.throws(() => build(config(local.appDir), { log() {}, run: tools([]) }), /apps\/mobile\/screen.js has the export-ignore attribute, set outside the commit/);
  writeFileSync(join(local.root, ".git", "info", "attributes"), "*.js export-subst\n");
  assert.throws(() => build(config(local.appDir), { log() {}, run: tools([]) }), /apps\/mobile\/screen.js has the export-subst attribute/);
  const attributes = repo();
  writeFileSync(join(attributes.appDir, ".gitattributes"), "secret.js export-ignore\n");
  git(attributes.root, "add", ".");
  git(attributes.root, "commit", "-q", "-m", "attributes");
  assert.throws(() => build(config(attributes.appDir), { log() {}, run: tools([]) }), /export-ignore, export-subst or Git LFS/);

  const modules = repo();
  const inner = repo();
  git(modules.root, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner.root, "vendor");
  git(modules.root, "commit", "-q", "-m", "submodule");
  assert.throws(() => build(config(modules.appDir), { log() {}, run: tools([]) }), /uses Git submodules/);
});

test("a build made elsewhere is accepted but marked unverified", { skip: !mac }, () => {
  const { appDir } = repo();
  const app = fakeApp(join(tmp(), "Example.app"));
  const adopted = adopt(config(appDir), app);
  assert.deepEqual([adopted.verified, adopted.lockfile, adopted.fingerprint.version], [false, null, "1.2.0"]);
  assert.throws(() => adopt({ ...config(appDir), app: { bundleId: "com.other.app" } }, app), /expected com.other.app/);
});

test("reads the app's own repository, whatever Git variables the shell exports", () => {
  const { root, appDir } = repo();
  const other = repo();
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  Object.assign(process.env, { GIT_DIR: join(other.root, ".git"), GIT_WORK_TREE: other.root });
  try {
    assert.equal(source(appDir).root, root);
  } finally {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  }
});

test("says so when the repository has no commit yet", () => {
  const root = realpathSync(tmp());
  writeFileSync(join(root, "app.json"), "{}");
  git(root, "init", "-q");
  assert.throws(() => source(root), /has no commits yet/);
});

test("finds the app when its path is typed in another case than on disk", { skip: !mac }, () => {
  const { root, appDir } = repo();
  const typed = join(root, "APPS", "Mobile");
  // Only where the file system ignores case.
  if (!existsSync(typed)) return;
  assert.deepEqual([source(typed).root, source(typed).prefix], [root, "apps/mobile"]);
});
