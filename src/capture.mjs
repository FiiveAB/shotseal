import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { displays } from "./apple.mjs";
import { localized } from "./text.mjs";
import { fingerprint } from "./build.mjs";
import { dimensions, sha256 } from "./png.mjs";
import * as simulator from "./simulator.mjs";
import { connect } from "./driver.mjs";

// Anything from React Native's development tooling means the image is not
// what a customer would see.
const developerUi =
  /Open debugger to view warnings|LogBox|Unhandled Error|Uncaught Error|Unable to resolve module|Developer Menu|Reload JS|Disconnected from Metro/i;

const target = (value, locale) =>
  value && typeof value === "object" && typeof value.id === "string"
    ? { id: value.id }
    : { text: localized(value, locale) };

// Decides whether what is on screen may be photographed. `pid` is the app's
// process when the walk began.
export function inspectScreen(state, pid) {
  if (state.root !== "Application") return "A system dialog covers the app.";
  if (state.surface === "presented") return "A dialog or a modal screen is presented over the app.";
  if (state.surface !== "absent")
    return `The driver could not tell whether something covers the app (it reported ${JSON.stringify(state.surface)}). ${(state.warnings ?? []).join(" ")}`.trim();
  if (state.activated) return "Another app was in front.";
  if (!Number.isInteger(state.pid)) return "The driver did not report the app's process, so a restart could not be ruled out.";
  if (state.pid !== pid) return "The app restarted during the run, so it is no longer in the state the steps built up.";
  if (state.truncated) return "The screen has more elements than the driver reports, so it cannot be checked.";
  if (developerUi.test(state.text)) return "React Native developer UI is visible. Use a Release build.";
  return null;
}

// Walks every screen in order for one locale on one device. The driver and
// the two callbacks are injected so the flow can be tested without a simulator.
export function walk({ screens, locale, driver, openUrl, shot }) {
  const frames = [];
  let pid;
  for (const [index, screen] of screens.entries()) {
    const fail = (message) => {
      throw Error(`Screen "${screen.id}" (${locale}): ${message}`);
    };
    const settle = () => {
      try {
        driver.settle();
      } catch (error) {
        fail(`the screen never stopped moving, so no steady picture can be taken. ${error.message}`);
      }
    };
    pid ??= driver.inspect().pid;
    for (const step of screen.steps ?? []) {
      let unanswered = false;
      try {
        if (step.tap !== undefined) driver.tap(target(step.tap, locale), 30_000);
        else if (step.wait !== undefined) driver.waitFor(target(step.wait, locale), 30_000);
        else if (step.scroll !== undefined) driver.scroll(step.scroll);
        else if (step.link !== undefined) {
          openUrl(step.link);
          unanswered = !driver.acceptPrompt();
        }
        // On a busy machine the system's question can come after the wait
        // for it has ended. Looks once more when the screen has had its time.
        if (unanswered) {
          try {
            driver.settle();
          } catch {}
          driver.acceptPrompt(0);
        }
      } catch (error) {
        fail(`step ${JSON.stringify(step)} did not work. ${error.message}`);
      }
      settle();
    }
    const expected = target(screen.expect, locale);
    try {
      driver.waitFor(expected, 30_000);
    } catch (error) {
      fail(`the expected screen never appeared. ${error.message}`);
    }
    settle();
    // The text has to survive the animation, not just flash past.
    const state = driver.inspect();
    if (!driver.shows(state, expected)) fail("the expected text was gone once the screen had settled.");
    const problem = inspectScreen(state, pid);
    if (problem) fail(`${problem} The screen shows: ${state.text.split("\n").filter(Boolean).slice(0, 6).join(" | ")}`);
    frames.push({ screen: screen.id, index: index + 1, ...shot(screen, index + 1) });
  }
  return frames;
}

// The simulator, the driver and the hashing are passed in so the checks here
// can be tested without a simulator.
export async function capture(
  config,
  build,
  runDir,
  { log = console.log, failureFile, simulators = simulator, connectTo = connect, print = fingerprint } = {},
) {
  const shots = [];
  const environment = {};
  for (const device of config.devices) {
    const size = displays[device].size;
    // A new simulator per language: nothing from one language's run, such as
    // saved progress or the keychain, can show up in the next.
    for (const locale of config.locales)
      await simulators.withSimulator(
        device,
        locale,
        (sim) => {
          environment[device] = { model: sim.model, runtime: sim.runtime, runtimeBuild: sim.runtimeBuild };
          simulators.cleanStatusBar(sim.udid);
          simulators.setAppearance(sim.udid, config.appearance);
          simulators.install(sim.udid, build.app);
          const now = print(simulators.installedPath(sim.udid, config.app.bundleId));
          if (now.js !== build.fingerprint.js || now.executable !== build.fingerprint.executable)
            throw Error("The installed app differs from the build that was verified");
          const dir = join(runDir, "raw", locale, device);
          mkdirSync(dir, { recursive: true, mode: 0o700 });
          const driver = connectTo({ udid: sim.udid, bundleId: config.app.bundleId });
          const seen = new Map();
          try {
            driver.open([...simulators.launchArgs(locale), ...config.launchArgs]);
            const frames = walk({
              screens: config.screens,
              locale,
              driver,
              openUrl: (url) => simulators.openUrl(sim.udid, url),
              shot(screen, index) {
                const file = join(dir, String(index).padStart(2, "0") + "-" + screen.id + ".png");
                simulators.screenshot(sim.udid, file);
                const bytes = readFileSync(file);
                const [w, h] = dimensions(bytes);
                if (w !== size[0] || h !== size[1])
                  throw Error(`Screenshot is ${w}x${h}, expected ${size[0]}x${size[1]} for ${device}`);
                const digest = sha256(bytes);
                if (seen.has(digest))
                  throw Error(
                    `Screen "${screen.id}" (${locale}) looks identical to "${seen.get(digest)}". A step probably did nothing.`,
                  );
                seen.set(digest, screen.id);
                return { file, sha256: digest };
              },
            });
            for (const frame of frames) shots.push({ locale, device, ...frame });
          } catch (error) {
            if (failureFile)
              try {
                simulators.screenshot(sim.udid, failureFile);
                error.message += "\nWhat the simulator showed: " + failureFile;
              } catch {}
            throw error;
          } finally {
            try {
              driver.close();
            } catch {}
          }
        },
        { log },
      );
  }
  return { shots, environment };
}
