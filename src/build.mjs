import { execFileSync } from "node:child_process";
import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { hashFile, sha256, treeDigest } from "./png.mjs";

// Bump when the build steps change, so older cached builds are not reused.
const RECIPE = 2;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const installers = [
  ["package-lock.json", "npm", ["ci", "--no-audit", "--no-fund"]],
  ["pnpm-lock.yaml", "pnpm", ["install", "--frozen-lockfile"]],
  ["yarn.lock", "yarn", ["install", "--frozen-lockfile"]],
  ["bun.lock", "bun", ["install", "--frozen-lockfile"]],
  ["bun.lockb", "bun", ["install", "--frozen-lockfile"]],
];

const text = (bin, args, options = {}) =>
  execFileSync(bin, args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...options }).trim();

// A hook or wrapper script can export GIT_DIR and its relatives, which would
// point every call below at another repository.
const gitEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE)$/.test(name)),
  );
const git = (root, args, options = {}) =>
  execFileSync("git", ["--no-optional-locks", "-C", root, ...args], {
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
    env: gitEnv(),
    ...options,
  });
export const gitText = (root, ...args) => String(git(root, args)).trim();

export function source(appDir) {
  let root;
  try {
    root = realpathSync.native(gitText(appDir, "rev-parse", "--show-toplevel"));
  } catch (error) {
    if (error.code === "ENOENT") throw Error("git was not found. Install the Xcode command line tools.");
    throw Error(`${appDir} is not inside a Git repository. shotproof builds from a commit.`);
  }
  let sha;
  try {
    sha = gitText(root, "rev-parse", "--verify", "HEAD");
  } catch {
    throw Error(`The repository at ${root} has no commits yet. Commit the app first.`);
  }
  // The native call also gives the names in the case they have on disk.
  const prefix = relative(root, realpathSync.native(appDir));
  // Uncommitted changes anywhere in the repository are left out of the
  // build, so the proof says they existed.
  const dirty = gitText(root, "status", "--porcelain") !== "";
  return { root, sha, prefix, dirty };
}

// A file as it is in the commit, whatever the working tree holds.
function committed(src, path) {
  if (!gitText(src.root, "ls-tree", src.sha, "--", path)) return null;
  return git(src.root, ["show", `${src.sha}:${path}`]);
}

export function lockfile(src) {
  for (const dir of src.prefix ? [src.prefix, ""] : [""])
    for (const [file, bin, args] of installers) {
      const bytes = committed(src, join(dir, file));
      if (!bytes) continue;
      // Yarn 2 and later calls its frozen install --immutable.
      const berry = bin === "yarn" && committed(src, join(dir, ".yarnrc.yml"));
      return { dir, file, bin, args: berry ? ["install", "--immutable"] : args, sha256: sha256(bytes) };
    }
  throw Error("No committed lockfile found. A repeatable build needs package-lock.json, pnpm-lock.yaml, yarn.lock or bun.lock.");
}

// git archive leaves these out or rewrites them, so the build would not be
// the committed tree. Stop instead of building something else.
function assertArchivable(src) {
  if (/^160000 /m.test(gitText(src.root, "ls-tree", "-r", src.sha)))
    throw Error("The repository uses Git submodules. shotproof cannot build those from a commit.");
  let special = "";
  try {
    special = gitText(src.root, "grep", "-l", "-E", "export-ignore|export-subst|filter=lfs", src.sha, "--", ":(glob)**/.gitattributes");
  } catch (error) {
    // git grep exits with 1 when nothing matches.
    if (error.status !== 1) throw error;
  }
  if (special)
    throw Error(
      ".gitattributes uses export-ignore, export-subst or Git LFS. An archive of the commit would differ from a checkout, so shotproof cannot build it.",
    );
  // The same attributes can be set outside the commit, in .git/info/attributes
  // or a global attributes file.
  const answers = String(
    git(src.root, ["check-attr", "-z", "--stdin", "export-ignore", "export-subst"], {
      input: git(src.root, ["ls-tree", "-r", "--name-only", "-z", src.sha]),
      stdio: ["pipe", "pipe", "ignore"],
    }),
  ).split("\0");
  for (let at = 0; at + 2 < answers.length; at += 3)
    if (!["unspecified", "unset"].includes(answers[at + 2]))
      throw Error(
        `${answers[at]} has the ${answers[at + 1]} attribute, set outside the commit (.git/info/attributes or a global attributes file). An archive of the commit would differ from it, so shotproof cannot build it.`,
      );
}

