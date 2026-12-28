# Pull Request CI

Every pull request starts `PR CI`. The workflow classifies the complete change
against the pull request's merge base, then selects one of two routes:

- Documentation-only changes run `Documentation checks`: whitespace and added
  conflict markers, plus the existing runtime-pin and patch-command contracts.
  These checks need no Desktop dependency install or runtime build. They do not
  validate Markdown rendering, remote links, or release facts.
- All other changes run three independent Windows groups: `Windows interface`,
  `Windows sessions`, and `Windows runtime`. Every group builds the pinned
  upstream, applies the current integration patch, stages runtime and builds the
  application. Only `runtime` runs the shared upstream tests, typecheck and full
  unit/protocol inventory. The other groups start their native acceptance without
  waiting for duplicate executions of these tests.
  Electron acceptance is split between groups but remains serial within each
  runner. A failure stops its group; the other groups are not cancelled.

The documentation allowlist lives in `scripts/ci-policy.mjs`. It includes the
root README files, TODO, DESIGN, PRODUCT, explicitly named documentation pages
(including plugin authoring, themes, Cron and macOS guidance),
release Markdown under `docs/releases/`, acceptance Markdown and images under
`docs/acceptance/`, and README images under `assets/readme/`. It does not include
arbitrary Markdown or images elsewhere in the repository. Application files,
dependencies, installation/version configuration, upstream patches, CI scripts,
workflows, `AGENTS.md`, and unknown paths require Windows integration. A mixed
documentation/code change also requires integration. Renames and copies examine
both source and destination paths; an empty change defaults to integration.

`CI result` runs after both routes and validates all dependency outcomes. It
passes only when classification succeeded and either documentation succeeded
with all three Windows groups skipped, or all three Windows groups succeeded
with documentation skipped. Missing/unknown jobs, missing outputs,
classification errors, failures, cancellations, and unexpected skips cannot
produce a successful result. Preparation and acceptance belong to the same
group job, so a failed build cannot bypass the gate. Each successful group must
also return its own group ID and completion receipt; swapped inputs, duplicate
group execution or a skipped acceptance step cannot satisfy the final gate.
The runtime group must additionally attest that every shared test stage succeeded.
The other two groups must explicitly attest that those same stages were skipped
as not applicable. Missing, partial or wrongly assigned shared receipts fail the
gate even when all three native groups report success.
If branch protection is configured, require the unchanged `CI result` name
rather than conditional jobs.
An old required `Windows integration` check must be replaced by `CI result`
when adopting this workflow.

Policy and inventory regression tests run before classification on every pull
request. The runner tests also run on each Windows job, including owned-process
tree cancellation. Run them locally without installing Desktop dependencies:

```sh
node --test --test-concurrency=1 scripts/ci-*.test.mjs scripts/windows-ci-summary.test.mjs
```

## Shadow Planning

`Windows shadow comparison` runs independently after `CI result`, including on
gate failure if classification succeeded and the run was not cancelled. It and
its tests (`node --test scripts/shadow.test.mjs`) are advisory only. No required
job consumes its results. It cannot change Windows, macOS or release acceptance.

`scripts/ci-shadow.mjs` proposes only Windows Electron subsets. Exact Git,
composer history, auto-resume message and file preview paths combine by union
with mandatory smoke checks. Shared or unregistered code, empty diffs, inventory
drift and release signals (release label or title prefix) recommend full. These
signals can only widen a suggestion, not authorize release. The plan uses the
complete merge-base diff, never just the last push or the observed failures.

Download `ci-shadow-<attempt>` from PR CI (requested retention 90 days, subject
to repository limits). `shadow.json` records PR, run, attempt, base/head, merge
commit/tree, policy, paths, domains, inventory, selected and omitted checks,
validated results, unknowns and estimated seconds. Treat it as untrusted PR data.
Only `observed` is a complete narrow comparison. Count distinct PRs separately
from attempts. `miss` flags a recorded omitted failure even on partial runs;
investigate it before promotion. `baseline`, `not-applicable` and `incomplete`
are not successful narrow samples. Missing artifacts (including partial reruns)
never imply success. No evidence is reused across attempts. Savings subtract
omitted serial seconds from measured group durations with simultaneous starts;
they exclude queueing, observer overhead and billing, and are not realized savings.

