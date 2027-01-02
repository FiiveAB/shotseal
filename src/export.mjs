import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { displays } from "./apple.mjs";
import { easImagePath, exportedPath } from "./config.mjs";
import { verify } from "./approve.mjs";
import { fileDigest } from "./png.mjs";

const LEDGER = ".shotseal-export.json";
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
    throw Error(`Nothing was exported: ${join(dir, taken[0])} already exists and was not written by shotseal. Move it away first.`);
  mkdirSync(dir, { recursive: true });
  saveLedger(dir, [...new Set([...before, ...writes.map(([path]) => path)])]);
  for (const path of before) rmSync(join(dir, path), { force: true });
  for (const [path, source, digest] of writes) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    copyFileSync(source, join(dir, path));
    // The copy, not the source, is what gets uploaded.
    if (fileDigest(join(dir, path)) !== digest)
      throw Error(`${source} changed while it was being exported. Run "shotseal verify" and export again.`);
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

function requireTarget(to) {
  if (to !== "fastlane" && to !== "eas") throw Error("--to must be one of fastlane, eas");
}

// Both commands derive the upload paths from the approved proof. The ledger
// is only a list for cleaning up an earlier export.
function layout(config, manifest, { to, dir: target }) {
  const dir = resolve(config.appDir, target ?? join(to === "fastlane" ? "fastlane" : "store", "screenshots"));
  const writes = manifest.screenshots.map((shot) => {
    // fastlane orders by file name. EAS skips a file of unchanged name and
    // size, so its name includes the content hash.
    const path = to === "fastlane"
      ? `${shot.locale}/${shot.device}-${number(shot)}-${shot.screen}.png`
      : easImagePath({ ...shot, index: number(shot) });
    return [path, join(config.outDir, "proof", shot.file), shot.sha256];
  });
  return { dir, writes };
}

function fastlane({ dir, writes }) {
  replace(dir, writes);
  saveLedger(dir, writes.map(([path]) => path));
  return { dir, files: writes.length, strays: strays(dir, writes) };
}

// EAS resolves the lists from the project directory, even for nested metadata.
function easLists(config, manifest, { dir, writes }, failure) {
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
  const malformed = (what) => Error(`${failure} ${what} in ${storeFile} is not what EAS expects. Correct the store file and try again.`);
  for (const [locale, info] of Object.entries(store.apple.info)) {
    const sets = info?.screenshots ?? {};
    if (!info || typeof info !== "object" || typeof sets !== "object") throw malformed(`apple.info.${locale}`);
    for (const [type, paths] of Object.entries(sets))
      if (!Array.isArray(paths) || paths.some((path) => typeof path !== "string"))
        throw malformed(`apple.info.${locale}.screenshots.${type}, which must be a list of paths,`);
  }
  const listing = (path) => "./" + relative(config.appDir, join(dir, path)).split(sep).join("/");
  const expected = new Map();
  for (const [index, shot] of manifest.screenshots.entries()) {
    if (!expected.has(shot.locale)) expected.set(shot.locale, {});
    const sets = expected.get(shot.locale);
    (sets[displays[shot.device].displayType] ??= []).push(listing(writes[index][0]));
  }
  return { store, listing, expected };
}

// Writes the images into the app and lists them under
// apple.info.<locale>.screenshots, which "eas metadata:push" uploads.
function eas(config, manifest, { dir, writes }) {
  const storeFile = config.metadataFile;
  const { store, listing, expected } = easLists(config, manifest, { dir, writes }, "Nothing was exported:");
  const gone = new Set(replace(dir, writes).map(listing));
  const stale = [];
  for (const [locale, info] of Object.entries(store.apple.info)) {
    const sets = { ...info.screenshots };
    // Other display types stay as they are, minus what an earlier export
    // listed: the files just removed, and any other path with an export's
    // file name. The approval does not cover such a path, so it must not
    // stay listed next to images that are approved.
    for (const [type, paths] of Object.entries(sets)) {
      const replaced = Object.hasOwn(expected.get(locale) ?? {}, type);
      const kept = replaced ? [] : paths.filter((path) => !gone.has(path) && !exportedPath.test(path));
      if (!replaced) stale.push(...paths.filter((path) => !kept.includes(path)));
      if (kept.length) sets[type] = kept;
      else delete sets[type];
    }
    Object.assign(sets, expected.get(locale));
    if (Object.keys(sets).length) info.screenshots = sets;
    else delete info.screenshots;
  }
  // In one step, so an interruption cannot leave half a store file.
  // The copy holds everything the store file does, so it keeps that file's
  // permissions and does not stay behind.
  const real = realpathSync(storeFile);
  const copy = real + ".shotseal-tmp";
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

export function exportProof(config, options = {}) {
  requireTarget(options.to);
  const { ok, problems, manifest } = verify(config);
  if (!ok) throw Error("Nothing was exported:\n  - " + problems.join("\n  - "));
  const plan = layout(config, manifest, options);
  return options.to === "fastlane" ? fastlane(plan) : eas(config, manifest, plan);
}

// Check what the upload tool will read, without repairing files or lists.
export function checkExport(config, manifest, options) {
  requireTarget(options.to);
  const { dir, writes } = layout(config, manifest, options);
  const problems = [];
  for (const [path, , digest] of writes) {
    try {
      if (fileDigest(join(dir, path)) !== digest) problems.push(`${path} changed after export`);
    } catch {
      problems.push(`${path} is missing or unreadable in ${dir}`);
    }
  }
  if (options.to === "fastlane") {
    if (existsSync(dir))
      for (const path of strays(dir, writes)) problems.push(`Move the unapproved image ${path} out of ${dir} before uploading.`);
  } else {
    const { store, expected } = easLists(config, manifest, { dir, writes }, "Verification failed.");
    for (const [locale, info] of Object.entries(store.apple.info)) {
      const actual = info.screenshots ?? {};
      const approved = expected.get(locale) ?? {};
      for (const type of new Set([...Object.keys(actual), ...Object.keys(approved)])) {
        if (!isDeepStrictEqual(actual[type], approved[type]))
          problems.push(`Check apple.info.${locale}.screenshots.${type} in ${config.metadataFile}. The list or order differs from the approved images.`);
      }
    }
  }
  if (problems.length) problems.push(`Review the upload target and run "shotseal export --to ${options.to}" again with the same directory.`);
  return problems;
}
