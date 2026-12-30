import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_VERSION, displays, locales } from "./apple.mjs";
import { assertStoreImage, fileDigest, sha256 } from "./png.mjs";
import { usage } from "./text.mjs";

export const SCHEMA = 1;
export const VERSION = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

// Changes to anything in here need a new capture. Changes to captions or the
// theme only need a new render.
export function captureKey(config) {
  return sha256(
    JSON.stringify([
      config.locales,
      config.devices,
      config.appearance,
      config.launchArgs,
      config.screens.map((s) => [s.id, s.steps ?? [], s.expect]),
    ]),
  );
}

// Changes to anything in here need a new build.
export const buildKey = (config) =>
  sha256(JSON.stringify([config.build, config.app.bundleId, config.app.version, config.app.name]));

export const imagePath = (kind, shot) =>
  [kind, shot.locale, shot.device, String(shot.index).padStart(2, "0") + "-" + shot.screen + ".png"].join("/");

// The part of a manifest that describes the build and the capture. A new
// render of the same capture keeps it.
export function originOf(config, build, environment) {
  return {
    app: {
      name: config.app.name,
      bundleId: build.fingerprint.bundleId,
      version: build.fingerprint.version,
      build: build.fingerprint.build,
    },
    source: {
      commit: build.sha,
      verified: build.verified,
      dirty: build.dirty,
      lockfile: build.lockfile,
    },
    build: {
      key: buildKey(config),
      js: build.fingerprint.js,
      executable: build.fingerprint.executable,
      ...build.toolchain,
    },
    capture: { key: captureKey(config), appearance: config.appearance, simulators: environment },
  };
}

export function manifestFor({ config, origin, shots, findings }) {
  return {
    schema: SCHEMA,
    shotproof: VERSION,
    rules: DATA_VERSION,
    ...origin,
    config: config.hash,
    metadata: config.metadata,
    ...(config.storeOther && { store: config.storeOther }),
    findings,
    screenshots: shots.map((shot) => ({
      locale: shot.locale,
      device: shot.device,
      screen: shot.screen,
      index: shot.index,
      caption: shot.caption,
      file: imagePath("screenshots", shot),
      sha256: shot.outputSha256,
      raw: imagePath("raw", shot),
      rawSha256: shot.sha256,
    })),
  };
}

export const manifestDigest = (dir) => fileDigest(join(dir, "manifest.json"));

// Shown on the review page and asked for by "approve", so that an approval
// is for the proof the reviewer had open and not one made since.
export const approvalCode = (digest) => digest.slice(0, 8);

export function readManifest(dir) {
  const file = join(dir, "manifest.json");
  if (!existsSync(file)) throw Error(`No proof in ${dir}. Run "shotproof run" first.`);
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (manifest.schema !== SCHEMA)
    throw Error(`The proof was made by another version of shotproof (schema ${manifest.schema}). Run "shotproof run" again.`);
  return manifest;
}

const within = (value) =>
  typeof value === "string" && !value.startsWith("/") && !value.split("/").includes("..");

function files(dir, base = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name), base)
      : [relative(base, join(dir, entry.name)).split(sep).join("/")],
  );
}

// The path of a capture the manifest lists, after checking it is the file
// that was captured.
export function rawFile(dir, shot) {
  if (shot.raw !== imagePath("raw", shot) || !within(shot.raw) || fileDigest(join(dir, shot.raw)) !== shot.rawSha256)
    throw Error(`${shot.raw} changed after it was captured. Run "shotproof run".`);
  return join(dir, shot.raw);
}

