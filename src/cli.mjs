import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { displays } from "./apple.mjs";
import { approve, verify } from "./approve.mjs";
import { adopt, build, lockfile, source, toolVersion } from "./build.mjs";
import { capture } from "./capture.mjs";
import { CONFIG_FILE, expoConfig, load, template } from "./config.mjs";
import { driverVersion } from "./driver.mjs";
import { checkExport, exportProof } from "./export.mjs";
import {
  buildKey,
  captureKey,
  imagePath,
  manifestFor,
  originOf,
  publish,
  rawFile,
  readManifest,
  stageDir,
  VERSION,
  withLock,
  writeProof,
} from "./proof.mjs";
import { preflight, render } from "./render.mjs";
import * as simulator from "./simulator.mjs";
import { lint } from "./text.mjs";

const help = `shotseal ${VERSION}
App Store screenshots for Expo apps: built from an exact commit, checked, and
signed off with a code from the review page before anything is exported.

Usage: shotseal <command> [options]

  init       Write a starter ${CONFIG_FILE}
  doctor     Check that this Mac has what a run needs
  devices    Show which simulator model each display uses
  lint       Check store text and captions against App Store limits
  run        Build the commit, capture every screen, render, write the proof
  render     Redo the images from the last capture after a caption or theme change
  approve    Approve the current proof, with the code its review page shows
  verify     Exit 0 only if the approved proof is intact and current
  export     Copy the approved images where an upload tool reads them

Options:
  --config <file>      Configuration file (default ${CONFIG_FILE} in --app, else here)
  --app <dir>          Expo app directory (default: where the configuration is)
  --out <dir>          Output directory (default .shotseal next to the configuration)
  --strict             lint, run: treat warnings as errors
  --app-path <.app>    run: use this simulator build instead of building the commit
  --code <code>        approve: the approval code from the review page
  --by <name>          approve: who approves (default: git user.name)
  --note <text>        approve: a note stored with the approval
  --allow-unverified   approve: accept a build that shotseal did not make
  --commit             verify: also require that the proof was built from HEAD
  --to <fastlane|eas>  export: target layout. verify: also check the exported images and EAS lists
  --dir <dir>          export, verify --to: target directory
`;

