import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { displays } from "./apple.mjs";
import { localized } from "./text.mjs";
import { cacheRoot } from "./build.mjs";
import { assertStoreImage, blank, sha256 } from "./png.mjs";

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), "render.swift");

// The renderer is a small Swift program, compiled once per version of itself.
export function renderer({ log = console.log } = {}) {
  const dir = join(cacheRoot(), "bin");
  const bin = join(dir, "render-" + sha256(readFileSync(SOURCE)).slice(0, 16));
  if (existsSync(bin)) return bin;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  log("Compiling the image renderer (once)");
  const temp = bin + "." + randomUUID();
  try {
    execFileSync("xcrun", ["swiftc", "-O", SOURCE, "-o", temp], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 300_000,
    });
  } catch (error) {
    rmSync(temp, { force: true });
    if (error.code === "ENOENT") throw Error("xcrun was not found. Install Xcode.");
    throw Error("Could not compile the renderer:\n" + String(error.stderr ?? error.message).trim());
  }
  renameSync(temp, bin);
  return bin;
}

export function jobFor(config, shot, output) {
  const display = displays[shot.device];
  const { theme } = config;
  return {
    source: shot.file,
    output,
    width: display.size[0],
    height: display.size[1],
    family: display.family,
    layout: theme.layout,
    background: theme.background,
    text: theme.text,
    accent: theme.accent,
    font: theme.font,
    frame: theme.frame ?? undefined,
    brand: theme.brand && theme.layout !== "none" ? config.app.name : undefined,
    caption: theme.layout === "none" ? undefined : localized(config.screens[shot.index - 1].caption, shot.locale),
  };
}

// Composes every captured screen into a store image. `place` maps a shot to
// its output file. Returns the shots with the output file and its hash.
export function render(config, shots, place, options = {}) {
  const jobs = shots.map((shot) => jobFor(config, shot, place(shot)));
  for (const job of jobs) mkdirSync(dirname(job.output), { recursive: true });
  try {
    execFileSync(renderer(options), [], {
      input: JSON.stringify(jobs),
      stdio: ["pipe", "ignore", "pipe"],
      timeout: Math.max(300_000, jobs.length * 5_000),
    });
  } catch (error) {
    if (error.code === "ETIMEDOUT") throw Error(`Rendering ${jobs.length} image(s) took too long and was stopped.`);
    // The renderer names the output file; the reader needs the screen.
    const message = String(error.stderr ?? error.message).trim();
    // Its own line may come after warnings the system frameworks print.
    const lines = message.split("\n");
    const at = jobs.findIndex((job) => lines.some((line) => line.startsWith(job.output + ":")));
    const shot = shots[at];
    throw Error(
      shot
        ? `Screen "${shot.screen}" (${shot.locale}, ${shot.device}):${lines.find((line) => line.startsWith(jobs[at].output + ":")).slice(jobs[at].output.length + 1)}`
        : "Rendering failed: " + message,
    );
  }
  return shots.map((shot, i) => {
    const bytes = readFileSync(jobs[i].output);
    assertStoreImage(bytes, displays[shot.device].size);
    return { ...shot, caption: jobs[i].caption ?? null, output: jobs[i].output, outputSha256: sha256(bytes) };
  });
}

// Renders every caption once on a plain image. A caption that does not fit
// is then found in a second, not after a build and a capture.
export function preflight(config, options = {}) {
  if (config.theme.layout === "none") return;
  const dir = mkdtempSync(join(tmpdir(), "shotproof-fit-"));
  try {
    const shots = config.devices.flatMap((device) => {
      const file = join(dir, device + ".png");
      writeFileSync(file, blank(...displays[device].size));
      return config.locales.flatMap((locale) =>
        config.screens.map((screen, i) => ({ device, locale, screen: screen.id, index: i + 1, file })),
      );
    });
    render(config, shots, (shot) => join(dir, "out", `${shot.device}-${shot.locale}-${shot.index}.png`), options);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
