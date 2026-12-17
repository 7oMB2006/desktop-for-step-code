import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [source, mode, ...extra] = process.argv.slice(2);
if (!source || !["--check", "--apply"].includes(mode) || extra.length) {
  throw new Error("Usage: node replay.mjs <isolated Step Code checkout root> --check|--apply");
}
const manifest = JSON.parse(readFileSync(new URL("manifest.json", import.meta.url), "utf8"));
const patch = fileURLToPath(new URL(manifest.patchFile, import.meta.url));
const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
const cwd = realpathSync(source);
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();

if (realpathSync(git("rev-parse", "--show-toplevel")) !== cwd) {
  throw new Error("Pass the root of the isolated Step Code checkout.");
}
if (git("rev-parse", "HEAD") !== manifest.upstreamCommit ||
    git("rev-parse", "HEAD^{tree}") !== manifest.upstreamTree) {
  throw new Error(`Expected Step Code ${manifest.upstreamCommit} with tree ${manifest.upstreamTree}.`);
}
if (git("status", "--porcelain", "--untracked-files=all")) {
  throw new Error("Use a clean isolated checkout; replay does not replace local work.");
}
if (sha256(patch) !== manifest.patchSha256 || sha256(join(cwd, "pnpm-lock.yaml")) !== manifest.lockfileSha256) {
  throw new Error("Patch or lockfile bytes differ from the manifest; check LF checkout settings.");
}
git("apply", "--index", "--check", patch);
if (mode === "--apply") {
  git("apply", "--index", patch);
  const tree = git("write-tree");
  if (tree !== manifest.patchedTree) {
    throw new Error(`Patched tree ${tree} differs from ${manifest.patchedTree}; do not build it.`);
  }
  console.log(`Applied ${manifest.patchSha256}; staged tree ${tree}.`);
} else {
  console.log(`Patch ${manifest.patchSha256} applies to ${manifest.upstreamCommit}.`);
}
