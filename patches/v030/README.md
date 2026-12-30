# Windows v030 integration policy

The [release pin](manifest.json) is the Windows x64 development default.
macOS and the rollback control stay on `v018`. The release pin extends the
12-layer public replay with five release overlays. It retains the selected
personal role policy and adds official CN Step Plan DeepSeek effort discovery,
run-scoped local Goal preview proofs, and separate subagent lookup and launch.
The [dedicated candidate](../v030-candidate/manifest.json) stays unchanged.
Neither identifies an official CLI binary. The public source manifest and
source inventory hashes bind the base replay; the release pin additionally
binds the policy, project-memory, session-image, prompt-undo and resident-child-cwd patches, each resulting source blob and
intermediate tree, and the final tree. The memory overlay passes a private
per-prompt probe only to the bundled session extension. A private transport
wrapper projects references at the final HTTP send, below provider retries
and the Step queue. Public payload observers and resend caches continue to
receive the original request. The extension checks with Desktop on each send.

The session-image overlay bounds each projection independently. It keeps the v1
scoped image format, verifies bytes on demand and never rewrites an old session
to clear a quota. Portable inline export remains bounded separately.

The prompt-undo overlay exposes preview and conversation-only commit to the
Desktop main session. File recovery remains with the Desktop snapshot store.

## Rehearse without switching

The resident-child-cwd overlay allows built-in subagents to use existing real
subdirectories of the parent's project. Redirected directories are rejected.
Hook paths remain relative to the parent, and Workflow and plugin role scopes
are unchanged.

Start at the repository root on Windows x64 with Node 24.16.0. In a fresh,
isolated Step Code checkout, detach at the release pin's `commit` and run
`node scripts/apply-step-code-desktop-patch.mjs $source patches/v030/manifest.json`
from the Desktop repository. In `$source`, install the frozen upstream
dependencies and build with `corepack pnpm build:offline`.
Use a new shell and absolute paths. `$source` is that checkout. `$runtime`
is a new directory named `runtime` under an existing external parent;
`$output` is a separate new directory in the approved build area.
`$upstreamOutput` is another new absolute directory outside the checkout.
Stop on any failure. Run the upstream suite from the root:

```powershell
node scripts/ci-runtime-upstream.mjs --rehearse-v030 $source $upstreamOutput
```

Check `upstream.json` for `baseline: v030`, the reviewed tree, both
`max-thinking` files, `ultraMapping: true`, and the individual skips. The
release inventory also runs isolated DeepSeek catalog and wire checks, the
Goal proof checks, and subagent role dispatch and tool-description checks.
This does not exercise a shipping package. Continue from `Desktop/`:

```powershell
corepack pnpm typecheck
node scripts/build.mjs
node scripts/stage-runtime.mjs --rehearse-v030 $source $runtime
$env:DESKTOP_VERIFY_RUNTIME = $runtime
node scripts/package-verification.mjs $output --dir --rehearse-v030
Remove-Item Env:DESKTOP_VERIFY_RUNTIME
$env:DESKTOP_VERIFY_EXE = Join-Path $output 'package/win-unpacked/Desktop for Step Code.exe'
$env:DESKTOP_ACCEPTANCE_MODE = 'background'
$env:DESKTOP_VERIFY_OUTPUT = Join-Path $output 'hidden'
node scripts/verify-background-desktop.mjs --rehearse-v030
node scripts/release-runtime.mjs --check-rehearsal $output
```

Require a successful exit and compare `process-isolation.json` with
`package-integrity.json` (EXE, ASAR, runtime tree and rehearsal proof).
The process check uses two fresh background profiles. It verifies separate
RPC hosts, cancellation, stale confirmation, restart, deletion and quit.
The deletion fixture moves only its synthetic session within its profile;
it does not test the Windows Recycle Bin. Production shortcut and toast
registration fingerprints are compared after approvals, restart or
deletion, and quit. These snapshots do not monitor transient writes.
Both Windows NSIS paths require the same checks
on their own unpacked payload before recording `installer-runtime.json`.

## Compare staged protocols

From the repository root, use the absolute `runtime` directories of a
verified `--rollback-v018` control and the `--rehearse-v030` stage above.
Both output paths must be new and outside the runtimes.

```powershell
node patches/v030/verify-protocol.mjs --rollback-v018 $previous $controlReport
node patches/v030/verify-protocol.mjs --rehearse-v030 $runtime $releaseReport
```

Check both `protocol.json` files for identical test names and inspect
`protocol.tap` on failure. The nine files run serially per side. Only the
macOS-specific StepPage case may skip on Windows. Each side rechecks its
runtime tree and protocol inputs. These are staged CLI tests, not Electron
acceptance or a replacement for the full CI protocol suite.

## Check a Windows default build

Only in an independent checkout already selecting `v030`, stage a fresh
`Desktop/runtime` without rehearsal flags. From the repository root run:

```powershell
node patches/v030/verify-protocol.mjs --default-v030 (Resolve-Path Desktop/runtime).Path $releaseReport
node scripts/ci-runtime-tasks.mjs --ci
```

Use a fresh report path. Clear all runtime overrides. From `Desktop/`,
run `node scripts/build.mjs --ci-source` then `node scripts/verify-background-desktop.mjs`
without `DESKTOP_VERIFY_EXE`. Rebuild with `node scripts/build.mjs` before
`node scripts/package-verification.mjs $output` (new external directory).
Repeat the background check with `DESKTOP_VERIFY_EXE` set to the unpacked
executable, not the installer. Both checks must report `v0.3.0`.
Compare the runtime tree digest across the protocol, task and installer
reports. This does not test installation or promote the development tree.

## Windows background tasks

Run from the repository root with a new absolute `$taskReport` outside
the staged runtime:

```powershell
node scripts/ci-runtime-tasks.mjs --rehearse-v030 $runtime $taskReport
```

Check `tasks.json` for the runtime tree, fixture hashes and all five
results. `standalone` runs three tests without a trusted Job, including
two independent natural exits. `cli` checks resources, stop isolation,
port reuse and a single completion notice. `fallback` removes Job
capability only in a temporary copy. `host` and `keeper` separately
exercise loss of the owned CLI and its Job keeper. The latter two require
process reclamation, not a notice from a dead host. These are Windows
RPC tests, not a GUI, Resident executor or macOS acceptance run.

## Identity boundaries

`--rehearse-v030` binds `releaseRehearsal: true` in the staged manifest
and `rehearsal: true` in the ASAR proof. The rehearsal has no update feed,
requires a separate background profile and displays `v0.3.0-rehearsal`.
It cannot produce an installer. The normal
package requires a matching compiled default and no rehearsal markers.
The packager generates the ASAR proof from the validated manifest and CLI;
it never takes a proof from the source package metadata.

The ordinary Windows x64 package defaults fresh profiles to Resident when
available and preserves existing selections. The Windows sessions gate uses
that exact package for native Resident Job and selected-tool checks. The
release rehearsal still exercises independent execution. Neither a candidate
receipt nor a rehearsal proves shipping startup, macOS behavior, or installation safety.
See the [remaining gates](../public-ed1d6c0/CUTOVER.zh-CN.md) and
[macOS handoff](MACOS-HANDOFF.zh-CN.md).
