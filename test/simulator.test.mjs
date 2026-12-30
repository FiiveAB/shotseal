import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { connect, driverVersion, find, tapPoint } from "../src/driver.mjs";
import { launchArgs, newestRuntime, pickDeviceType, withSimulator } from "../src/simulator.mjs";
import { tmp } from "./helpers.mjs";

const runtime = { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-2", version: "18.2", isAvailable: true };
const type = (name, minRuntimeVersionString, size, productFamily = "iPhone") => ({
  name, identifier: "type." + name, minRuntimeVersionString, maxRuntimeVersionString: "65535.255.255", productFamily, size,
});
const types = [
  type("Old Max", "17.0.0", [1290, 2796]),
  type("Max A", "18.0.0", [1320, 2868]),
  type("Max B", "18.1.0", [1320, 2868]),
  type("Future Max", "19.0.0", [1320, 2868]),
  type("Fold", "18.0.0", null),
  type("Big Pad", "17.4.0", [2064, 2752], "iPad"),
];

test("picks the newest model with the display's pixel size that the runtime supports", () => {
  const screenOf = (t) => t.size;
  assert.equal(pickDeviceType(types, "iphone-6.9", runtime, screenOf).name, "Max B");
  assert.equal(pickDeviceType(types, "ipad-13", runtime, screenOf).name, "Big Pad");
  assert.throws(() => pickDeviceType(types, "iphone-6.3", runtime, screenOf), /No installed simulator model has a 1206x2622/);
});

test("uses the newest available iOS runtime", () => {
  const runtimes = [
    { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-1", version: "18.1", isAvailable: true },
    { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-10", version: "18.10", isAvailable: true },
    { identifier: "com.apple.CoreSimulator.SimRuntime.iOS-19-0", version: "19.0", isAvailable: false },
    { identifier: "com.apple.CoreSimulator.SimRuntime.tvOS-20-0", version: "20.0", isAvailable: true },
  ];
  assert.equal(newestRuntime(runtimes).version, "18.10");
  assert.throws(() => newestRuntime([]), /No iOS simulator runtime/);
});

test("starts the app in the store locale's language and region", () => {
  assert.deepEqual(launchArgs("sv"), ["-AppleLanguages", "(sv)", "-AppleLocale", "sv_SE"]);
  assert.deepEqual(launchArgs("no"), ["-AppleLanguages", "(nb)", "-AppleLocale", "nb_NO"]);
});

const viewport = { width: 400, height: 800 };
const node = (label, x, y, width, height, extra = {}) => ({ label, rect: { x, y, width, height }, ...extra });
const screen = (...nodes) => ({ nodes, viewport });

test("taps the one control a text names, by whole label or whole segment", () => {
  const state = screen(
    node("My App - Next steps", 0, 0, 400, 800, { kind: "application" }),
    node("Next lesson", 0, 0, 100, 40),
    node("Next", 10, 100, 100, 40),
    node("Profile, Edit your details", 0, 200, 300, 60),
    node("Start", 20, 300, 200, 60),
    node("Start", 60, 310, 80, 20),
    node("Twice", 0, 400, 10, 10),
    node("Twice", 0, 450, 10, 10),
    node("Below the fold", 0, 900, 100, 40),
    node(undefined, 0, 500, 50, 50, { identifier: "save" }),
  );
  assert.deepEqual(tapPoint(state, { text: "Next" }).point, ["60", "120"]);
  assert.deepEqual(tapPoint(state, { text: "Edit your details" }).point, ["150", "230"]);
  assert.deepEqual(tapPoint(state, { text: "Start" }).point, ["100", "320"]);
  assert.deepEqual(tapPoint(state, { id: "save" }).point, ["25", "525"]);
  assert.match(tapPoint(state, { text: "Twice" }).reason, /2 controls are named "Twice"/);
  assert.match(tapPoint(state, { text: "Below the fold" }).reason, /nothing on screen is named/);
  assert.match(tapPoint(state, { text: "Next steps" }).reason, /nothing on screen/);
  assert.match(tapPoint(screen(node("Price 3.5", 0, 0, 100, 40)), { text: "5" }).reason, /nothing on screen/);
  assert.deepEqual(tapPoint(screen(node("Done. Next", 0, 0, 100, 40)), { text: "Next" }).point, ["50", "20"]);
});

test("an expected text may be part of a label or a value, but never the app's own name", () => {
  const state = screen(
    node("My App - Learn the clock", 0, 0, 400, 800, { kind: "application" }),
    node("Drag the short hand to three", 0, 100, 300, 40),
    node("Name", 0, 200, 300, 40, { value: "Bear" }),
  );
  assert.equal(find(state, { text: "Drag the short hand" }, { loose: true }).length, 1);
  assert.equal(find(state, { text: "Bear" }, { loose: true }).length, 1);
  assert.equal(find(state, { text: "Drag the short hand" }).length, 0);
  assert.equal(find(state, { text: "Learn the clock" }, { loose: true }).length, 0);
  // Whole words only: a button that says "Next lesson" does not prove the "lesson" screen is up.
  assert.equal(find(state, { text: "short han" }, { loose: true }).length, 0);
  assert.equal(find(state, { text: "rag the short hand" }, { loose: true }).length, 0);
  assert.equal(find(screen(node("時計を学ぼう！", 0, 0, 100, 40)), { text: "時計を学ぼう" }, { loose: true }).length, 1);
});

test("reports what the driver says is in front, and refuses a driver that does not say", () => {
  const app = node("My App", 0, 0, 400, 800, { kind: "application", type: "Application", pid: 41 });
  const normal = driverWith([screen(app, node("Home", 0, 0, 100, 40))]).driver.inspect();
  assert.deepEqual(
    [normal.surface, normal.root, normal.pid, normal.activated, normal.truncated, normal.text],
    ["absent", "Application", 41, false, false, "Home"],
  );
  const covered = driverWith([{ ...screen(node("Open in My App?", 0, 0, 300, 100, { type: "Alert" })), presentedSurface: "presented", targetActivation: { reason: "stale_target" }, truncated: true }]).driver.inspect();
  assert.deepEqual([covered.surface, covered.root, covered.activated, covered.truncated], ["presented", "Alert", true, true]);
  const old = connect({ udid: "U", bundleId: "b", exec: () => JSON.stringify({ data: { nodes: [], appBundleId: "b" } }) });
  assert.throws(() => old.inspect(), /did not report the screen size, what is in front and whether the screen was read in full/);
  // A renamed field must not read as "nothing was cut off".
  const renamed = connect({ udid: "U", bundleId: "b", exec: () => JSON.stringify({ data: { nodes: [], viewport, presentedSurface: "absent", isTruncated: false } }) });
  assert.throws(() => renamed.inspect(), /did not report/);
  assert.throws(() => connect({ udid: "U", bundleId: "b", exec: () => "{}" }).inspect(), /did not report/);
});

function driverWith(states) {
  const calls = [];
  const exec = (bin, args) => {
    calls.push(args.slice(0, args.indexOf("--session")).join(" "));
    if (args[0] !== "snapshot") return "";
    const state = states.length > 1 ? states.shift() : states[0];
    return JSON.stringify({ data: { appBundleId: "com.example.app", presentedSurface: "absent", truncated: false, ...state } });
  };
  return { calls, driver: connect({ udid: "U", bundleId: "com.example.app", bin: "driver", exec, pause() {} }) };
}

test("waits for a control to appear, then presses its centre", () => {
  const { calls, driver } = driverWith([screen(), screen(node("Go", 100, 100, 50, 50))]);
  driver.tap({ text: "Go" }, 5_000);
  assert.deepEqual(calls, ["snapshot --json", "snapshot --json", "press 125 125"]);
});

test("says what is on screen when the expected text is not", () => {
  const { driver } = driverWith([screen(node("My App - Home", 0, 0, 400, 800, { kind: "application" }), node("Welcome", 0, 0, 100, 40), node("Skip", 0, 50, 100, 40))]);
  assert.throws(() => driver.waitFor({ text: "Home" }, 0), /"Home" is not on screen\. The screen shows: Welcome \| Skip/);
  assert.throws(() => driver.tap({ text: "Home" }, 0), /Nothing on screen is named "Home"\. The screen shows: Welcome \| Skip/);
  driver.waitFor({ text: "Welcome" }, 0);
});

function promptDriver(answers, accept = () => "accepted") {
  const calls = [];
  const exec = (bin, args) => {
    calls.push(args.slice(0, args.indexOf("--session")).join(" "));
    if (args[1] === "accept") return accept();
    return JSON.stringify({ data: answers.length > 1 ? answers.shift() : answers[0] });
  };
  return { calls, driver: connect({ udid: "U", bundleId: "b", bin: "driver", exec, pause() {} }) };
}

test("waits for the question a link raises, answers it, and reports an answer that fails", () => {
  const none = { alert: null, status: "none" };
  const asked = { message: "Open in Example?", items: ["Cancel", "Open"], launchConfirmationPrompt: true };
  const late = promptDriver([none, none, asked]);
  assert.equal(late.driver.acceptPrompt(), true);
  assert.deepEqual(late.calls, ["alert get --json", "alert get --json", "alert get --json", "alert accept"]);
  const quiet = promptDriver([none]);
  assert.equal(quiet.driver.acceptPrompt(0), false);
  assert.deepEqual(quiet.calls, ["alert get --json"]);
  const refused = promptDriver([asked], () => { throw Object.assign(Error("x"), { stderr: "ALERT_BUTTON_NOT_FOUND" }); });
  assert.throws(() => refused.driver.acceptPrompt(), /alert accept failed: ALERT_BUTTON_NOT_FOUND/);
  // A permission question, or the app's own "Delete?", is never answered.
  const permission = promptDriver([{ message: "“Example” Would Like to Send You Notifications", items: ["Don’t Allow", "Allow"] }]);
  assert.equal(permission.driver.acceptPrompt(), false);
  assert.deepEqual(permission.calls, ["alert get --json"]);
});

test("finds a text inside a longer one as whole words, also where words are not spaced", () => {
  const shown = (label, text) => find(screen(node(label, 0, 0, 100, 40)), { text }, { loose: true }).length;
  assert.deepEqual(
    [shown("Next lesson today", "lesson"), shown("Next lessons", "lesson"), shown("Score 3.5", "5"), shown("1,5 km", "5"), shown("Score 15", "5"), shown("Score 5.", "5")],
    [1, 0, 0, 0, 0, 1],
  );
  // A decimal comma does not split a label into "1" and "5".
  const strict = (label, text) => find(screen(node(label, 0, 0, 100, 40)), { text }).length;
  assert.deepEqual(
    [strict("Pris 1,5", "5"), shown("Poäng: 2,5", "5"), shown("Totalt 12,50 kr", "50 kr"), shown("1,000", "000"), strict("Title, 5 stars", "5 stars"), strict("Title, Subtitle", "Subtitle")],
    [0, 0, 0, 0, 1, 1],
  );
  assert.deepEqual([shown("खेलें", "खेल"), shown("Cafe\u0301 open", "Cafe"), shown("Score -5", "5"), shown("Level-5", "5")], [0, 0, 0, 1]);
  assert.deepEqual([shown("今日は時計を学ぼう", "時計"), shown("开始学习时钟", "时钟"), shown("สวัสดีครับ", "สวัสดี")], [1, 1, 1]);
});

test("passes launch arguments to the driver and explains a missing driver", () => {
  const { calls, driver } = driverWith([screen()]);
  driver.open(["-AppleLanguages", "(sv)"]);
  assert.equal(calls[0], "open com.example.app --platform ios --udid U --relaunch --launch-args -AppleLanguages --launch-args (sv)");
  const missing = connect({ udid: "U", bundleId: "b", exec: () => { throw Object.assign(Error("x"), { code: "ENOENT" }); } });
  assert.throws(() => missing.settle(), /npm install -g agent-device/);
});

test("sets the language before the first boot and always removes the simulator, also when the work fails", async () => {
  const calls = [];
  const id = "0B6F3C5E-1111-4222-8333-444455556666";
  const dataPath = tmp();
  const sim = (...args) => {
    calls.push(args.slice(0, 2).join(" "));
    if (args[0] === "list")
      return JSON.stringify({ runtimes: [runtime], devicetypes: types, devices: { any: [{ udid: id, dataPath }] } });
    if (args[0] === "create") return id;
    if (args[0] === "boot")
      assert.match(readFileSync(join(dataPath, "Library/Preferences/.GlobalPreferences.plist"), "utf8"), /<string>nb<\/string>.*<string>nb_NO<\/string>/);
    if (args[0] === "shutdown") throw Error("already shut down");
    return "";
  };
  await assert.rejects(
    withSimulator("iphone-6.9", "no", (device) => {
      assert.equal(device.model, "Max B");
      throw Error("capture failed");
    }, { sim, log() {}, screen: (t) => t.size, watch: (udid) => (calls.push("watch " + udid), () => calls.push("unwatch")) }),
    /capture failed/,
  );
  assert.match(calls[2], /^create shotproof-[0-9a-f-]{36}$/);
  assert.deepEqual(calls.slice(3), ["watch " + id, "list devices", "boot " + id, "bootstatus " + id, "shutdown " + id, "delete " + id, "unwatch"]);
});

test("matches text the way it reads, whatever spaces and marks the app formats it with", () => {
  const state = screen(node("Pris 49\u00a0kr", 0, 0, 100, 40), node("\u200eCafe\u0301 \u2068Roma\u2069", 0, 100, 100, 40));
  assert.deepEqual(tapPoint(state, { text: "Pris 49 kr" }).point, ["50", "20"]);
  assert.deepEqual(tapPoint(state, { text: "Caf\u00e9 Roma" }).point, ["50", "120"]);
  assert.equal(find(state, { text: "49\u202fkr" }, { loose: true }).length, 1);
});

test("does not guess between a control and another whose label starts with the same words", () => {
  const state = screen(node("Explore", 0, 0, 100, 40), node("Explore, tab, 2 of 3", 0, 700, 100, 40));
  assert.match(tapPoint(state, { text: "Explore" }).reason, /2 controls are named "Explore"\. Give the one you mean a testID/);
});

test("presses the part of a control that is on screen", () => {
  const state = screen(node("Wide", 350, 760, 100, 100), node("Early", -40, -20, 100, 100));
  assert.deepEqual(tapPoint(state, { text: "Wide" }).point, ["375", "780"]);
  assert.deepEqual(tapPoint(state, { text: "Early" }).point, ["30", "40"]);
});

test("accepts driver version 0.22 and later, and says how to get it", () => {
  const says = (version) => () => version + "\n";
  assert.equal(driverVersion("agent-device", says("0.22.4")), "0.22.4");
  assert.equal(driverVersion("agent-device", says("1.0.0")), "1.0.0");
  assert.throws(() => driverVersion("agent-device", says("0.21.9")), /agent-device 0\.21\.9 is too old\. shotproof needs 0\.22 or later: npm install -g agent-device/);
  assert.throws(() => driverVersion("agent-device", () => { throw Object.assign(Error("x"), { code: "ENOENT" }); }), /is not installed\. Install it with: npm install -g agent-device/);
  assert.throws(() => driverVersion("agent-device", () => { throw Error("spawn EACCES"); }), /agent-device --version failed: spawn EACCES/);
  assert.throws(() => driverVersion("agent-device", says("nonsense")), /too old/);
  assert.equal(driverVersion("agent-device", says("agent-device v1.2.0")), "agent-device v1.2.0");
});

test("a number grouped with spaces is one number, and a full stop in the text still matches", () => {
  const state = screen(node("1 500 poäng", 0, 0, 100, 40), node("Du har 12\u00a0000 kr", 0, 100, 100, 40), node("3٫5", 0, 200, 100, 40), node("Done. Next", 0, 300, 100, 40), node("Über\u00adsicht", 0, 400, 100, 40));
  for (const text of ["500 poäng", "1", "000 kr", "5"]) assert.equal(find(state, { text }, { loose: true }).length, 0, text);
  for (const text of ["1 500 poäng", "12 000 kr", "poäng", "Übersicht"]) assert.equal(find(state, { text }, { loose: true }).length, 1, text);
  assert.deepEqual(tapPoint(state, { text: "Done." }).point, ["50", "320"]);
  assert.deepEqual(tapPoint(state, { text: "Übersicht" }).point, ["50", "420"]);
  // Numbers that only stand next to each other are not one number.
  for (const [label, text] of [
    ["Kapitel 2 av 4", "2 av 4"], ["Dag 3 12:30", "12:30"], ["Dag 3 12:30", "Dag 3"], ["Nivå 2 10 poäng", "10 poäng"],
    ["Kapitel 2 3 stjärnor", "3 stjärnor"], ["Version 2 2026", "2026"], ["Kapitel 1 2 av 4", "2 av 4"], ["12 000 000 kr", "12 000 000"],
  ])
    assert.equal(find(screen(node(label, 0, 0, 100, 40)), { text }, { loose: true }).length, 1, `${text} in ${label}`);
  assert.equal(find(screen(node("12 000 000 kr", 0, 0, 100, 40)), { text: "000 000 kr" }, { loose: true }).length, 0);
  // A text of only punctuation or invisible characters names nothing.
  for (const text of [".", ",", "\u200b", "\u00ad", " "])
    for (const loose of [false, true]) assert.equal(find(state, { text }, { loose }).length, 0, JSON.stringify(text));
});