## Documentation Scope and Evidence

Classification uses the complete PR merge-base diff, including both sides of
renames and copies. It never chooses the lightweight route from only the latest
commit or the location of a merge conflict. Schemas, executable examples,
dependencies, CI configuration and unknown paths still require full integration.

A feature PR with a later documentation-only commit therefore still runs full
integration. Cross-run green-evidence reuse is deliberately not implemented:
proving equivalent tested merge trees, bases, workflow versions and complete
trusted outcomes is a separate change. Do not interpret an old head's success as
current-head acceptance or silently cancel a required check. Exceptional bypasses
remain an explicit owner decision after reviewing the unverified scope.

`scripts/ci-docs.mjs` shares its pin and patch-command checks with
`Desktop/tests/runtime-staging.test.ts`; the lightweight route is not a way to
bypass those existing contracts. Run `node scripts/ci-docs.mjs` locally, or provide
`BASE_SHA` and `HEAD_SHA` to also check the cumulative Git diff.

## Bounded Protocol Tests

Both native platforms use `scripts/ci-protocol.mjs` for the full, sorted
`Desktop/tests/*.test.ts` inventory. Files execute serially through the existing
`tsx --test --test-concurrency=1` with default process isolation. Test assertions,
individual test timeouts, platform skips and the job's total deadline are unchanged.
Each file now has an external five-minute deadline covering assertion failure
and cleanup; there is no retry or `--test-force-exit`.

`Desktop/test-results/protocol/` retains an independent TAP and console logfile
per file plus `summary.json` with expected files, active file, results and completion.
Multiple TAP streams are not concatenated into an invalid report. A failure stops
the suite and names its file; an empty or partial inventory cannot complete.

Termination targets only the owned Windows process tree or POSIX detached group.
If cleanup cannot be confirmed within a short secondary deadline, the runner
closes its own pipe handles, records `cleanup-unconfirmed` and fails rather than
waiting indefinitely. An exited Windows leader is never targeted by its stale PID.
Unconfirmed cleanup is not evidence that descendants were removed.

Use `node scripts/ci-protocol.mjs --list` without Desktop dependencies to inspect
the inventory. After installing dependencies and staging the correct runtime,
run the same command without `--list` for the full suite.

## Native Canvas Prebuilds

Windows x64 and macOS ARM64 prepare the existing pinned `canvas@3.2.3`
official Release archive before installing the frozen upstream dependencies.
`scripts/ci-canvas-prebuild.mjs` restricts the platform selection, downloads
only from Automattic/node-canvas's GitHub Release or the same asset's official
GitHub API endpoint, and verifies the asset's recorded SHA-256 before atomically
publishing the local archive. An existing
archive is also checked before reuse. Downloads have finite deadlines and at
most two retries per endpoint; HTTP errors, interrupted downloads and checksum mismatches
fail preparation rather than becoming successful installation evidence.
The API fallback uses the fixed official asset ID and the same digest, without
credentials or a third-party mirror. It runs only after Release download fails.

The original `prebuild-install` lifecycle consumes this archive through its
supported `npm_config_canvas_local_prebuilds` setting. It still installs the
native module; no lifecycle scripts or dependencies are skipped. This avoids
falling back to unrelated native compilation when the installer's single
30-second download attempt fails. That installer can report a non-200
download response as "No prebuilt binaries found"; this message alone does not
prove that a matching platform asset is absent.

Each runner has its own temporary prebuild directory. Nothing is shared with
user profiles or across jobs, and there is no mirror, dependency/runtime
version change or weaker test gate. Updating the pinned dependency requires
reviewing the official assets and digests again. Windows failure summaries
include preparation as a named stage. Local checksum and Windows native
rendering checks do not replace cloud installation or macOS native acceptance.

## Electron Download Preparation

