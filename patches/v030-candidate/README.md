# v030-candidate: dedicated Windows runtime

This is the independently pinned **candidate for the production baseline**, not
a release, an installer or authorization for a daily profile. The Windows x64
default is the [separate v030 pin](../v030/README.md). The public source is `ed1d6c0a`, not a claim of equivalence to
the official CLI distribution. See the [pre-switch inventory](../public-ed1d6c0/CUTOVER.zh-CN.md).

## Windows rehearsal

The [manual workflow](../../.github/workflows/runtime-v030-candidate.yml)
uses two fresh detached checkouts. The v018 control stays at
`5309624e5deff3d8fee031f0853fe7e07bc68801`. The candidate replays
`ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239` to
`ed51cf5d0a025f3d7866813519598bd7644e9b5e`. It does not replace required
PR CI or the older cross-platform public-image experiment.

From the repository root, with Desktop built and both runtimes freshly
staged as below, run the same upstream, package and acceptance sequence locally.
`$source` is the built candidate checkout. `$upstreamOutput` and `$output`
must be distinct, fresh absolute directories outside the checkout.

```powershell
node --test scripts/ci-runtime-upstream.test.mjs scripts/ci-runtime-tasks.test.mjs
node scripts/ci-runtime-upstream.mjs $source $upstreamOutput
node scripts/ci-runtime-candidate.mjs $previous $runtime $output
node scripts/ci-runtime-probes.mjs $output
$env:DESKTOP_ACCEPTANCE_MODE = 'background'
node scripts/ci-runtime-tasks.mjs --runtime-candidate (Join-Path $output 'package/win-unpacked') $taskReport
```