// What a tool says its version is. A tool that is there but fails, such as
// xcodebuild before its license is accepted, says why.
export function toolVersion(bin, args = ["--version"], where = {}) {
  try {
    return text(bin, args, { stdio: ["ignore", "pipe", "pipe"], ...where }).replace(/\s+/g, " ");
  } catch (error) {
    if (error.code === "ENOENT") throw Error(`${bin} was not found.`);
    throw Error(`${bin} ${args.join(" ")} failed: ${String(error.stderr ?? "").trim().split("\n").at(-1) || error.message}`);
  }
}

// `where` is the directory and environment the install will run in: a
// version manager can pick another package manager per project.
export function toolchain(installer, where = {}) {
  return {
    xcode: toolVersion("xcodebuild", ["-version"], where),
    cocoapods: toolVersion("pod", ["--version"], where),
    // The node on PATH runs the build, which need not be the one running shotproof.
    node: toolVersion("node", ["--version"], where),
    arch: process.arch,
    ...(installer && { installer: installer + " " + toolVersion(installer, ["--version"], where) }),
  };
}

// The build tools get a small fixed environment, not the whole shell: a token
// in the shell could otherwise make a build plugin upload something, and a
// stray variable could change the app without changing the commit.
const inherited = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LC_ALL", "LC_CTYPE", "DEVELOPER_DIR", "GEM_HOME", "GEM_PATH"];

export function buildEnv(config, from = process.env) {
  const env = { LANG: from.LANG ?? "en_US.UTF-8" };
  for (const name of [...inherited, ...config.build.passEnv]) if (from[name] !== undefined) env[name] = from[name];
  return {
    ...env,
    ...config.build.env,
    CI: "1",
    EXPO_NO_TELEMETRY: "1",
    COCOAPODS_DISABLE_STATS: "true",
    SENTRY_DISABLE_AUTO_UPLOAD: "true",
  };
}

export function readPlist(app, key) {
  return text("plutil", ["-extract", key, "raw", "-o", "-", join(app, "Info.plist")]);
}

// Hashes of what actually runs, so a capture can prove which build it used.
export function fingerprint(app) {
  const executable = join(app, readPlist(app, "CFBundleExecutable"));
  const js = join(app, "main.jsbundle");
  if (!existsSync(js) || !statSync(js).size)
    throw Error("The app has no embedded JavaScript bundle. Screenshots need a Release build.");
  return {
    bundleId: readPlist(app, "CFBundleIdentifier"),
    version: readPlist(app, "CFBundleShortVersionString"),
    build: readPlist(app, "CFBundleVersion"),
    js: hashFile(js),
    executable: hashFile(executable),
  };
}

const CACHE_MARKER = ".shotproof-cache";

// The cache is swept, so it has to be a directory of shotproof's own.
export function cacheRoot() {
  const dir = process.env.SHOTPROOF_CACHE || join(homedir(), "Library", "Caches", "shotproof");
  if (!isAbsolute(dir)) throw Error("SHOTPROOF_CACHE must be an absolute path.");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Old entries in it are deleted later, so only a directory that was empty
  // when shotproof first saw it is used. The marker is written before
  // anything else.
  // Listed before the marker is looked for: another first run may write it in between.
  const names = readdirSync(dir);
  if (!existsSync(join(dir, CACHE_MARKER))) {
    if (names.length)
      throw Error(`${dir} has files in it that shotproof did not put there. Point SHOTPROOF_CACHE at an empty directory.`);
    writeFileSync(join(dir, CACHE_MARKER), "");
  }
  return dir;
}

export function cacheKey(src, tools, config, env = {}) {
  return sha256(
    JSON.stringify([RECIPE, src.sha, src.prefix, tools, config.build, config.build.passEnv?.map((name) => env[name] ?? null)]),
  ).slice(0, 32);
}

// An over-the-air update would replace the committed JavaScript at launch.
// Returns how many expo-updates settings files were switched off.
function disableUpdates(ios) {
  let patched = 0;
  for (const name of readdirSync(ios)) {
    const plist = join(ios, name, "Supporting", "Expo.plist");
    if (!existsSync(plist)) continue;
    text("plutil", ["-replace", "EXUpdatesEnabled", "-bool", "NO", plist]);
    text("plutil", ["-replace", "EXUpdatesCheckOnLaunch", "-string", "NEVER", plist]);
    patched++;
  }
  return patched;
}