After the normal Desktop dependency install, `scripts/ci-electron-prebuild.mjs`
prepares the unchanged `electron@44.4.5` archive in a runner-owned
`electron_config_cache`. It uses the installed `@electron/get` cache
implementation instead of duplicating its layout. The installed Electron
package's published `checksums.json` supplies the required digest. The same
bounded official-Release/API downloader verifies the archive before caching it.

The normal `node node_modules/electron/install.js` still extracts and validates
Electron. No checksum checks or install steps are bypassed. A future Electron
version or another platform requires reviewing the official asset IDs; a
missing checksum fails preparation. This is an isolated CI cache, not an
application/runtime upgrade or a change to the author's running package.

## Acceptance Inventory

`scripts/ci-acceptance.mjs` is the single assignment list. Its three groups retain
all 41 Electron scripts from main `45ff68e`, including the composer-menu check.
The explicit `localOnly` list records the 14 scripts that were already outside
PR CI; this scheduling change does not silently expand or reduce coverage.
Every `Desktop/scripts/verify-*.mjs` must be listed exactly once. New files,
missing files, duplicate assignments, unknown groups and empty groups fail
classification. New coverage belongs in an acceptance group; changing local-only
coverage requires an explicit review decision.

Worker reply decisions and existing-session grants use the Chromium `interface`
group on both platforms. The Windows `runtime` group runs the full Worker suite
and the existing-session Electron fixture separately, with independent disposable
profiles and reports. Both exercise Windows-only pairing and named pipes.

The reusable `.github/workflows/windows-integration.yml` keeps preparation in
one place, using the caller's checkout. Each runner independently builds current
code; no build/runtime cache or cross-job build artifact is used in this version.
Shared tests run only in `runtime`, with an explicit outcome receipt checked by
the final gate. Installation and native-module preparation remain per runner.
The three callers all depend only on classification, not on one another.
No matrix fail-fast can hide another group's diagnosis.

Windows `sessions` packages the already staged Windows default using the
ordinary `package-verification.mjs --dir` entry. The packaged native Job,
cold-submission, resident-session-isolation and worker-package checks share
this executable, each with a disposable profile. Before the generic runner,
`verify-first-run.mjs --resident-default` checks the first message with untouched
built-ins, the Resident PID, restart, the Settings switch and older profiles.
`verify-v018-process-electron.mjs` must prove distinct Jobs under one Resident
host (`--resident`) and separate CLI processes (`--legacy`).
`verify-resident-plugin-host-electron.mjs` runs with and without `--legacy-control`
against the same package. It installs two offline SDK fixtures, checks the actual
process route, approval ownership, stale grants and cleanup. A held Resident
handshake must not block the other session. `verify-playwright-preview.mjs` runs
with `--child-resident` and `--child-legacy` to verify parallel local tabs,
read-only parent inspection and role restrictions. These direct invocations are guarded
by `scripts/ci-docs.mjs`. Session isolation also requires an upgraded profile
with the old Playwright declaration connected and a disabled hosted consumer,
selected-tool policy, the original parent and live MCP instance, wrong-workspace
and stale-approval rejection, reconnect and an empty child tool list. The worker
probe also compares the packaged launcher and key helper with the current build,
without pairing an account or starting a model. These checks run in the ordinary
sessions gate and are excluded from macOS, where this Windows package is unavailable.

Windows `sessions` also owns the plugin-update and Cron v018 upgrade Electron
checks. In run `49785197354`, `runtime` spent 19m06s on protocol tests and hit
its 45-minute job limit just after starting its final Electron script. The
two upgrade checks accounted for 4m18s of runtime acceptance, while the
sessions job finished in 21m01s. Reassigning them preserves every check and
deadline and does not change the macOS schedule.

Windows `sessions` also runs the isolated first-run and device-storage Electron
checks. In run `51372542766` the interface job hit its 45-minute limit twice
while sessions finished in 28m56s. These checks took 380s together on attempt 3
and 372s in run `51298981436`. Neither needs the separate Chromium installation.
Both still run serially with their original deadlines; macOS keeps both in
`interface` for source and packaged acceptance.