const flags = {
  config: { type: "string" },
  app: { type: "string" },
  out: { type: "string" },
  strict: { type: "boolean" },
  "app-path": { type: "string" },
  code: { type: "string" },
  by: { type: "string" },
  note: { type: "string" },
  "allow-unverified": { type: "boolean" },
  commit: { type: "boolean" },
  to: { type: "string" },
  dir: { type: "string" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};

const say = (line) => console.log(line);

function needMac() {
  if (process.platform !== "darwin")
    throw Error("This command drives the iOS simulator and needs macOS with Xcode.");
}

const shortSha = (sha) => (sha ? String(sha).slice(0, 12) : "unknown");

// Renders into a new stage directory and makes it the current proof. `gather`
// puts the captures into the stage and says which build they are of.
async function makeProof(config, findings, gather) {
  const stage = stageDir(config.outDir);
  try {
    const { shots, origin } = await gather(stage);
    const rendered = render(config, shots, (shot) => join(stage, imagePath("screenshots", shot)), { log: say });
    writeProof(stage, manifestFor({ config, origin, shots: rendered, findings }));
  } catch (error) {
    rmSync(stage, { recursive: true, force: true });
    throw error;
  }
  return publish(config.outDir, stage);
}

function report(findings) {
  for (const message of findings.errors) say("  error    " + message);
  for (const message of findings.warnings) say("  warning  " + message);
}

const commands = {
  init(options) {
    const appDir = resolve(options.app ?? ".");
    const file = resolve(options.config ?? join(appDir, CONFIG_FILE));
    if (existsSync(file)) throw Error(file + " already exists");
    expoConfig(appDir);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(template(), null, 2) + "\n");
    say("Wrote " + file);
    // The output holds unreleased screenshots and the approver's name.
    const ignore = join(dirname(file), ".gitignore");
    const ignored = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
    if (!/^\/?\.shotseal\/?$/m.test(ignored)) {
      appendFileSync(ignore, (ignored && !ignored.endsWith("\n") ? "\n" : "") + ".shotseal/\n");
      say("Added .shotseal/ to " + ignore);
    }
    say("Describe each screen in it and commit both files. Then run: shotseal doctor");
  },

  doctor(options) {
    let failed = false;
    const check = (title, test) => {
      try {
        say("  ok    " + title + ": " + test());
      } catch (error) {
        failed = true;
        say("  FAIL  " + title + ": " + error.message.replaceAll("\n", "\n        "));
      }
    };
    check("Node", () => {
      const [major, minor] = process.versions.node.split(".").map(Number);
      if (major < 22 || (major === 22 && minor < 13)) throw Error(process.version + " is older than 22.13");
      return process.version;
    });
    check("macOS", () => {
      needMac();
      return process.arch;
    });
    check("Xcode", () => toolVersion("xcodebuild", ["-version"]).replace(/ Build version.*/, ""));
    check("Swift compiler", () => toolVersion("xcrun", ["swiftc", "--version"]).replace(/ Target:.*/, ""));
    check("CocoaPods", () => toolVersion("pod"));
    check("Simulator driver", () => "agent-device " + driverVersion());
    let config;
    check("Configuration", () => {
      config = load(options);
      return `${config.screens.length} screen(s), ${config.locales.join(", ")}`;
    });
    for (const display of config?.devices ?? Object.keys(displays))
      check(displays[display].label, () => {
        const { type, runtime } = simulator.resolve(display);
        return `${type.name}, iOS ${runtime.version}`;
      });
    check("Leftover simulators", () => {
      const left = Object.values(JSON.parse(simulator.simctl("list", "devices", "-j")).devices)
        .flat()
        .filter((device) => device.name.startsWith("shotseal-"));
      if (left.length)
        throw Error(
          `${left.length} from an interrupted run. If no run is in progress: xcrun simctl delete ${left.map((d) => d.udid).join(" ")}`,
        );
      return "none";
    });
    if (config) {
      let src;
      check("Git commit", () => {
        src = source(config.appDir);
        return shortSha(src.sha) + (src.dirty ? " (uncommitted changes will not be in the build)" : "");
      });
      if (src) check("Lockfile", () => lockfile(src).file);
    }
    return failed ? 1 : 0;
  },

  devices() {
    needMac();
    for (const [id, display] of Object.entries(displays)) {
      let model;
      try {
        const { type, runtime } = simulator.resolve(id);
        model = `${type.name}, iOS ${runtime.version}`;
      } catch (error) {
        model = error.message.split("\n")[0];
      }
      say(`  ${id.padEnd(11)} ${display.size.join("x").padEnd(10)} ${model}`);
    }
  },

  lint(options) {
    const config = load(options);
    const findings = lint(config, options);
    // Whether a caption fits on the image takes the renderer, which needs Xcode.
    let unfitted = config.theme.layout === "none" ? "" : "needs macOS";
    if (unfitted && process.platform === "darwin" && !findings.errors.length)
      try {
        preflight(config, { log: say });
        unfitted = "";
      } catch (error) {
        if (error.message.startsWith("Screen ")) findings.errors.push(error.message);
        else unfitted = error.message.split("\n")[0];
      }
    report(findings);
    if (unfitted && !findings.errors.length) say(`  note     whether the captions fit on the image was not checked (${unfitted})`);
    const checked = Object.keys(config.metadata).length ? "Store text and captions are" : "Captions are";
    const warned = findings.warnings.length ? ` (${findings.warnings.length} warning(s))` : "";
    say(findings.errors.length ? `${findings.errors.length} error(s)` : `${checked} within the limits${warned}`);
    return findings.errors.length ? 1 : 0;
  },

  async run(options) {
    needMac();
    const config = load(options);
    const findings = lint(config, options);
    if (findings.errors.length) {
      report(findings);
      throw Error("Fix the errors above first. Nothing was built.");
    }
    // Before the build, which takes many minutes, not after it.
    driverVersion();
    preflight(config, { log: say });
    return withLock(config.outDir, async () => {
      const built = options["app-path"] ? adopt(config, options["app-path"]) : build(config, { log: say });
      const failureFile = join(config.outDir, "failure.png");
      rmSync(failureFile, { force: true });
      const proof = await makeProof(config, findings, async (stage) => {
        const { shots, environment } = await capture(config, built, stage, { log: say, failureFile });
        return { shots, origin: originOf(config, built, environment) };
      });
      report(findings);
      if (!built.verified) say("  warning  the app was not built by shotseal, so the proof cannot tie it to a commit");
      if (built.dirty) say("  warning  uncommitted changes exist. They are not in the build.");
      say(`${config.locales.length * config.devices.length * config.screens.length} image(s) from commit ${shortSha(built.sha)}`);
      say("Review: " + join(proof, "index.html"));
      say("Then:   shotseal approve");
    });
  },

  render(options) {
    needMac();
    const config = load(options);
    const findings = lint(config, options);
    if (findings.errors.length) {
      report(findings);
      throw Error("Fix the errors above first.");
    }
    return withLock(config.outDir, async () => {
      const current = join(config.outDir, "proof");
      const old = readManifest(current);
      if (old.capture.key !== captureKey(config))
        throw Error('Locales, devices or steps changed since the capture. Run "shotseal run".');
      if (old.build.key !== buildKey(config))
        throw Error('The build settings, the app version or its name changed since the build. Run "shotseal run".');
      const proof = await makeProof(config, findings, (stage) => {
        const shots = old.screenshots.map((shot) => {
          const file = join(stage, shot.raw);
          mkdirSync(dirname(file), { recursive: true });
          copyFileSync(rawFile(current, shot), file);
          return { locale: shot.locale, device: shot.device, screen: shot.screen, index: shot.index, file, sha256: shot.rawSha256 };
        });
        return { shots, origin: { app: old.app, source: old.source, build: old.build, capture: old.capture } };
      });
      report(findings);
      say(`${old.screenshots.length} image(s) rendered again from the last capture`);
      say("Review: " + join(proof, "index.html"));
      say("Then:   shotseal approve");
    });
  },

  async approve(options) {
    const config = load(options);
    readManifest(join(config.outDir, "proof"));
    let code = options.code;
    if (code === undefined) {
      const page = join(config.outDir, "proof", "index.html");
      if (!process.stdin.isTTY)
        throw Error(`Open ${page}, review it, then run: shotseal approve --code <the approval code shown at its top>`);
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      code = await prompt.question(`Approval code shown at the top of ${page}: `);
      prompt.close();
    }
    const approval = await withLock(config.outDir, () =>
      approve(config, { code, by: options.by, note: options.note, allowUnverified: options["allow-unverified"] }),
    );
    say(
      `Approved ${approval.screenshots} image(s) for version ${approval.version}, commit ${shortSha(approval.commit)}, by ${approval.approvedBy}`,
    );
  },

  verify(options) {
    if (options.dir !== undefined && options.to === undefined)
      throw Error("To check an export directory, use --to fastlane or --to eas with --dir.");
    const config = load(options);
    const { ok, problems, manifest } = verify(config, options);
    if (ok && options.to !== undefined) problems.push(...checkExport(config, manifest, options));
    for (const problem of problems) say("  FAIL  " + problem);
    if (problems.length) return 1;
    say(`Approved proof is intact: ${manifest.screenshots.length} image(s), version ${manifest.app.version}, commit ${shortSha(manifest.source.commit)}`);
    if (options.to) say(`The ${options.to} export matches the approved proof.`);
    return 0;
  },

  async export(options) {
    const config = load(options);
    // Under the lock, so a run cannot swap the images between the check and the copy.
    const result = await withLock(config.outDir, () => exportProof(config, options));
    say(`Copied ${result.files} image(s) to ${result.dir}`);
    if (result.strays.length)
      say(
        `  warning  ${result.strays.length} other image(s) ${result.storeFile ? "listed in the store file" : "there"} were not exported by shotseal, and nobody approved their content. An upload tool would send them too: ${result.strays.slice(0, 5).join(", ")}`,
      );
    if (result.stale?.length)
      say(`  note     took ${result.stale.length} image(s) of an earlier export off the lists in the store file: ${result.stale.slice(0, 5).join(", ")}`);
    if (result.storeFile) say("Listed them in " + result.storeFile + '. Upload with "eas metadata:push".');
  },
};

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: flags, allowPositionals: true });
  } catch (error) {
    // Node's own text goes on about positional arguments.
    throw Error(`${error.message.split(". ")[0].replace(/\.$/, "")}. Run "shotseal --help".`);
  }
  const { values, positionals } = parsed;
  if (values.version) return void say(VERSION);
  const [name, ...rest] = positionals;
  if (values.help || !name || name === "help") return void say(help);
  if (!Object.hasOwn(commands, name) || rest.length)
    throw Error(`Unknown command "${[name, ...rest].join(" ")}". Run "shotseal --help".`);
  return commands[name](values);
}
