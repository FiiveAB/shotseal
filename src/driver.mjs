import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

// Drives the simulator through agent-device (https://github.com/callstack/agent-device).
// shotproof only asks it for the accessibility tree and for taps and scrolls,
// and does its own matching: the driver's text search matches substrings,
// including the app's own name, which is too loose for a check.

const visible = (node, viewport) => {
  const { x, y, width, height } = node.rect ?? {};
  return (
    [x, y, width, height].every(Number.isFinite) &&
    width > 0 &&
    height > 0 &&
    x < viewport.width &&
    y < viewport.height &&
    x + width > 0 &&
    y + height > 0
  );
};

// A control can expose "Title, Subtitle" as one label. Whole segments match,
// so "Next" does not hit "Next lesson". A full stop only ends a segment at the
// end of a sentence and a comma does not split a number, so "5" does not hit
// "3.5" or "1,5".
const segments = (s) => ("\n" + s.replace(/\s*(?:\n|(?<!\p{N}),|,(?!\p{N})|\.(?=\s|$))\s*/gu, "\n") + "\n").replace(/\n+/g, "\n");

// Whether `text` occurs in `value` as whole words: "lesson" is not in
// "lessons", and "5" is not in "3.5" or "15". Scripts written without spaces
// between words have no such edge, so there any occurrence counts.
const wordy = /[\p{L}\p{M}\p{N}]/u;
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const digit = /\p{N}/u;
// `edge` is the first or last character of the text, `near` the characters
// of the value next to it, nearest first.
const joined = (edge, [near = "", next = ""]) =>
  (wordy.test(near) && wordy.test(edge) && !unspaced.test(near) && !unspaced.test(edge)) ||
  (digit.test(edge) && /[.,٫٬]/.test(near) && digit.test(next)) ||
  (digit.test(edge) && /[-−]/.test(near) && !wordy.test(next));
// "1 500" and "12 000 000": a space can group thousands, and a text may not
// begin or end inside such a number.
const grouped = /(?<!\p{N})\p{N}{1,3}(?: \p{N}{3})+(?!\p{N})/gu;
function contains(value, text) {
  const chars = [...text];
  const numbers = [...value.matchAll(grouped)].map((found) => [found.index, found.index + found[0].length]);
  const splits = (at) => numbers.some(([from, to]) => from < at && at < to);
  for (let at = value.indexOf(text); at !== -1; at = value.indexOf(text, at + 1)) {
    const before = [...value.slice(0, at)].reverse();
    const after = [...value.slice(at + text.length)];
    if (!joined(chars[0], before) && !joined(chars.at(-1), after) && !splits(at) && !splits(at + text.length)) return true;
  }
  return false;
}