Ordinary Windows and macOS builds use `corepack pnpm stage:runtime --ci-default`
from `Desktop/`. Staging uses the same default pin as fetch and patch, with
`../Step-Code` as input. Neither `DESKTOP_RUNTIME_BASELINE` nor
`DESKTOP_STEP_CODE_SOURCE` can redirect that step. The Windows rehearsal
uses `--rollback-v018` separately to build a fresh external control.

Each Windows job runs `node scripts/ci-runtime-upstream.mjs --ci native`.
The runtime job also runs seven named upstream stages. All eight use the
[shared inventory](../scripts/ci-windows-upstream.json), the repository's
`Step-Code` checkout and the default pin, not environment overrides. Only
`Desktop/test-results/upstream/*/upstream.json` is uploaded from these runs.
The Windows x64 default is `v030`. The `v018` rollback control keeps all 54 original paths. The
[v030 rehearsal](../patches/v030/README.md) runs the full inventory against
an explicit external tree without changing the default.

Windows stages before `corepack pnpm build --ci-source`. With a `v030`
default this build verifies the staged runtime and embeds the manifest and
CLI digests for unpackaged Electron only. Startup still checks the compiled
default, helper bytes, isolated profile and background or GitHub-hosted
`isolated-ci` mode. A packaged app ignores this proof and requires its own
ASAR binding. Packaging builds and `v018` do not emit a source proof.
Interactive `pnpm dev` binds a separate proof to its local Vite URL and uses
an isolated development profile; this is not an acceptance mode.

The Windows runtime job runs `node ../scripts/ci-runtime-tasks.mjs --ci`
from `Desktop/` after the full protocol suite, before sealing shared outcomes.
If rolled back to `v018`, it checks the control identity and reports the
v030 gate as inapplicable. On `v030` it uses the verified staged Node and
CLI. The [dedicated task gate](../scripts/ci-runtime-tasks.mjs) requires
seven passes across five isolated cases, no skips and explicit evidence for
completion notices, safe refusal, and process cleanup. The manual candidate
job runs the same gate against the ASAR-bound package. Only `tasks.json`
is uploaded from this gate, not test profiles or raw TAP.

The separate [Windows runtime rehearsal](../.github/workflows/runtime-v030-candidate.yml)
is manual, not a replacement for any PR group. It builds the ordinary `v018`
control and the [dedicated v030 candidate](../patches/v030-candidate/README.md)
in independent directories. The [upstream driver](../scripts/ci-runtime-upstream.mjs)
reads the same Windows Vitest groups, substitutes the two
split Ultra suites and checks explicit null mapping. A missing suite or
unreviewed skip fails the rehearsal. `upstream.json` lists the collected files,
skipped cases and separate Windows harness diagnostics. After the package audit it runs the existing Hooks
and Cron probes with explicit candidate admission. Ordinary probes check the
default commit, platform patch IDs and patched source hashes; a same-commit
Resident overlay does not qualify. A local `cutover.json` records the four-report
audit and the candidate About identity, not the two
additional probes, a hosted workflow result or an installer qualification.

`scripts/ci-windows.mjs` runs each group's scripts in the Desktop directory,
stops on the first failure and prints named log groups. The default deadline is
five minutes. `verify-workers-electron.mjs` has twelve minutes for its full
pairing, restart, collaboration and native handoff sequence in one isolated profile.
The Windows job limit is 75 minutes for `runtime` and 60 minutes each for
`interface` and `sessions`. The `runtime` job also runs the shared checks.
The `sessions` job took 41m32s in run `51977205985`. In run `52128641685`
the new CLI and Resident memory checks passed in a combined 299 seconds,
but the old 45-minute job limit cancelled the last of 42 scripts during the
Cron upgrade check. The job budget preserves all individual deadlines.
Runs `51547105992` (attempt 1) and `51569386387` passed the full protocol
inventory in over 31 minutes, then hit the previous 60-minute job limit during
Electron acceptance. Only the runtime job budget changed; individual protocol
and acceptance deadlines and the completion requirements are unchanged.
In run `51489248228`, `interface` ran continuously and hit its prior
45-minute limit during its final Electron script, before the Cron browser step.
The longer job limit preserves the existing inventory and per-script deadlines.
Timeouts/cancellation terminate only the
owned test process tree. Logs and the job summary report per-script durations;
`acceptance-timings-<group>-<attempt>` contains a JSON report including expected count,
executed checks and completion status. Failure screenshots also have group-specific
artifact names, including the run attempt to avoid rerun collisions. Records
remain available for seven days.