function assertSameApp(print, config) {
  if (print.bundleId !== config.app.bundleId || print.version !== config.app.version)
    throw Error(
      `The commit builds ${print.bundleId} ${print.version}, but app.json in the working directory says ${config.app.bundleId} ${config.app.version}. Commit app.json, or put it back.`,
    );
}

// Builds the app for the simulator from the committed tree only. Nothing from
// the working directory is used.
export function build(config, { log = console.log, run = execFileSync } = {}) {
  const src = source(config.appDir);
  const lock = lockfile(src);
  const env = buildEnv(config);
  const tools = toolchain(lock.bin, { cwd: join(src.root, lock.dir), env });
  const key = cacheKey(src, tools, config, env);
  const cache = cacheRoot();
  const builds = mkdirp(join(cache, "builds"));
  const entry = join(builds, key);
  const record = join(entry, "build.json");
  const reuse = () => {
    const cached = JSON.parse(readFileSync(record, "utf8"));
    const app = join(entry, cached.app);
    if (treeDigest(app) !== cached.tree) throw Error("its files changed after it was built");
    utimesSync(entry, new Date(), new Date());
    return { ...cached, app, cached: true, dirty: src.dirty };
  };
  if (existsSync(entry)) {
    let cached;
    try {
      cached = reuse();
    } catch (error) {
      log(`The cached build cannot be used (${error.message}). Rebuilding.`);
      rmSync(entry, { recursive: true, force: true });
    }
    if (cached) {
      assertSameApp(cached.fingerprint, config);
      log(`Using cached build of ${src.sha.slice(0, 8)}`);
      return cached;
    }
  }
  assertArchivable(src);
  const works = mkdirp(join(cache, "work"));
  sweep(works, (name) => name.startsWith("build-"), 0, DAY);
  const work = mkdtempSync(join(works, "build-"));
  // Tool output goes to a log file. Only the end of it is shown, on failure.
  const logs = mkdirp(join(cache, "logs"));
  const logFile = join(logs, `${key}-${process.pid}.log`);
  writeFileSync(logFile, "", { mode: 0o600 });
  sweep(logs, (name) => /^[0-9a-f]{32}-\d+\.log$/.test(name), 10);
  const step = (title, minutes, bin, args, cwd) => {
    log(title);
    const out = openSync(logFile, "a");
    try {
      run(bin, args, { cwd, env, stdio: ["ignore", out, out], timeout: minutes * MINUTE });
    } catch (error) {
      // What is shown ends up in terminals and CI logs. The log file keeps
      // whatever the tools printed.
      const secrets = config.build.passEnv.map((name) => env[name]).filter((value) => value?.length >= 6);
      const tail = secrets
        .reduce((text, value) => text.replaceAll(value, "***"), readFileSync(logFile, "utf8"))
        .trimEnd()
        .split("\n")
        .slice(-25)
        .join("\n");
      const why = error.code === "ETIMEDOUT" ? `took longer than ${minutes} minutes` : `exited with ${error.status ?? error.code}`;
      throw Error(`${title} failed (${bin} ${why}).\n${tail}\nFull log: ${logFile}`);
    } finally {
      closeSync(out);
    }
  };
  try {
    const archive = join(work, "source.tar");
    git(src.root, ["archive", "-o", archive, src.sha]);
    const tree = join(work, "src");
    mkdirSync(tree);
    text("tar", ["-xf", archive, "-C", tree]);
    // Attribute files outside the commit can also make the archive drop files.
    const missing = String(git(src.root, ["ls-tree", "-r", "--name-only", "-z", src.sha]))
      .split("\0")
      .filter((path) => path && !lstatSync(join(tree, path), { throwIfNoEntry: false }));
    if (missing.length)
      throw Error(
        `${missing.length} committed file(s) are not in the archive of the commit, for example ${missing[0]}. An export-ignore rule in .git/info/attributes or in a global attributes file leaves them out.`,
      );
    const appDir = join(tree, src.prefix);
    const installDir = join(tree, lock.dir);
    step(`Installing dependencies with ${lock.bin}`, 30, lock.bin, lock.args, installDir);
    // A workspace hoists the Expo CLI to where the lockfile is.
    const expo =
      [appDir, installDir].map((dir) => join(dir, "node_modules", ".bin", "expo")).find(existsSync) ??
      join(appDir, "node_modules", ".bin", "expo");
    step("Generating the iOS project", 15, expo, ["prebuild", "--platform", "ios", "--no-install"], appDir);
    const ios = join(appDir, "ios");
    const updates = [appDir, installDir].some((dir) => existsSync(join(dir, "node_modules", "expo-updates")));
    if (!disableUpdates(ios) && updates)
      throw Error("The app uses expo-updates, but its settings file (ios/<name>/Supporting/Expo.plist) was not found, so updates could not be switched off for this build.");
    step("Installing CocoaPods", 30, "pod", ["install"], ios);
    const workspaces = readdirSync(ios).filter((f) => f.endsWith(".xcworkspace"));
    if (workspaces.length !== 1) throw Error("Expected one .xcworkspace in ios/, found " + workspaces.length);
    const derived = join(work, "derived");
    step("Building for the simulator (this takes several minutes)", 90, "xcodebuild", [
      "-quiet",
      "-workspace",
      workspaces[0],
      "-scheme",
      config.build.scheme ?? workspaces[0].replace(/\.xcworkspace$/, ""),
      "-configuration",
      config.build.configuration,
      "-destination",
      "generic/platform=iOS Simulator",
      "-derivedDataPath",
      derived,
      "CODE_SIGNING_ALLOWED=NO",
      "ARCHS=" + (process.arch === "arm64" ? "arm64" : "x86_64"),
      "COMPILER_INDEX_STORE_ENABLE=NO",
      "build",
    ], ios);
    const products = join(derived, "Build", "Products", config.build.configuration + "-iphonesimulator");
    const apps = readdirSync(products).filter((f) => f.endsWith(".app"));
    if (apps.length !== 1) throw Error("Expected one .app in the build output, found " + apps.length);
    const built = join(products, apps[0]);
    if (readPlist(built, "DTPlatformName") !== "iphonesimulator")
      throw Error("The build output is not a simulator app");
    const print = fingerprint(built);
    assertSameApp(print, config);
    const stage = mkdtempSync(join(builds, "stage-"));
    cpSync(built, join(stage, apps[0]), { recursive: true, verbatimSymlinks: true });
    const result = {
      app: apps[0],
      sha: src.sha,
      verified: true,
      lockfile: { file: lock.file, sha256: lock.sha256 },
      toolchain: tools,
      fingerprint: print,
      tree: treeDigest(join(stage, apps[0])),
    };
    writeFileSync(join(stage, "build.json"), JSON.stringify(result, null, 2));
    try {
      renameSync(stage, entry);
    } catch (error) {
      // Another run finished the same build first. Use that one.
      rmSync(stage, { recursive: true, force: true });
      if (!existsSync(record)) throw error;
      return reuse();
    }
    sweep(builds, (name) => /^[0-9a-f]{32}$/.test(name) && existsSync(join(builds, name, "build.json")), 5);
    sweep(builds, (name) => name.startsWith("stage-"), 0, DAY);
    return { ...result, app: join(entry, apps[0]), cached: false, dirty: src.dirty };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// For a simulator app built some other way. The proof then says the commit
// is unverified, because nothing ties the binary to the source.
export function adopt(config, appPath) {
  const app = realpathSync(appPath);
  if (readPlist(app, "DTPlatformName") !== "iphonesimulator")
    throw Error(appPath + " is not a simulator app");
  const print = fingerprint(app);
  if (print.bundleId !== config.app.bundleId)
    throw Error(`${appPath} is ${print.bundleId}, expected ${config.app.bundleId}`);
  let src = null;
  try {
    src = source(config.appDir);
  } catch {}
  return {
    app,
    sha: src?.sha ?? null,
    verified: false,
    lockfile: null,
    toolchain: toolchain(),
    fingerprint: print,
    cached: false,
    dirty: src?.dirty ?? false,
  };
}

// Removes entries of `dir` that `match`, keeping the `keep` most recently
// used, and of the rest only those untouched for `olderThan` milliseconds.
// Builds are a few hundred megabytes each; an interrupted run leaves its
// working directory behind.
function sweep(dir, match, keep, olderThan = 0) {
  const entries = readdirSync(dir)
    .filter(match)
    .map((name) => [statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs ?? 0, name])
    .sort((a, b) => b[0] - a[0]);
  for (const [used, name] of entries.slice(keep))
    if (Date.now() - used >= olderThan) rmSync(join(dir, name), { recursive: true, force: true });
}

function mkdirp(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