// Formatted prices and times come with no-break spaces and direction marks
// that look the same as what a person types in the configuration.
const tidy = (s) =>
  s
    .normalize("NFC")
    .replace(/[\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .trim();

// Nodes on screen that a target names: the whole label, or a whole segment of
// it. `loose` also accepts the text as part of a longer label or value, which
// suits "is this sentence on screen".
export function find(state, target, { loose = false } = {}) {
  const nodes = state.nodes.filter((n) => n.kind !== "application" && visible(n, state.viewport));
  if (target.id) return nodes.filter((n) => n.identifier === target.id);
  const text = tidy(target.text);
  // Nothing but punctuation or invisible characters would match every label.
  if (segments(text) === "\n") return [];
  const whole = nodes.filter((n) => typeof n.label === "string" && segments(tidy(n.label)).includes(segments(text)));
  if (whole.length || !loose) return whole;
  return nodes.filter((n) => [n.label, n.value].some((v) => typeof v === "string" && contains(tidy(v), text)));
}

const inside = (a, b) =>
  a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1;

// Where to tap, or the reason no single control can be chosen.
export function tapPoint(state, target) {
  const found = find(state, target);
  const name = JSON.stringify(target.id ?? target.text);
  if (!found.length) return { reason: `nothing on screen is named ${name}` };
  // A button and the text inside it share a label. Tap the innermost one.
  const [smallest] = found.toSorted((a, b) => a.rect.width * a.rect.height - b.rect.width * b.rect.height);
  if (!found.every((node) => inside(smallest.rect, node.rect)))
    return { reason: `${found.length} controls are named ${name}. Give the one you mean a testID and use { "id": ... }.` };
  // The middle of the part that is on screen: a control can reach past the edge.
  const { x, y, width, height } = smallest.rect;
  const middle = (from, size, limit) => Math.round((Math.max(from, 0) + Math.min(from + size, limit)) / 2);
  return { point: [String(middle(x, width, state.viewport.width)), String(middle(y, height, state.viewport.height))] };
}

const defaultBin = () => process.env.SHOTPROOF_DRIVER ?? "agent-device";
const missing = 'The simulator driver "agent-device" is not installed. Install it with: npm install -g agent-device';

// Version 0.22 is the first that reports what is in front of the app.
export function driverVersion(bin = defaultBin(), exec = execFileSync) {
  let version;
  try {
    version = String(exec(bin, ["--version"], { stdio: ["ignore", "pipe", "ignore"], timeout: 30_000 })).trim();
  } catch (error) {
    throw Error(error.code === "ENOENT" ? missing : `${bin} --version failed: ${error.message}`);
  }
  const [, major, minor] = (/(\d+)\.(\d+)/.exec(version) ?? []).map(Number);
  if (!(major > 0 || minor >= 22))
    throw Error(`agent-device ${version} is too old. shotproof needs 0.22 or later: npm install -g agent-device`);
  return version;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function connect({
  udid,
  bundleId,
  bin = defaultBin(),
  exec = execFileSync,
  pause = sleep,
}) {
  const session = "shotproof-" + randomUUID();
  const run = (...args) => {
    try {
      return String(
        exec(bin, [...args, "--session", session], {
          // The first command on a new simulator also starts the driver's test runner.
          timeout: 300_000,
          stdio: ["ignore", "pipe", "pipe"],
          maxBuffer: 32 * 1024 * 1024,
        }),
      );
    } catch (error) {
      if (error.code === "ENOENT") throw Error(missing);
      const detail = String(error.stderr ?? "").trim().split("\n").at(-1);
      throw Error(`${args.slice(0, 3).join(" ")} failed${detail ? ": " + detail : ""}`);
    }
  };
  const inspect = () => {
    const data = JSON.parse(run("snapshot", "--json"))?.data ?? {};
    const nodes = data.nodes ?? [];
    // Without these fields a wrong or cut-off screen could pass unnoticed.
    if (!data.viewport || data.presentedSurface === undefined || typeof data.truncated !== "boolean")
      throw Error("agent-device did not report the screen size, what is in front and whether the screen was read in full. shotproof needs version 0.22 or later, and was tested with 0.22.");
    return {
      nodes,
      viewport: data.viewport,
      // What the driver says about the foreground. The bundle identifier it
      // reports is the one it was asked for, so that proves nothing.
      surface: data.presentedSurface,
      activated: Boolean(data.targetActivation),
      truncated: data.truncated === true,
      warnings: (data.warnings ?? []).filter((w) => typeof w === "string"),
      root: nodes[0]?.type,
      pid: nodes[0]?.pid,
      text: nodes
        .filter((n) => n.kind !== "application")
        .flatMap((n) => [n.label, n.value])
        .filter((v) => typeof v === "string")
        .join("\n"),
    };
  };
  // Looks until `attempt` returns a value or the time is up, and always looks at least once.
  const until = (timeout, attempt) => {
    const end = Date.now() + timeout;
    for (;;) {
      const state = inspect();
      const result = attempt(state);
      if (result.done) return result.done;
      if (Date.now() >= end) {
        const shown = [...new Set(state.text.split("\n").filter(Boolean))].slice(0, 8).join(" | ");
        throw Error(`${result.reason} The screen shows: ${shown || "nothing with a label"}`);
      }
      pause(300);
    }
  };
  return {
    open(launchArgs = []) {
      run(
        "open", bundleId, "--platform", "ios", "--udid", udid, "--relaunch",
        ...launchArgs.flatMap((arg) => ["--launch-args", arg]),
      );
    },
    waitFor(target, timeout = 30_000) {
      until(timeout, (state) =>
        find(state, target, { loose: true }).length
          ? { done: true }
          : { reason: `${JSON.stringify(target.id ?? target.text)} is not on screen.` },
      );
    },
    tap(target, timeout = 30_000) {
      const point = until(timeout, (state) => {
        const { point, reason } = tapPoint(state, target);
        return point ? { done: point } : { reason: reason[0].toUpperCase() + reason.slice(1) + "." };
      });
      run("press", ...point);
    },
    shows: (state, target) => find(state, target, { loose: true }).length > 0,
    scroll(direction) {
      run("scroll", direction, "0.35");
    },
    settle() {
      run("wait", "stable", "600", "6000");
    },
    // Opening a link on a new simulator first asks "Open in <app>?", a moment
    // after the link was sent.
    // Only that question is answered. Any other dialog is left alone, so
    // the check before the picture finds it and stops the run.
    acceptPrompt(timeout = 5_000) {
      const end = Date.now() + timeout;
      for (;;) {
        const { data } = JSON.parse(run("alert", "get", "--json"));
        if (data?.launchConfirmationPrompt === true) {
          run("alert", "accept");
          return true;
        }
        if (data?.items?.length || Date.now() >= end) return false;
        pause(300);
      }
    },
    inspect,
    close() {
      run("close");
    },
  };
}