The Windows workflow also runs `scripts/windows-ci-summary.mjs` after preparation
or acceptance, including on failure or cancellation when checkout and Node setup
succeeded and the runner can still execute cleanup steps.
It identifies failed/cancelled stages, a failed or last-recorded active
script, checks not started and the five slowest recorded checks. The Markdown
summary is included in the existing timing artifact. An active record without a
result means interrupted/incomplete evidence, not necessarily a timeout.
Missing reports never imply success; malformed or inconsistent reports fail the
diagnostic step without echoing their unvalidated contents.

The diagnostic helper receives only explicit stage outcomes and allowlists
script names against the group's existing inventory. It does not collect raw
environment values, credentials, child-process output or conversation content.
It does not retry tests, change deadlines, grant completion receipts, or modify
the shared runner, acceptance assignments or macOS workflow.
The helper cannot select the documentation route or grant macOS acceptance.

Inspect the assigned scripts without building:

```powershell
$env:CI_WINDOWS_GROUP = 'interface' # or sessions / runtime
node scripts/ci-windows.mjs --list
```

The full groups include native desktop checks. The GitHub-hosted jobs explicitly
use `DESKTOP_ACCEPTANCE_MODE=isolated-ci`; the same switch does not opt a local
shell or self-hosted runner into visible execution. On a working desktop use the
individual, background-capable scripts described in
[Desktop acceptance modes](DESKTOP_ACCEPTANCE.md). Do not run multiple native
groups on the same interactive desktop: profiles do not isolate clipboard or focus.

The October 13 serial baseline runs `38341876201` and `38336441946` took about
14m43s and 15m16s. The first spent 11m06s in serial Electron acceptance.
Compare several cloud runs' total elapsed time, slowest group, preparation
time, failure rate and total runner-minutes before claiming a speed improvement.
An 8-10 minute wall-clock target is experimental, not a guarantee; runner
queueing and duplicated preparation affect both duration and cost.

The regular PR CI verifies source. Real model and release acceptance still
follow `VERIFICATION.md`.

## Windows x64 Git candidate

The separate `Windows x64 Git candidate` workflow runs for ordinary same-repository
PRs against `main` that touch the Git workbench, GitHub integration, or the
candidate and marketplace verification inputs. The existing `CI result` and its
source acceptance inventory are independent of this workflow.

The Windows runner checks out the exact PR head without retained checkout
credentials. It builds an unsigned NSIS candidate with publishing disabled, then
runs both packaged Electron fixtures against the `win-unpacked` executable using
disposable profiles. The installer, tested executable and `app.asar` hashes are
recorded separately. A passing run retains the installer and selected verification
evidence for seven days as an Actions artifact under the repository's artifact
access rules. Installer execution and real account writes require separate
acceptance.

The reusable `verify-github-marketplace-https` action uses the reviewed, pinned
market commit and the caller's packaged executable. Windows runs it before
uploading its candidate. For relevant PRs, the macOS interface group runs the
same verifier using the already checked archive, on the same runner as packaged
interface acceptance. The verifier clones the official source over anonymous
GitHub HTTPS in an isolated profile, records the default HEAD, and obtains the
reviewed PR snapshot from the same remote for the install, settings, restart and
removal checks. A checked client-side patch adapts only the pinned acceptance
script, not the market metadata or installed package bytes. It verifies that
the built-in GitHub workspace starts disabled without the package, stays off
after installation, and preserves an explicit opt-in across restart and package
removal. The test then explicitly disables the workspace in Settings.
The receipt records both market revisions and the actual app and executable
hashes. The Windows and macOS callers are read-only on GitHub and use
the normal `pull_request` event without repository secrets.