// Returns every way the files on disk differ from what the manifest records.
export function checkFiles(dir, manifest) {
  const problems = [];
  const expected = new Set();
  for (const shot of manifest.screenshots) {
    const where = `${shot.locale} ${shot.device} ${shot.screen}`;
    // Paths are derived, never taken from the manifest, so an edited
    // manifest cannot point a copy or a deletion somewhere else.
    if (
      !Object.hasOwn(locales, shot.locale) ||
      !Object.hasOwn(displays, shot.device) ||
      !/^[a-z0-9][a-z0-9-]*$/.test(shot.screen) ||
      !Number.isInteger(shot.index) ||
      shot.file !== imagePath("screenshots", shot) ||
      shot.raw !== imagePath("raw", shot)
    ) {
      problems.push(`${where}: the manifest entry is not one shotproof writes`);
      continue;
    }
    for (const [path, digest, store] of [
      [shot.file, shot.sha256, true],
      [shot.raw, shot.rawSha256, false],
    ]) {
      expected.add(path);
      const file = join(dir, path);
      try {
        if (fileDigest(file) !== digest) problems.push(`${where}: ${path} changed after the proof was made`);
        else if (store) assertStoreImage(readFileSync(file), displays[shot.device].size);
      } catch (error) {
        problems.push(`${where}: ${path}: ${error.message}`);
      }
    }
  }
  for (const kind of ["screenshots", "raw"])
    for (const path of files(join(dir, kind)))
      if (!expected.has(kind + "/" + path) && !path.endsWith(".DS_Store"))
        problems.push(`${kind}/${path} is not listed in the manifest`);
  // The page is what the reviewer looks at, so it has to be the one this
  // manifest gives.
  let page = null;
  try {
    page = readFileSync(join(dir, "index.html"), "utf8");
  } catch {}
  if (page !== reviewPage(manifest, manifestDigest(dir))) problems.push("index.html is not the review page of this proof");
  return problems;
}

