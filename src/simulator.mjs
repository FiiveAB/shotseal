import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { displays, locales } from "./apple.mjs";

export function simctl(...args) {
  try {
    return execFileSync("xcrun", ["simctl", ...args], {
      encoding: "utf8",
      timeout: 180_000,
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  } catch (error) {
    const detail = String(error.stderr ?? "").trim().split("\n").at(-1);
    throw Error(`simctl ${args[0]} failed${detail ? ": " + detail : ""}`);
  }
}

const version = (v) => v.split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [version(a), version(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

export function newestRuntime(runtimes) {
  const ios = runtimes
    .filter((r) => r.isAvailable && /SimRuntime\.iOS-/.test(r.identifier))
    .sort((a, b) => newer(b.version, a.version));
  if (!ios.length) throw Error("No iOS simulator runtime is installed. Install one in Xcode settings.");
  return ios[0];
}

// Picks a simulator model by its screen size in pixels rather than by name,
// so a new Xcode with renamed devices needs no change here.
export function pickDeviceType(types, display, runtime, screenOf) {
  const [width, height] = displays[display].size;
  const fits = types.filter((t) => {
    if (t.productFamily !== (displays[display].family === "ipad" ? "iPad" : "iPhone")) return false;
    if (newer(t.minRuntimeVersionString ?? "0", runtime.version) > 0) return false;
    if (t.maxRuntimeVersionString && newer(runtime.version, t.maxRuntimeVersionString) > 0) return false;
    const screen = screenOf(t);
    return screen && screen[0] === width && screen[1] === height;
  });
  if (!fits.length)
    throw Error(
      `No installed simulator model has a ${width}x${height} screen for ${display}. Update Xcode or choose another display.`,
    );
  // The newest model is the one Apple shows in the App Store.
  return fits.sort(
    (a, b) =>
      newer(b.minRuntimeVersionString ?? "0", a.minRuntimeVersionString ?? "0") ||
      a.name.length - b.name.length ||
      a.name.localeCompare(b.name),
  )[0];
}

// Newer Xcode versions list the screens in capabilities.plist, older ones keep
// the main screen in profile.plist.
export function screenOf(type) {
  const dir = join(type.bundlePath ?? "", "Contents", "Resources");
  const plist = (file, ...args) =>
    execFileSync("plutil", [...args, "-o", "-", join(dir, file)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    const { displays: screens } = JSON.parse(plist("capabilities.plist", "-convert", "json")).capabilities;
    const main = screens.find((s) => s.displayType === "integrated");
    if (main) return [main.width, main.height];
  } catch {}
  try {
    return ["mainScreenWidth", "mainScreenHeight"].map((key) =>
      Number(plist("profile.plist", "-extract", key, "raw")),
    );
  } catch {
    return null;
  }
}

export function resolve(display, sim = simctl, screen = screenOf) {
  const runtime = newestRuntime(JSON.parse(sim("list", "runtimes", "-j")).runtimes);
  const types = JSON.parse(sim("list", "devicetypes", "-j")).devicetypes;
  const type = pickDeviceType(types, display, runtime, screen);
  return { runtime, type };
}

const uuid = /^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/i;

// Sets the system language and region before the first boot, so the status
// bar date and every system dialog use it, not only the app.
export function localize(dataPath, locale) {
  const [language, region] = locales[locale];
  const dir = join(dataPath, "Library", "Preferences");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, ".GlobalPreferences.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>AppleLanguages</key><array><string>${language}</string></array><key>AppleLocale</key><string>${region}</string></dict></plist>
`,
  );
}

// Ctrl-C or a crash ends this process before it can clean up. A small
// detached shell outlives it and removes the simulator then.
function guard(udid) {
  const child = spawn(
    "/bin/sh",
    ["-c", 'while kill -0 "$1" 2>/dev/null; do sleep 2; done; xcrun simctl shutdown "$2"; xcrun simctl delete "$2"', "sh", String(process.pid), udid],
    { detached: true, stdio: "ignore" },
  );
  child.unref();
  return () => child.kill();
}

// Creates a simulator in the given language that only this run uses, and
// always removes it.
export async function withSimulator(display, locale, use, { sim = simctl, log = console.log, screen, watch = guard } = {}) {
  const { runtime, type } = resolve(display, sim, screen);
  const udid = sim("create", "shotproof-" + randomUUID(), type.identifier, runtime.identifier);
  if (!uuid.test(udid)) throw Error("simctl create returned an unexpected identifier");
  log(`Simulator ${type.name}, iOS ${runtime.version}, ${locale}`);
  const unwatch = watch(udid);
  try {
    const device = Object.values(JSON.parse(sim("list", "devices", "-j")).devices)
      .flat()
      .find((d) => d.udid === udid);
    if (!device?.dataPath) throw Error("Could not find the new simulator's data directory");
    localize(device.dataPath, locale);
    sim("boot", udid);
    sim("bootstatus", udid, "-b");
    return await use({ udid, model: type.name, runtime: runtime.version, runtimeBuild: runtime.buildversion });
  } finally {
    try {
      sim("shutdown", udid);
    } catch {}
    try {
      sim("delete", udid);
    } catch {
      log("Could not delete simulator " + udid + ". Remove it with: xcrun simctl delete " + udid);
    }
    unwatch();
  }
}

// The clock and battery Apple uses in its own marketing images.
export function cleanStatusBar(udid, sim = simctl) {
  sim(
    "status_bar", udid, "override",
    "--time", "9:41",
    "--dataNetwork", "wifi",
    "--wifiMode", "active",
    "--wifiBars", "3",
    "--cellularMode", "active",
    "--cellularBars", "4",
    "--batteryState", "discharging",
    "--batteryLevel", "100",
  );
}

export function setAppearance(udid, appearance, sim = simctl) {
  sim("ui", udid, "appearance", appearance);
}

export function launchArgs(locale) {
  const [language, region] = locales[locale];
  return ["-AppleLanguages", `(${language})`, "-AppleLocale", region];
}

export function install(udid, app, sim = simctl) {
  sim("install", udid, app);
}

export function installedPath(udid, bundleId, sim = simctl) {
  return sim("get_app_container", udid, bundleId, "app");
}

export function screenshot(udid, file, sim = simctl) {
  sim("io", udid, "screenshot", "--type=png", file);
}

export function openUrl(udid, url, sim = simctl) {
  sim("openurl", udid, url);
}
