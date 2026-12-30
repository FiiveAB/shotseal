import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gitText, source } from "./build.mjs";
import { approvalCode, checkFiles, manifestDigest, readManifest } from "./proof.mjs";

const approvalFile = (outDir) => join(outDir, "approval.json");

function gitName(dir) {
  try {
    return gitText(dir, "config", "user.name");
  } catch {
    return "";
  }
}

// What makes a proof out of date for the app and configuration as they are now.
function outdated(config, manifest) {
  const problems = [];
  if (manifest.config !== config.hash)
    problems.push("the configuration or store text changed after the proof was made");
  if (manifest.app.version !== config.app.version)
    problems.push(`the proof is for version ${manifest.app.version}, app.json says ${config.app.version}`);
  if (manifest.findings.errors.length)
    problems.push(`the proof has ${manifest.findings.errors.length} unresolved error(s)`);
  return problems;
}

// An approval names one manifest by its hash. Any later change to an image,
// a caption or the store text gives another hash, and the approval lapses.
export function approve(config, { code, by, note, allowUnverified = false, now = new Date() } = {}) {
  const dir = join(config.outDir, "proof");
  const manifest = readManifest(dir);
  const problems = [...checkFiles(dir, manifest), ...outdated(config, manifest)];
  if (!manifest.source.verified && !allowUnverified)
    problems.push("the app was not built by shotproof from a commit. Pass --allow-unverified to approve anyway.");
  if (problems.length) throw Error("Cannot approve:\n  - " + problems.join("\n  - "));
  const digest = manifestDigest(dir);
  if (String(code ?? "").trim().toLowerCase() !== approvalCode(digest))
    throw Error(
      `That is not the approval code of the current proof. Open ${join(dir, "index.html")}, review it, and use the code shown at the top.`,
    );
  const approval = {
    schema: 1,
    manifest: digest,
    commit: manifest.source.commit,
    version: manifest.app.version,
    screenshots: manifest.screenshots.length,
    approvedBy: by ?? (gitName(config.appDir) || "unknown"),
    approvedAt: now.toISOString(),
    ...(note ? { note } : {}),
  };
  writeFileSync(approvalFile(config.outDir), JSON.stringify(approval, null, 2) + "\n");
  return approval;
}

// Answers one question: may these exact files go to the App Store?
export function verify(config, { commit = false } = {}) {
  const dir = join(config.outDir, "proof");
  const manifest = readManifest(dir);
  const problems = [...checkFiles(dir, manifest), ...outdated(config, manifest)];
  let approval = null;
  if (!existsSync(approvalFile(config.outDir))) problems.push('nobody has approved the proof. Run "shotproof approve".');
  else {
    approval = JSON.parse(readFileSync(approvalFile(config.outDir), "utf8"));
    if (approval.manifest !== manifestDigest(dir))
      problems.push("the approval is for another proof. Review the new one and approve again.");
  }
  if (commit) {
    const current = source(config.appDir).sha;
    if (manifest.source.commit !== current)
      problems.push(`the proof was built from ${String(manifest.source.commit).slice(0, 12)}, HEAD is ${current.slice(0, 12)}`);
    if (!manifest.source.verified) problems.push("the build is not tied to a commit");
  }
  return { ok: problems.length === 0, problems, manifest, approval };
}