## macOS Apple Silicon Preview

`.github/workflows/macos-integration.yml` runs separately from `PR CI`.
The shared `CI result` includes classification, documentation and the three
Windows groups; it does not include macOS acceptance. A green shared result
therefore does not establish macOS readiness.

Every PR now creates a lightweight classification job and the fixed final macOS
check, rather than filtering the entire workflow away by path. A documentation
route must pass its document checks, explicitly skip preparation and all native
groups, and must not download, validate or promote any candidate artifact.
The final check reports the selected route, not fictitious native acceptance.
Pushes to the existing special branches and manual dispatches always run full
integration; only complete PR diffs can select documentation mode.

Each `macos-15` job runs on its own GitHub-hosted virtual machine, as described
in [GitHub's hosted runner documentation](https://docs.github.com/en/actions/concepts/runners/github-hosted-runners).
Different pull requests do not run their jobs on one repository-wide VM.
Simultaneous failures alone do not establish CPU or memory contention between
pull requests. The concurrency group includes both `github.workflow` and
`github.ref`: different pull requests do not block each other through this
group, while `cancel-in-progress: true` cancels an older run superseded on the
same ref. GitHub runner availability and account limits can still cause queues.

A preparation job builds and stages the pinned runtime, runs the existing
upstream, typecheck, protocol and helper tests, packages one fresh `.app`, and
verifies all package resources against that build. It archives the app with
`ditto`, preserving executable permissions and symlinks. The preview and
versioned updater ZIPs are identical copies of this archive.

Three independent callers (`interface`, `sessions`, `runtime`) then each use
`.github/workflows/macos-acceptance.yml` on a separate native runner. Each freshly
builds its source environment using `.github/actions/setup-macos`, runs its source
inventory, and tests the same candidate downloaded by artifact ID from this run.
The candidate commit and SHA-256 are verified before extraction. This is not a
cross-run build cache or a separately rebuilt package per group. Packaged native
terminal tests run in the runtime group. Checks remain serial within each
runner; a failing group does not cancel its siblings.
`scripts/ci-acceptance.mjs` remains the assignment list, without coverage changes.
Preparation retains its 90-minute limit; each group has a 60-minute limit.
Per-script deadlines and owned-process cancellation rules are unchanged.

The macOS groups are scheduling assignments, not Windows ownership boundaries.
To rebalance, sum each script's source and packaged `seconds` in the three
`macos-receipt-*` artifacts. Compare per-script medians across successful full
runs; replay proposed assignments on a held-out run before changing them.
Measure the longest group, queue delay and end-to-end time separately.
Runs `44341445285`, `44461389116` and `44468696520` informed the November 19
split; `44357813571` was held out. No group runs two interactive fixtures at once.

### Triage before the final gate

| First signal | Evidence and smallest useful follow-up |
| --- | --- |
| Runner never starts | Inspect job annotations and steps. Distinguish allocation failure from cancellation by a newer commit. If still current, rerun failed jobs in the same run; do not change code for an allocation failure. |
| Typecheck or protocol fails | Read the first compiler error or failing file in the protocol summary/TAP. From a prepared `Desktop/` run `corepack pnpm typecheck` or `corepack pnpm exec tsx --test --test-concurrency=1 tests/<file>.test.ts`. |
| Source Electron fails | Read the group's first failing script and its source log. On the affected platform, build and stage the runtime, then run `node scripts/verify-<name>.mjs` from `Desktop/` with the source environment. |
| Packaged Electron fails | Inspect the package log, not the source pass. On macOS reproduce with the verified candidate and both executable/resource variables from `macos-acceptance.yml`. Reuse successful preparation only when its artifact is available and commit/hash match; a different candidate must be revalidated by all groups. |

Targeted passes are diagnostic. Keep sibling results, the complete ordered
source/package receipts, and the final required checks as the merge evidence.

The final `ARM64 build, tests and packaged acceptance` check preserves the old
required-check name and runs even after failures. `scripts/ci-macos-policy.mjs`
validates classification and documentation outcomes before choosing its route.
The full route requires exactly preparation plus the three successful groups, distinct artifact
IDs, matching commit/hash, and both complete reports from every group. Every
report must contain the exact ordered assigned inventory, successful results
and no active check. Missing, swapped, duplicate, malformed, partial, failed,
cancelled or skipped evidence cannot satisfy this gate.

Before acceptance the artifact is explicitly named
`macos-arm64-unvalidated-<run>-<attempt>`. Only after the gate validates all reports
is the identical archive rechecked and promoted to
`macos-arm64-preview-<sha>-<attempt>`. Neither artifact is a published Release.
Require the final macOS check separately when macOS protection is desired;
the Windows `CI result` gate is unchanged.

Short animation checks capture product-created CSS transitions at the DOM state
change, or WAAPI effects when created, before a native action's response can
outlast the motion. They require finite running effects, check real intermediate
geometry and restore playback before checking natural completion. Required host,
pseudo-element and descendant effects have distinct identities. Reduced-motion
checks retain their own immediate-state assertions. Run the browser-backed helper
regressions from `Desktop/` with `node --test scripts/motion-helpers.test.mjs`;
the macOS source acceptance step also runs them after Chromium installation.

The `macos-fixture-diagnostics-<group>-<attempt>` artifacts contain the source and package
JSON reports and captured per-script output. Logs use separate paths under
`Desktop/test-results/logs/source/<group>/<script>.log` and
`Desktop/test-results/logs/package/<group>/<script>.log`, so packaged acceptance
does not overwrite source diagnostics. Preparation has its own diagnostic artifact; the job
summary lists artifact-relative log paths. Console stdout and stderr remain
visible while each script runs, and diagnostic artifacts are retained for seven
days, including after failures.

Run dependency-free scheduling and gate regressions locally:

```sh
node --test --test-concurrency=1 scripts/ci-*.test.mjs scripts/windows-ci-summary.test.mjs
```

## November 10 CI Refactoring Baseline

Runs `42642599418` and `42651701558` both passed before this change. Their Windows
interface jobs took about 31m40s and 32m31s; full protocol tests occupied roughly
six to eight minutes in each of three Windows jobs, followed by about twenty
minutes of interface acceptance. Moving shared tests to runtime removes duplicate
work from the longest group's critical path without introducing a common-test
dependency before native groups can start.

This is a scheduling hypothesis, not a measured speedup. Compare the new cloud
run's job/queue time, per-stage duration, total runner-minutes and failures before
claiming an improvement. Sharing complete native build artifacts is deferred
until transfer cost and fixture/native dependency packaging have been measured.

For macOS, the last serial baseline (run `41477155903`) took 47m27s, including about 20.6
minutes of source and 20.5 minutes of packaged acceptance. Compare cloud elapsed
time, queue time, group durations, artifact-transfer cost, failures and total
runner-minutes before claiming a speedup. Parallel acceptance duplicates native
source preparation and can consume more runner-minutes even with lower wall time.

## Local Split Validation (2026-10-13)

On baseline `45ff68e`, actionlint 1.7.12, the 12 CI policy/runner tests, Desktop
typecheck/build and all 344 Desktop tests passed. Structured YAML comparison
confirmed unchanged preparation steps and exact migration of all 41 acceptance
scripts and their per-step timeouts. The new runner then passed all groups
sequentially on one Windows desktop: interface 16/16 (159.3s), sessions 12/12
(221.1s), runtime 13/13 (254.5s). Completion receipts and aggregate policy were
checked against the resulting reports.

These are local fixture results, not a cloud parallel-speed measurement. Local
dependencies and staged runtime `3ba89e0` were reused via junctions; cloud jobs
must each install/build/stage independently. The local build produced about
6.6 MiB in `Desktop/dist` and 16.7 MiB of reports/screenshots in
`Desktop/test-results`. No installer, shortcut change, upstream source edit,
publication or cleanup of existing packages was performed.
