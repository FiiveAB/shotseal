import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { displays } from "./apple.mjs";
import { easImagePath, exportedPath } from "./config.mjs";
import { verify } from "./approve.mjs";
import { fileDigest } from "./png.mjs";

const LEDGER = ".shotproof-export.json";
const number = (shot) => String(shot.index).padStart(2, "0");

const listed = (dir) => {
  const ledger = join(dir, LEDGER);
  if (!existsSync(ledger)) return [];
  let files;
  try {
    files = JSON.parse(readFileSync(ledger, "utf8"))?.files;
  } catch {}
  if (!Array.isArray(files))
    throw Error(`Nothing was exported: ${ledger}, the list of what the last export wrote, cannot be read. Delete it and the images next to it, then export again.`);
  return files.filter(
    (path) => typeof path === "string" && path.endsWith(".png") && !path.split("/").includes("..") && !path.startsWith("/"),
  );
};

const saveLedger = (dir, files) => writeFileSync(join(dir, LEDGER), JSON.stringify({ files }, null, 2) + "\n");

// Removes only the files an earlier export wrote, never anything else in the
// directory. The list of what this export writes is saved before the first
// copy, so an interrupted export is cleaned up by the next one. The caller
// shortens the list to `writes` once everything else is in place.
function replace(dir, writes) {
  const before = listed(dir);
  const taken = writes.map(([path]) => path).filter((path) => !before.includes(path) && existsSync(join(dir, path)));
  if (taken.length)
    throw Error(`Nothing was exported: ${join(dir, taken[0])} already exists and was not written by shotproof. Move it away first.`);
  mkdirSync(dir, { recursive: true });
  saveLedger(dir, [...new Set([...before, ...writes.map(([path]) => path)])]);
  for (const path of before) rmSync(join(dir, path), { force: true });
  for (const [path, source, digest] of writes) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(source, join(dir, path));
    // The copy, not the source, is what gets uploaded.
    if (fileDigest(join(dir, path)) !== digest)
      throw Error(`${source} changed while it was being exported. Run "shotproof verify" and export again.`);
  }
  return before;
}

// Images in the export directory that this export did not write. An upload
// tool would send them along, unreviewed.
function strays(dir, writes) {
  const mine = new Set(writes.map(([path]) => path));
  return readdirSync(dir, { recursive: true })
    .map((name) => String(name).split(sep).join("/"))
    .filter((path) => /\.(png|jpe?g)$/i.test(path) && !mine.has(path))
    .sort();
}

// The layout fastlane deliver reads: one folder per locale, files in
// alphabetical order, the display found from the pixel size.
function fastlane(config, manifest, proof, target) {
  const dir = resolve(config.appDir, target ?? join("fastlane", "screenshots"));
  const writes = manifest.screenshots.map((shot) => [
    `${shot.locale}/${shot.device}-${number(shot)}-${shot.screen}.png`,
    join(proof, shot.file),
    shot.sha256,
  ]);
  replace(dir, writes);
  saveLedger(dir, writes.map(([path]) => path));
  return { dir, files: writes.length, strays: strays(dir, writes) };
}

// Writes the images into the app and lists them under
// apple.info.<locale>.screenshots, which "eas metadata:push" uploads.
function eas(config, manifest, proof, target) {
  const storeFile = config.metadataFile;
  if (!storeFile)
    throw Error('EAS reads screenshots from the store file, and there is none: store.config.json is missing, or "metadata" is false in the configuration.');
  const shotLocales = [...new Set(manifest.screenshots.map((s) => s.locale))];
  const store = JSON.parse(readFileSync(storeFile, "utf8"));
  const missing = shotLocales.filter((locale) => !store.apple?.info?.[locale]);
  if (missing.length)
    throw Error(
      `EAS reads screenshots from store.config.json, which has no text for ${missing.join(", ")}. Add the store text first, then run and approve again.`,
    );
  // Checked before anything is copied or removed.
  const malformed = (what) => Error(`Nothing was exported: ${what} in ${storeFile} is not what EAS expects.`);
  for (const [locale, info] of Object.entries(store.apple.info)) {
    const sets = info?.screenshots ?? {};
    if (!info || typeof info !== "object" || typeof sets !== "object") throw malformed(`apple.info.${locale}`);
    for (const [type, paths] of Object.entries(sets))
      if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string"))
        throw malformed(`apple.info.${locale}.screenshots.${type}, which must be a list of paths,`);
  }
  const dir = resolve(config.appDir, target ?? join("store", "screenshots"));
  // EAS skips a file whose name and size match what is already uploaded, so
  // the name carries the content hash.
  const name = (shot) => easImagePath({ ...shot, index: number(shot) });
  // EAS resolves these paths from the project directory.
  const listing = (path) => "./" + relative(config.appDir, join(dir, path)).split(sep).join("/");
  const writes = manifest.screenshots.map((shot) => [name(shot), join(proof, shot.file), shot.sha256]);
  const gone = new Set(replace(dir, writes).map(listing));
  const ours = new Set(manifest.screenshots.map((shot) => displays[shot.device].displayType));
  const stale = [];
  for (const [locale, info] of Object.entries(store.apple.info)) {
    const sets = { ...info.screenshots };
    // Other display types stay as they are, minus what an earlier export
    // listed: the files just removed, and any other path with an export's
    // file name. The approval does not cover such a path, so it must not
    // stay listed next to images that are approved.
    for (const [type, paths] of Object.entries(sets)) {
      const replaced = ours.has(type) && shotLocales.includes(locale);
      const kept = replaced ? [] : paths.filter((path) => !gone.has(path) && !exportedPath.test(path));
      if (!replaced) stale.push(...paths.filter((path) => !kept.includes(path)));
      if (kept.length) sets[type] = kept;
      else delete sets[type];
    }
    for (const shot of manifest.screenshots.filter((s) => s.locale === locale))
      (sets[displays[shot.device].displayType] ??= []).push(listing(name(shot)));
    if (Object.keys(sets).length) info.screenshots = sets;
    else delete info.screenshots;
  }
  // In one step, so an interruption cannot leave half a store file.
  // The copy holds everything the store file does, so it keeps that file's
  // permissions and does not stay behind.
  const real = realpathSync(storeFile);
  const copy = real + ".shotproof-tmp";
  try {
    writeFileSync(copy, JSON.stringify(store, null, 2) + "\n", { mode: statSync(real).mode & 0o777 });
    renameSync(copy, real);
  } finally {
    rmSync(copy, { force: true });
  }
  saveLedger(dir, writes.map(([path]) => path));
  // Listed in the same file, so uploaded too, but not images of this proof.
  const mine = new Set(writes.map(([path]) => listing(path)));
  const others = Object.values(store.apple.info)
    .flatMap((info) => Object.values(info.screenshots ?? {}).flat())
    .filter((path) => !mine.has(path));
  return { dir, files: writes.length, storeFile, stale: [...new Set(stale)].sort(), strays: [...new Set(others)].sort() };
}

const targets = { fastlane, eas };

export function exportProof(config, { to, dir } = {}) {
  if (!Object.hasOwn(targets, to))
    throw Error("--to must be one of " + Object.keys(targets).join(", "));
  const { ok, problems, manifest } = verify(config);
  if (!ok) throw Error("Nothing was exported:\n  - " + problems.join("\n  - "));
  return targets[to](config, manifest, join(config.outDir, "proof"), dir);
}
