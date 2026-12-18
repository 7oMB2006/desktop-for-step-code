import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [source, mode, ...extra] = process.argv.slice(2);
if (!source || !["--check", "--apply"].includes(mode) || extra.length)
  throw new Error("Usage: node replay-cli-task-jobs.mjs <resource-overlay checkout> --check|--apply");
const base = JSON.parse(readFileSync(new URL("manifest.json", import.meta.url), "utf8"));
const overlay = JSON.parse(readFileSync(new URL("desktop-cli-task-jobs.json", import.meta.url), "utf8"));
const patch = fileURLToPath(new URL(overlay.patchFile, import.meta.url));
const cwd = realpathSync(source);
const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
if (realpathSync(git("rev-parse", "--show-toplevel")) !== cwd ||
    git("rev-parse", "HEAD") !== base.upstreamCommit || git("write-tree") !== overlay.baseTree ||
    git("diff", "--name-only") || git("ls-files", "--others", "--exclude-standard"))
  throw new Error("Expected the unmodified resource-overlay tree in an isolated checkout.");
if (createHash("sha256").update(readFileSync(patch)).digest("hex") !== overlay.patchSha256)
  throw new Error("CLI task Job overlay hash mismatch.");
git("apply", "--index", "--check", patch);
if (mode === "--apply") {
  git("apply", "--index", patch);
  const tree = git("write-tree");
  if (tree !== overlay.patchedTree) throw new Error(`Unexpected resource overlay tree ${tree}.`);
  console.log(`Applied ${overlay.feature}; staged tree ${tree}.`);
} else console.log(`Resource overlay applies to ${overlay.baseTree}.`);
