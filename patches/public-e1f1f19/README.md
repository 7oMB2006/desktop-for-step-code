# Public Step Code resident candidate

This is an evaluation-only port of the existing v018 Desktop stack to
StepFun public commit `e1f1f19b2c7196061e989a02bac79f3bef026e60`. It is not
the vendor's 0.2.0 package and is not consumed by shipping staging, v018 CI,
or the shipping patch applier. The v018 pin and its rollback path are unchanged.

`Public Step Code candidate` runs separately on native Windows x64 and macOS
ARM64. Both replay the reviewed commit in a fresh directory, install the frozen
lockfile, build offline, typecheck, and run the plugin and session wrapper
regressions. Windows builds an unsigned evaluation package and exercises its
bundled runtime, alongside a separately built v018 rollback control. macOS
verifies real shell descendant cancellation and sibling survival only:
that neither verifies a macOS resident host nor proves descendant cleanup
after a host crash. This workflow does not alter either shipping gate or
qualify the candidate for cutover.

## Replay and build

Use a new checkout under an approved build-output directory, not the daily
Step Code checkout. The steps below run from that directory in PowerShell;
`$desktop` is the full path to this DFSC worktree. The input checks and
build commands also work with equivalent paths in a POSIX shell.

```powershell
git clone -c core.autocrlf=false --no-checkout https://github.com/stepfun-ai/Step-Code.git step-public-candidate
git -C step-public-candidate -c core.autocrlf=false checkout --detach e1f1f19b2c7196061e989a02bac79f3bef026e60
node "$desktop/patches/public-e1f1f19/replay.mjs" step-public-candidate --check
node "$desktop/patches/public-e1f1f19/replay.mjs" step-public-candidate --apply
Set-Location step-public-candidate
$env:HUSKY = "0"
corepack pnpm install --frozen-lockfile
corepack pnpm build:offline
corepack pnpm exec tsgo --noEmit
corepack pnpm run check:node-mode-selector
```

Stop if any command fails. The replay tool validates exact HEAD, upstream
tree, clean status, patch and lockfile SHA-256, and the resulting staged
tree. It does not commit or clean the checkout. See `manifest.json` for
the exact objects. The original upstream executable bits are preserved;
do not rebuild this patch using a tar extraction as the Git base.

On Windows x64 the verified toolchain is Node 24.16.0 and pnpm 9.15.9.
The checkout's `packages/coding-agent/dist/bundle/step.js` is the actual
host entry. Run the existing resident verifier with the same Node,
an absolute path to a verified DFSC Windows Job helper, and a new absolute
evidence directory under approved build output:

```powershell
node "$desktop/Desktop/scripts/verify-resident-step-executor.mjs" "$PWD/packages/coding-agent/dist/bundle/step.js" $jobHelper $evidence
```

Repeat with a new evidence directory and the trailing `--reviewed-mcp`
flag for scoped connection reuse. That mode supplies a reviewed synthetic
service to the actual resident host over its trusted launch boundary; it
does not change production enrollment or use personal credentials.

Use `--resident-subagents` with another new evidence directory to exercise
the in-process child endpoint, private history, correlated approval, individual
stop, parent queue cancellation and explicit recovery. The synthetic Desktop
client advertises a child approval surface on one parent only. This flag is
for the verifier; it is not a product setting.

The verifier owns its isolated projects, model endpoint, MCP children and
process cleanup. Do not point it at a daily profile or use real credentials.

## Image recovery rehearsal

From `Desktop/`, after a clean candidate replay/build and `corepack pnpm build`,
set `$checkout` to the candidate checkout, `$controlRuntime` to an isolated
Windows v018 package's `resources/runtime`, and use new absolute paths under
the approved build and evidence directories:

```powershell
node scripts/package-public-image-evaluation.mjs $checkout $controlRuntime $evaluationOutput
$env:DFSC_VERIFY_V018_BUNDLE = Join-Path $controlRuntime 'step/dist/bundle/step.js'
& "$controlRuntime/node/node.exe" scripts/verify-resident-step-executor.mjs $candidateBundledStep $jobHelper $evidence --session-images
$env:DESKTOP_VERIFY_EXE = Join-Path $evaluationOutput 'package/win-unpacked/DFSC Public Image Evaluation.exe'
$env:DESKTOP_VERIFY_CWD = Split-Path $env:DESKTOP_VERIFY_EXE
$env:DFSC_RESIDENT_EXECUTOR = '1'
node scripts/verify-session-attachments.mjs $v018Executable $newReceiptFile
```

`$candidateBundledStep` can point to the evaluation package's
`resources/runtime/step/dist/bundle/step.js`. The package is Windows x64,
test-profile only, unsigned, unpacked, and without an update feed. It is
not a production stager, installer or macOS verification.

For an isolated session backup, use the candidate bundle directory, the
authorized profile session root, absolute original path inside that root,
project directory and session ID. Pass a **new** output JSONL path:

```powershell
node "$desktop/patches/public-e1f1f19/export-inline-images.mjs" $bundleDir $sessionRoot $sourceJsonl $project $sessionId $outputJsonl
```

Quiesce the writer before backup. Keep the original profile and blobs;
open the verified inline copy in a separate v018 profile, not the raw
candidate transcript. This export handles one transcript (64 MiB input
and output limits), not settings or a whole-profile downgrade. See
[upstream qualification](../../docs/UPSTREAM_V020.md) for evidence and gates.

## Conflict resolution ledger

The v018 stack was used as the port control, not as upstream history. All
19 content-conflicted paths were resolved. The patch retains
DFSC-specific behavior unless a corresponding upstream path supplies it.

| Conflicted paths | Resolution |
| --- | --- |
| `apps/cli/src/main.ts`, `packages/coding-agent/src/index.ts` | Keep explicit Desktop resident boot and RPC exports distinct from the upstream SDK host; retain upstream CLI bootstrap and config/schema commands. |
| `core/agent-session.ts`, `core/exec.ts`, `core/model-config.ts` | Keep run receipts, guarded tool execution, owned spawns and Desktop `ultra`; retain upstream teardown, queue, model fetch and repeated-call guard. Generate schemas from their sources rather than overriding generated JSON. |
| `core/tools/find.ts`, `core/tools/grep.ts`, `utils/process-tree.ts`, `utils/shell.ts` | Preserve owned process launch and retirement, native Darwin cleanup and tool arguments; make child environment explicit without forwarding Electron's mode to ordinary commands. |
| `features/step-runtime-context.ts`, `features/step-schedule.ts`, `features/step.ts` | Preserve scoped environment, Stop and no-replay boundaries, deferred skill/Goal semantics and Desktop routing; keep upstream cache-stable dates, runtime metadata and child environment. |
| `features/step-subagent.ts`, `features/subagent/execute.ts`, `features/subagent/projection.ts`, `features/subagent/rpc-adapter.ts` | Retain approval/parent authority, role metadata and late-event fencing. The candidate now mounts the built-in child through an in-process RPC endpoint with a private transcript and separate Job for subprocesses. Preserve upstream startup budget, progress, queue and EOF. Legacy production behavior is unchanged. |
| `step/mcp.ts`, `step/slash-commands.ts`, `test/step-extension.test.ts` | Keep per-lane plugin reload and owned transport, add upstream catalog-change notifications and child environment; preserve command aliases and coverage for both sets of behavior. |

Paths without a package prefix in the table are under
`packages/coding-agent/src/`, except the test under `packages/coding-agent/`.