const escape = (value) =>
  String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function reviewPage(manifest, digest) {
  const { app, source, build, findings } = manifest;
  const commit = source.commit ? source.commit.slice(0, 12) : "unknown";
  const notes = [];
  if (!source.verified)
    notes.push("The app was built outside shotproof, so nothing ties it to the commit shown.");
  if (source.dirty)
    notes.push("The working tree had uncommitted changes. They are not in the build.");
  const list = (items, kind) =>
    items.length
      ? `<ul class="${kind}">${items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>`
      : "";
  const shown = [...new Set([...manifest.screenshots.map((s) => s.locale), ...Object.keys(manifest.metadata)])];
  const sections = shown.map((locale) => {
    const info = manifest.metadata[locale];
    const counts = info ? usage(info) : {};
    const text = info
      ? `<dl>${Object.entries(info)
          .map(
            ([name, value]) =>
              `<dt>${escape(name)} <span>${counts[name].used}/${counts[name].max} ${counts[name].unit}</span></dt><dd>${escape(Array.isArray(value) ? value.join(", ") : value)}</dd>`,
          )
          .join("")}</dl>`
      : "<p>No store text for this locale.</p>";
    const rows = [...new Set(manifest.screenshots.map((s) => s.device))].map((device) => {
      const shots = manifest.screenshots.filter((s) => s.locale === locale && s.device === device);
      if (!shots.length) return "";
      const [width, height] = displays[device].size;
      return `<h3>${escape(displays[device].label)} <span>${width} × ${height}, ${escape(manifest.capture.simulators[device]?.model ?? "")}</span></h3><div class="row">${shots
        .map(
          (shot) =>
            `<figure><a href="${escape(shot.file)}"><img loading="lazy" src="${escape(shot.file)}" width="${width}" height="${height}" alt="${escape(shot.caption ?? shot.screen)}"></a><figcaption>${shot.index}. ${escape(shot.screen)}</figcaption></figure>`,
        )
        .join("")}</div>`;
    });
    return `<section><h2>${escape(locale)}</h2>${text}${rows.join("")}</section>`;
  });
  // Uploaded along with the text above, so the reviewer gets to see it too.
  if (manifest.store)
    sections.push(
      `<section><h2>Other store settings</h2><pre style="font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere">${escape(JSON.stringify(manifest.store, null, 2))}</pre></section>`,
    );
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(app.name)} ${escape(app.version)} · store proof</title>
<style>
:root { color-scheme: light dark; --line: color-mix(in srgb, currentColor 16%, transparent); --soft: color-mix(in srgb, currentColor 62%, transparent); }
body { font: 15px/1.5 -apple-system, system-ui, sans-serif; margin: 0 auto; max-width: 1180px; padding: 40px 24px 80px; }
h1 { font-size: 26px; margin: 0 0 4px; }
h2 { font-size: 20px; margin: 48px 0 12px; padding-top: 24px; border-top: 1px solid var(--line); }
h3 { font-size: 14px; margin: 24px 0 10px; }
h3 span, dt span, .meta, .code span { color: var(--soft); font-weight: 400; }
.code { border: 1px solid var(--line); border-radius: 8px; display: inline-block; padding: 8px 14px; }
.code b { font-family: ui-monospace, monospace; font-size: 17px; letter-spacing: 0.06em; margin: 0 6px; }
.meta { font-family: ui-monospace, monospace; font-size: 12px; overflow-wrap: anywhere; }
ul { padding-left: 20px; }
.errors li { color: #c4281c; } .warnings li, .notes li { color: #9a6200; }
dl { display: grid; grid-template-columns: minmax(140px, max-content) 1fr; gap: 6px 20px; margin: 0; }
dt { font-weight: 600; } dt span { display: block; font-size: 12px; }
dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.row { display: flex; gap: 14px; overflow-x: auto; padding-bottom: 8px; }
figure { flex: 0 0 auto; margin: 0; }
img { display: block; height: 520px; width: auto; border-radius: 10px; border: 1px solid var(--line); }
figcaption { color: var(--soft); font-size: 12px; margin-top: 6px; }
</style>
<h1>${escape(app.name)} ${escape(app.version)} (${escape(app.build)})</h1>
<p class="meta">${escape(app.bundleId)} · commit ${escape(commit)} · ${escape(build.xcode)} · ${escape(manifest.capture.appearance)} appearance<br>JavaScript ${escape(build.js.slice(0, 16))} · binary ${escape(build.executable.slice(0, 16))} · shotproof ${escape(manifest.shotproof)}, App Store rules as of ${escape(manifest.rules)}</p>
<p class="code">Approval code <b>${escape(approvalCode(digest))}</b> <span>shotproof approve asks for it</span></p>
${list(notes, "notes")}${list(findings.errors, "errors")}${list(findings.warnings, "warnings")}
${sections.join("\n")}
</html>
`;
}

export function writeProof(dir, manifest) {
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(join(dir, "index.html"), reviewPage(manifest, manifestDigest(dir)));
}

// Puts a finished proof in place in one step. The one before it is kept so a
// reviewer can compare.
export function publish(outDir, stage) {
  const proof = join(outDir, "proof");
  const previous = join(outDir, "proof.previous");
  if (existsSync(proof)) {
    rmSync(previous, { recursive: true, force: true });
    renameSync(proof, previous);
  }
  renameSync(stage, proof);
  return proof;
}

export function stageDir(outDir) {
  // What an interrupted run left behind. The caller holds the lock.
  for (const name of readdirSync(outDir))
    if (/^stage-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(name))
      rmSync(join(outDir, name), { recursive: true, force: true });
  const dir = join(outDir, "stage-" + randomUUID());
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

const MARKER = ".shotproof-output";

// Two runs writing one output directory would mix their images. The
// directory must also be shotproof's own: runs move and delete what is in it.
export async function withLock(outDir, use) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  if (!existsSync(join(outDir, MARKER))) {
    // Another run starting at the same moment may have put its marker and lock there.
    if (readdirSync(outDir).some((name) => ![MARKER, "lock", "lock.takeover"].includes(name)))
      throw Error(`${outDir} has files in it but not the ${MARKER} file shotproof leaves in its output, so it may be someone else's. Choose an empty output directory.`);
    writeFileSync(join(outDir, MARKER), "");
  }
  const lock = join(outDir, "lock");
  const takeover = lock + ".takeover";
  const busy = () => Error(`Another shotproof run is using ${outDir}. If none is, delete ${lock} and ${takeover}.`);
  for (let attempt = 0; ; attempt++) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt > 0) throw busy();
      // One run at a time may judge a lock dead and remove it. Otherwise a
      // second run could remove the lock the first has just taken.
      try {
        writeFileSync(takeover, String(process.pid), { flag: "wx" });
      } catch {
        throw busy();
      }
      try {
        const owner = Number(readFileSync(lock, "utf8"));
        if (!Number.isInteger(owner) || owner <= 0 || alive(owner)) throw busy();
        rmSync(lock, { force: true });
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      } finally {
        rmSync(takeover, { force: true });
      }
    }
  }
  try {
    return await use();
  } finally {
    try {
      if (readFileSync(lock, "utf8") === String(process.pid)) rmSync(lock);
    } catch {}
  }
}
