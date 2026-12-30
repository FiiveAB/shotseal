import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture, inspectScreen, walk } from "../src/capture.mjs";
import { sha256 } from "../src/png.mjs";
import { png, tmp } from "./helpers.mjs";

const screens = [
  { id: "home", expect: { sv: "Hem", "en-US": "Home" } },
  { id: "detail", steps: [{ tap: { sv: "Öppna", "en-US": "Open" } }, { scroll: "down" }, { link: "example://x" }, { wait: { id: "ready" } }], expect: "Detail" },
];
const front = { surface: "absent", root: "Application", pid: 7, activated: false, truncated: false, text: "" };

function fake({ states = [front], missing = [], restless = false, gone = [], prompts = [true] } = {}) {
  const calls = [];
  const driver = {
    waitFor(target) {
      calls.push("wait " + (target.text ?? "#" + target.id));
      if (missing.includes(target.text)) throw Error("not found");
    },
    tap(target) {
      calls.push("tap " + target.text);
      if (missing.includes(target.text)) throw Error("nothing on screen is named that");
    },
    scroll: (direction) => calls.push("scroll " + direction),
    settle() {
      calls.push("settle");
      if (restless) throw Error("wait stable failed");
    },
    acceptPrompt() {
      calls.push("accept");
      return prompts.length > 1 ? prompts.shift() : prompts[0];
    },
    inspect: () => (states.length > 1 ? states.shift() : states[0]),
    shows: (state, target) => !gone.includes(target.text),
  };
  return { calls, driver, openUrl: (url) => calls.push("open " + url), shot: (screen, index) => (calls.push("shot " + index), { file: screen.id }) };
}

test("walks the screens in order in the right language and shoots after the screen settles", () => {
  const run = fake();
  const frames = walk({ screens, locale: "sv", ...run });
  assert.deepEqual(frames, [{ screen: "home", index: 1, file: "home" }, { screen: "detail", index: 2, file: "detail" }]);
  assert.deepEqual(run.calls, [
    "wait Hem", "settle", "shot 1",
    "tap Öppna", "settle", "scroll down", "settle", "open example://x", "accept", "settle", "wait #ready", "settle",
    "wait Detail", "settle", "shot 2",
  ]);
});

test("stops with the screen and locale when the expected text never shows", () => {
  const run = fake({ missing: ["Home"] });
  assert.throws(() => walk({ screens, locale: "en-US", ...run }), /Screen "home" \(en-US\): the expected screen never appeared\. not found/);
  assert.ok(!run.calls.includes("shot 1"));
});

test("does not accept text that only flashed past", () => {
  const run = fake({ gone: ["Home"] });
  assert.throws(() => walk({ screens, locale: "en-US", ...run }), /the expected text was gone once the screen had settled/);
  assert.ok(!run.calls.includes("shot 1"));
});