Use a separate fresh absolute `$taskReport` and leave `DESKTOP_VERIFY_RUNTIME`
unset. The [Windows task cases](../v030/README.md#windows-background-tasks)
use the candidate's bundled Node and CLI, checking the ASAR binding and
package receipt. `tasks.json` belongs to this package, not the release pin.

The [upstream driver](../../scripts/ci-runtime-upstream.mjs) verifies the
patched tree before and after testing. It reads the eight Windows Vitest
groups from the [shared CI inventory](../../scripts/ci-windows-upstream.json), replacing only `desktop-ultra.test.ts`
with both packages' `max-thinking.test.ts` and an explicit null mapping
check. It checks the exact collected files and rejects unreviewed skips.
The reviewed conditions are Linux process cleanup, non-Windows MCP installer
guidance, live summarization without credentials and the optional `fd` binary.
`upstream.json` records individual skips, not passes for unexecuted cases.

The additional [Windows harness](windows-harness.mjs) exercises built
agent-core code in a disposable profile. It checks quoted preloads,
relative reads across Bash working directories, and directory junctions.
File symlinks are probed separately: `blocked: EPERM` means their behavior
remains unverified. These diagnostics do not replace the broader agent-core
suite or modify its original results.

The package driver validates the ordinary Windows v018
payload and fixes its complete tree hash before packaging. It rechecks that
hash before using the control and after the audit. Each of the four reports
must be unique. The driver writes `cutover.json` only after the audit and
About check. Its `about` field records the full commit and `v0.3.0-candidate`
from the packaged app. The hidden About page must also display that label
and the short commit. The same-commit evaluation is not this candidate. The probe
driver verifies the executable, ASAR and runtime before and after each
Hooks and Cron probe, then writes `probes.json`. The hosted job retains
the three summaries and `package-integrity.json`, not the executable,
test profiles or detailed local evidence. The hashes check consistency
within a trusted build; they are not publisher signatures.

## What is pinned

The candidate manifest binds the public source commit, final patched tree,
SHA-256 of the [12-layer chain](../public-ed1d6c0/manifest.json) including
the upstream lockfile digest, and SHA-256 of its [source inventory](../public-ed1d6c0/sources.json).
Both JSON inputs use LF. Updating the evaluation chain does not silently move
this pin. Review the changes, replay every layer and requalify before changing
the candidate manifest. Never apply this manifest itself as a patch.

The 27 declared capabilities exclude `desktop-resident-executor-v1`.
`windows-resident-job.exe` remains necessary: dedicated CLI background tasks
use it for Job ownership alongside `windows-task-resources.exe`. Neither
helper authorizes a shared host. The candidate ASAR binds the manifest and
CLI entry. The packaged main process checks that binding, Node, both helpers,
the dedicated route and background mode before selecting a separate profile.
The package has no update feed. The older `--runtime-evaluation` package and
the v018 Resident preview and daily proofs do not authorize this package.

## Rebuild and compare

Use a disposable Windows x64 shell with Node 24.16.0, npm, Corepack pnpm
9.15.9 and Git for Windows on PATH. Prepare the source and dependencies as
in the [replay instructions](../public-ed1d6c0/README.md#reproduce-on-windows-x64).
For the v018 control, start at the repository root. `$controlSource` is a
fresh absolute checkout path. `$previous` must be a new absolute directory
named `runtime` under an existing external parent outside the checkouts.
Do not use the Resident overlay, an installed app or `Desktop/runtime`.

```powershell
node scripts/ci-step-code.mjs all v018 $controlSource
corepack pnpm --dir $controlSource install --frozen-lockfile --ignore-scripts
corepack pnpm --dir $controlSource build:offline
Set-Location Desktop
node scripts/stage-runtime.mjs --rollback-v018 $controlSource $previous
```

Set `$controlHash` to the printed `Verified v018 rollback control SHA256`
for this exact build. The switch ignores staging environment overrides. It
builds a control only; it never restores data or downgrades an installation.

Start in `Desktop/`. `$source` is the absolute, patched public checkout;
`$runtime` and `$output` are fresh absolute sibling paths outside both
checkouts. `$previous` is the trusted v018 `runtime` directory. Stop on
any error. Use a new shell for default staging after this run.

```powershell
$env:DESKTOP_RUNTIME_BASELINE = 'v030-candidate'
$env:DESKTOP_VERIFY_RUNTIME = $runtime
$env:DFSC_VERIFY_V018_RUNTIME = $previous
$env:DFSC_VERIFY_V018_SHA256 = $controlHash
node scripts/stage-runtime.mjs $source $runtime
corepack pnpm typecheck
node scripts/build.mjs
node scripts/package-verification.mjs $output --dir --runtime-candidate
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output --runtime-candidate
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output --runtime-candidate --compare
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output --runtime-candidate --features
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output --runtime-candidate --regression
```

- `package-integrity.json` and `source-receipt.json` identify the actual build.
  The staging process verifies sources before and after the workspace build.
  The packager checks the staged payload, helpers, packaged files and absence
  of an update feed. Local source may include uncommitted changes.
- `acceptance-*/acceptance.json` covers hidden Electron launches, separate
  CLI process identities and restart/quit, standalone workers, and the
  [frozen-profile round trip](../public-ed1d6c0/README.md#runtime-recovery-passed).
  Rollback restores the pre-upgrade fixture to its original paths. The old
  executable must never write the upgraded data. Keep the upgraded copy
  separate and reopen it only under the new runtime.
- `comparison-*/comparison.json` binds the control and candidate runtime
  trees, the five test files and both TAP reports. Tests run directly against
  each `runtime/` with separate homes. Only the candidate side receives
  `DFSC_TEST_RUNTIME_CANDIDATE=1`. The named checks must match on both
  sides. Skips, cancellations, todos and changes to the tests fail.
- `features-*/features.json` exercises the packaged CLI against a loopback
  model. The default, TOML opt-in and JSON opt-in cases differ only in
  configuration. A positive-progress control varies the file contents.
  Local search must defer, discover and execute `cron_list`. The number of
  initial tool definitions is not a token measurement. `STEPCODE_CONFIG_PATH`
  selects the explicit JSON settings store; do not set it to `models.json`
  when testing ordinary TOML options.
- `regression-*/report.json` covers the same 13 packaged checks as evaluation
  but never requests Resident. Check `complete` and `packageRechecked`;
  named subsets are diagnostic only.

## Recheck saved evidence

From the same `Desktop/` and build, set `$output` and
`DFSC_VERIFY_V018_RUNTIME` as above. Use the four **directory names** from
the successful runs, in order, without paths. The audit does not start a
runtime, create a test profile or select the newest attempt automatically.

```powershell
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output --runtime-candidate --audit $acceptance $comparison $features $regression
```

This checks consistency of trusted local artifacts, not their authenticity.
It checks the unpacked files and ASAR binding, build receipt, current
`dist/main.cjs`, v018 tree, hidden launch report, both TAP files, five
protocol files, five feature scenarios and the complete ordered regression against the current
scripts. Do not combine partial runs. A rebuild, different control, changed
test or missing report may require new evidence.

This is local Windows evidence. It does not qualify the default selector,
required CI, macOS, real accounts, an NSIS upgrade or installed rollback.
Do not point shortcuts at the package or remove guards to try it interactively.