test("names the step that failed, and says so when the screen never stops moving", () => {
  assert.throws(() => walk({ screens, locale: "en-US", ...fake({ missing: ["Open"] }) }), /Screen "detail" \(en-US\): step \{"tap":.*did not work/);
  assert.throws(() => walk({ screens, locale: "sv", ...fake({ restless: true }) }), /Screen "home" \(sv\): the screen never stopped moving/);
});

test("refuses to shoot system dialogs, other apps, a restarted app, a cut-off tree and developer UI", () => {
  assert.equal(inspectScreen(front, 7), null);
  assert.match(inspectScreen({ ...front, surface: "presented", root: "Alert" }, 7), /system dialog/);
  assert.match(inspectScreen({ ...front, root: "Alert" }, 7), /system dialog/);
  assert.match(inspectScreen({ ...front, surface: "presented" }, 7), /dialog or a modal screen is presented/);
  assert.match(inspectScreen({ ...front, surface: "unknown", warnings: ["Fell back."] }, 7), /could not tell .* "unknown"\)\. Fell back\./);
  assert.match(inspectScreen({ ...front, pid: undefined }, undefined), /did not report the app's process/);
  assert.match(inspectScreen({ ...front, surface: undefined }, 7), /could not tell/);
  assert.match(inspectScreen({ ...front, activated: true }, 7), /Another app was in front/);
  assert.match(inspectScreen({ ...front, pid: 8 }, 7), /restarted/);
  assert.match(inspectScreen({ ...front, truncated: true }, 7), /more elements/);
  assert.match(inspectScreen({ ...front, text: "Open debugger to view warnings" }, 7), /developer UI/);

  const dialog = fake({ states: [front, { ...front, surface: "presented", root: "Alert", text: "Open in Example?\nCancel" }] });
  assert.throws(() => walk({ screens, locale: "sv", ...dialog }), /Screen "home" \(sv\): A system dialog covers the app\. The screen shows: Open in Example\? \| Cancel/);
  assert.ok(!dialog.calls.includes("shot 1"));
  const crashed = fake({ states: [front, front, { ...front, pid: 9 }] });
  assert.throws(() => walk({ screens, locale: "sv", ...crashed }), /Screen "detail" \(sv\): The app restarted/);
  assert.deepEqual(crashed.calls.filter((c) => c.startsWith("shot")), ["shot 1"]);
});

// A simulator and a driver that only record what was asked of them.
function rig({ size = [1320, 2868], identical = false, installed = { js: "j", executable: "e" } } = {}) {
  const calls = [];
  let taken = 0;
  const simulators = {
    async withSimulator(device, locale, use) {
      calls.push(`simulator ${device} ${locale}`);
      return use({ udid: `${device}-${locale}`, model: "Phone", runtime: "18.2", runtimeBuild: "22C1" });
    },
    cleanStatusBar() {},
    setAppearance: (udid, appearance) => calls.push("appearance " + appearance),
    install: (udid, path) => calls.push("install " + path),
    installedPath: () => "/installed/Example.app",
    launchArgs: (locale) => ["-AppleLanguages", `(${locale})`],
    openUrl() {},
    screenshot(udid, file) {
      writeFileSync(file, png(...size, { seed: identical ? 0 : taken++ }));
    },
  };
  const { driver } = fake();
  const connectTo = () => ({ ...driver, open: (args) => calls.push("open " + args.join(" ")), close: () => calls.push("close") });
  const runDir = tmp();
  const config = {
    devices: ["iphone-6.9"],
    locales: ["sv", "en-US"],
    appearance: "light",
    launchArgs: ["-UITest"],
    app: { bundleId: "com.example.app" },
    screens,
  };
  const build = { app: "/built/Example.app", fingerprint: { js: "j", executable: "e" } };
  const failureFile = join(runDir, "failure.png");
  const run = () => capture(config, build, runDir, { log() {}, failureFile, simulators, connectTo, print: () => installed });
  return { calls, run, runDir, failureFile };
}

test("captures every screen in a new simulator per language, and records where", async () => {
  const { calls, run, runDir } = rig();
  const { shots, environment } = await run();
  assert.deepEqual(shots.map((s) => [s.locale, s.device, s.index, s.screen]), [
    ["sv", "iphone-6.9", 1, "home"], ["sv", "iphone-6.9", 2, "detail"],
    ["en-US", "iphone-6.9", 1, "home"], ["en-US", "iphone-6.9", 2, "detail"],
  ]);
  assert.equal(shots[1].file, join(runDir, "raw", "sv", "iphone-6.9", "02-detail.png"));
  assert.equal(shots[1].sha256, sha256(readFileSync(shots[1].file)));
  assert.deepEqual(environment, { "iphone-6.9": { model: "Phone", runtime: "18.2", runtimeBuild: "22C1" } });
  assert.deepEqual(calls, [
    "simulator iphone-6.9 sv", "appearance light", "install /built/Example.app", "open -AppleLanguages (sv) -UITest", "close",
    "simulator iphone-6.9 en-US", "appearance light", "install /built/Example.app", "open -AppleLanguages (en-US) -UITest", "close",
  ]);
});

test("does not start an installed app that differs from the verified build", async () => {
  const { calls, run } = rig({ installed: { js: "other", executable: "e" } });
  await assert.rejects(run(), /The installed app differs from the build that was verified/);
  assert.ok(!calls.some((call) => call.startsWith("open")));
});

test("stops on a screenshot of the wrong size and keeps what the simulator showed", async () => {
  const { calls, run, failureFile } = rig({ size: [1206, 2622] });
  await assert.rejects(run(), (error) => {
    assert.match(error.message, /Screenshot is 1206x2622, expected 1320x2868 for iphone-6\.9/);
    assert.ok(error.message.endsWith("What the simulator showed: " + failureFile));
    return true;
  });
  assert.ok(existsSync(failureFile));
  assert.equal(calls.at(-1), "close");
});

test("stops when two screens look the same", async () => {
  await assert.rejects(rig({ identical: true }).run(), /Screen "detail" \(sv\) looks identical to "home"\. A step probably did nothing\./);
});

test("looks once more for the question a link raises when it did not come in time", () => {
  const late = fake({ prompts: [false, true] });
  walk({ screens, locale: "sv", ...late });
  assert.deepEqual(late.calls.slice(late.calls.indexOf("open example://x")), [
    "open example://x", "accept", "settle", "accept", "settle", "wait #ready", "settle", "wait Detail", "settle", "shot 2",
  ]);
  // The screen cannot settle while the question is up; that is not the failure.
  const covered = fake({ prompts: [false, true] });
  let settled = 0;
  const settle = covered.driver.settle;
  covered.driver.settle = () => {
    settle();
    if (++settled === 4) throw Error("wait stable failed");
  };
  assert.equal(walk({ screens, locale: "sv", ...covered }).length, 2);
});
