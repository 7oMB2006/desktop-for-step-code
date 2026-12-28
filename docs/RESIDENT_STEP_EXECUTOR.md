# Resident Step Code executor

## Windows v030

Ordinary Windows x64 packages default to **Resident runtime** for new profiles
with verified helpers. Existing profiles retain their policy. The switch in
Settings > General > Sessions applies on restart. The untouched global built-in
StepPage 1.1.0 reports setup required at MCP connection instead of running an
installer in the shared host. Prepare it in Desktop to register the bundle.
This exception does not cover custom launchers or project declarations.

Ordinary conversations in the shipping Resident mode must either bind to the
shared host or surface a refusal. Scheduled jobs and other dedicated operations
retain their own route. A refusal does not authorize replay. `RESIDENT_ADMISSION`
exposes a fixed category only; a missing or stale Job receipt cannot authorize
another process. The saved mode and new-install default are independent of this policy.

Desktop-bound owners can defer a unique hosted stdio consumer to the existing
broker. Discovery pins the sidecar per owner and launch verifies the installation
and session. A disabled consumer does not start. The old global built-in
Playwright 0.1.0 declaration maps to packaged Node and the bundled MCP with
`--isolated`; this is not general permission to run `npx` or project launchers.
Run `node --import tsx scripts/resident-admission-guards.mjs <patched-checkout>`
from `Desktop` to check negative cases before [package acceptance](CI.md).

## Historical v018 preview

> The v018 preview and daily candidate below are historical. Their automatic
> fallback rules are not a guarantee for later packages. For current upgrades,
> follow the [CLI baseline upgrade checklist](CLI_BASELINE_UPGRADE.md).

The Windows x64 overlay supports an isolated preview and a separate opt-in
daily candidate for verification. The regular `v018` runtime and its
default per-session CLI path are unchanged. The only upstream is Step Code at
`5309624e5deff3d8fee031f0853fe7e07bc68801`. The additional `v018-resident`
overlay applies on top of Desktop's existing `v018` integration patches;
neither the upstream pin nor the common `v018` manifest is replaced.

## Boundaries

- The Electron main process owns one resident Step Code child. `open`, `rpc`,
  and `close` use JSONL with a runtime key and generation. Each open constructs
  a Step Code session and RPC endpoint in that child. Tools run with the
  session cwd, and approvals and startup receipts are scoped to that session.
  History-only reading remains independent of execution.
- Each resident generation reserves one Windows Job name. A helper launches the
  session's subprocesses directly into that Job. Cancel, reload, reopen and
  plugin maintenance must prove release at the appropriate scope. This is
  process ownership, not an operating system sandbox.
- The resident overlay can defer a uniquely identified `dfsc.host.json`
  stdio consumer discovered at startup and launch it after the Desktop
  `PluginHostBroker` verifies its installation receipt, declaration and session
  binding. The consumer runs inside that generation's Windows Job. Its launch
  context is private to that child. A changed or ambiguous declaration cannot
  turn the consumer into ordinary MCP or reuse the previous authorization.
  A consumer that is explicitly disabled does not need a dedicated CLI.
  If Desktop rejects a launch after native tool publication, the runtime
  removes the tools and closes only that consumer's invocation. An
  unconfirmed release still requires a normal session recovery.
  Restart the affected session to apply hosted plugin changes; resident hot
  reload does not replace hosted consumers.
- Resident hosted startups can overlap across sessions. A normal conversation
  switch checks for an unfinished plugin update without waiting on a peer's
  handshake when there is no update to recover. Recovery with a journal and
  plugin maintenance still take the exclusive management path: they wait for
  earlier startups and prevent later ones from overtaking them. This does not
  skip the selected session's own tool readiness or change CLI fallback.
- Unsupported executable extensions, OAuth MCP, unsafe launchers, and saved
  sessions requiring normalization still use the dedicated CLI path. Fallback
  requires a safe preflight rejection and confirmed release; Desktop does not
  replay an attempted hosted launch in another process.
- A verified desktop plugin role catalog (for example, Agent Team presets)
  uses the dedicated CLI as well. The Job launcher does not forward role
  worker IPC. After installing a role provider, restart existing resident
  sessions before dispatching its roles.
- The [legacy BVR bridge](BVR_HOST_BRIDGE.md) pairs by dedicated CLI PID.
  An active legacy Follow DFSC setting keeps new sessions on CLI unless
  Desktop can verify that the installed BVR is the uniquely managed generic
  host-v1 consumer. An old, missing, ambiguous or changed installation does
  not bypass that fallback. The shared host PID is not a session PID. This
  check neither rewrites old settings nor transfers old consent.
- Plugin Center is still the guarded Desktop write path. Resident `/plugin`
  supports inspection but refers mutations to Plugin Center. The fallback and
  regular CLI retain their existing commands. No new plugin API is opened.
- The isolated Windows preview uses a separate taskbar identity. Neither the
  preview nor the daily candidate invokes the Windows system toast presenter,
  which would register the Start Menu shortcut and COM activator from the test
  executable. Approvals still appear in the app; Hooks retain their existing
  notification outcomes, including `unsupported` for system toasts. Ordinary
  builds keep their Windows notifications.
- Death of the shared process interrupts its resident sessions. After OS Job
  retirement is confirmed, users can explicitly reopen history. An in-flight
  request is not automatically replayed, and a crash is not a plugin-update
  authorization. A separate legacy session is not part of the shared process.
- If only a generation's Job keeper exits, use Restart Runtime or close and
  reopen that session. Keeper loss is not detected automatically. Retirement
  without restarting the shared host requires the endpoint to settle, the
  keeper to exit, and the named Job to disappear.
  An empty but still-present Job blocks recovery. This proof never authorizes
  a plugin write, which still requires a normal keeper release and an
  independent native verification.
- After a generation is admitted, a recognized Windows linked worktree can
  start its advisory branch lookup in that same Job while Desktop binds.
  The first prompt still verifies current metadata before reusing the result.
  No lookup, process, or verdict is shared across sessions or generations.
  Closing cancels the optional lookup and still requires proof of Job retirement.

## Marketplace compatibility

The [community catalog snapshot](https://github.com/7oMB2006/dfsc-community-plugins/blob/650ad27ccb21105e6937e95f2c6abc8fbd669eed/registry.lock.json)
records the author pins below. The packaged files match those pins except for
the intentionally substituted marketplace README. This is a source and
distribution check, not evidence that these packages ran on the resident EXE.

| Package | Catalog version and author pin | Execution path and setup |
| --- | --- | --- |
| Bilibili Video Research | `0.2.0` / `3624427c` | Hosted stdio `bvr`, declaring text, video and ASR. Select a mode in Desktop and provide Node.js 24+ and a separately prepared BVR runtime with `dfscHostApiVersion: 1`. The packaged wrapper uses the generic launch context, not the legacy PID bridge. |
| StepAudio | `0.4.0` / `8187b9d1` | Hosted stdio `stepaudio`, declaring TTS and independent tools. Its MCP server is bundled; it still needs Node.js and a configured account or independent source as appropriate. The optional WebUI is not the resident MCP consumer. `0.3.2` also uses the generic Broker. |
| Catalyst | `0.1.0-preview.1` / `613ac8ae` | Ordinary stdio `research` with no `dfsc.host.json` or Broker integration. It requires a separately built Catalyst runtime, a configured provider, and its media tools. Any resident execution uses the existing ordinary MCP admission path. |

Refresh the recorded marketplace in Plugin Center before checking for a plugin
update. An author branch, an external runtime release and an installed
marketplace package are three separate versions. For example, the BVR `0.2.1`
author candidate is not the published `0.2.0` package; the Catalyst `preview.2`
development package is not the published `preview.1` package. Do not delete a
valid installation or reuse legacy consent to make a package appear current.

Keep native acceptance separate. `verify-resident-plugin-host-electron.mjs`
holds one SDK consumer's initialize response while a cold peer connects its
own tools and sends, then checks both generations' Job membership, per-session
approvals, lease revocation and recovery isolation in the packaged app.
`verify-resident-published-marketplace.mjs` checks the pinned BVR and StepAudio
payloads and their tool catalogs in a disposable profile. Set
`DESKTOP_VERIFY_EXE` to the candidate, `DESKTOP_VERIFY_MARKET` to an extracted
copy of the pinned catalog, `DESKTOP_VERIFY_BVR_RUNTIME` to the detached pinned
BVR source with locked Node dependencies installed, and `DESKTOP_VERIFY_OUTPUT`
to a new absolute evidence directory. Neither test establishes real model
rights, billing, media processing or instantaneous switching.

## Reproduce

Apply the overlay to a clean checkout of the official pin with
`node scripts/apply-step-code-desktop-patch.mjs <step-code> patches/v018/step-code-desktop-resident.patch`.
Build the pinned upstream as for the regular `v018` runtime. Set
`DESKTOP_RUNTIME_BASELINE=v018-resident` and run
`node scripts/stage-runtime.mjs <step-code> <new-runtime-dir>` from `Desktop/`
with the staging script's pinned Windows Node version. It refuses an in-place
replacement and checks the source hashes before building.

From the same Desktop checkout:

1. Run `verify-windows-resident-job.mjs` and `verify-resident-step-executor.mjs`
   against the staged helper and bundle. The latter runs overlapping real RPC
   prompts through both projects with a local model fixture and native tools.
   It also checks retry after keeper loss with a retained Job handle, blocked
   duplicate writers, and reopening without interrupting the peer generation.
2. Run `verify-resident-desktop-update.mjs` on both `same` and `different`
   with `--crash`. For package acceptance, pass the exact unpacked EXE to
   these checks and `verify-resident-profile-guard.mjs`. Point
   `DESKTOP_VERIFY_EXE` at that EXE and run `verify-v018-process-electron.mjs`
   with `--restart --resident` and `--restart --legacy`. These runs verify
   the native execution route, normal quit, and the unchanged Windows shortcuts
   and toast registration across a background approval. The guarded plugin
   update must reject a keeper-exit receipt and leave the installed files intact.
   Run `verify-resident-launcher.mjs` against the delivered launcher to check
   separate profile and mode selection;
   the launcher's simulated Windows session-end is not a normal quit test.
3. Run `verify-resident-switch-performance.mjs <new-evidence-dir> <main-Desktop> <resident-Desktop>`.
   Run separately for a regular directory, `--git`, and `--linked-worktree`.
   Compare serial alternating pairs on the same machine and same pinned Node.
   Report first host startup and fixture dispatch separately. The cold gate
   is the P95 from click to **native prompt ACK**, not generated-token latency.
   The runner bounds the renderer and fixture clock offsets against Electron
   main outside each run's measured samples, and rejects unstable alignment.
   Compare warm ACK, saved history in the viewport, and process-tree working
   sets on the same session set. For linked worktrees, keep two independent
   runs. Both runs and their pooled raw samples must pass the same gates.
   Do not include other builds or verification jobs in the timed workload,
   drop tail samples, or count a diagnostic trace as a passing run.

For a local package, build from a committed Desktop head, point
`DESKTOP_VERIFY_RUNTIME` at the staged overlay, and run
`node scripts/package-verification.mjs <new-output-dir> --dir` from `Desktop/`.
Run its `launch-resident-verification.ps1` next to the package to start the
preview. On its first run the shared test-profile helper creates a separate
`test-profile-XXXXXX` beside the launcher. The package records and reports
that retained path, and both modes reuse it. The launcher never deletes it
or adopts a directory from another package. Keep the
`resident-verification-profile/profile.json` receipt with the package. If the
receipt points to missing or redirected data, use a fresh copy of the package.
The new test profile keeps
Ask and starts with the managed StepPage service off so it does not hide the
resident path. Enabling features that need the dedicated CLI still works
through fallback. Use an empty test project first. Quit from the preview's
tray menu before using `-Legacy` to compare on that same profile. Opening the EXE without an
explicit separate profile is refused even when resident execution is off.
Do not reuse a daily Desktop or personal Step Code profile. This is an
unpacked, unsigned preview, not installation, release, macOS, or account
verification.

## Historical v018 Windows daily candidate

Build a committed Desktop checkout, use the same verified staged overlay,
and pass `--dir --resident-candidate` to `package-verification.mjs` instead.
This produces an unsigned unpacked app without an installer, update feed,
or test-profile launcher. Its packaged metadata binds the staged manifest,
Step Code entry and Windows Job wrapper. Verify packaging and native behavior
before redirecting a daily shortcut.

The candidate uses the normal Desktop profile and single-instance lock. It
starts with dedicated CLIs unless the owner saves **Resident runtime (Beta)** in
**Settings > General > Sessions**. The switch only saves the next launch's
policy. To apply it, finish running work, keep any unsent drafts elsewhere,
quit from the tray, and reopen the same EXE. Turn the switch off and repeat
to return to dedicated CLIs. Saved histories, accounts and plugin settings
do not move to another profile. Unsent drafts are not durable across an app
exit. The running policy is not a claim that any particular session is using
the resident host: the existing per-session and profile-wide exclusions still
apply, including enabled managed StepPage and the legacy BVR PID bridge when a
generic host-v1 installation cannot be verified. A missing or changed resident
Job helper leaves the candidate on CLI and permits opting out. The preview
environment variable cannot enable a daily candidate.

For native acceptance from `Desktop/`, run `verify-resident-daily-opt-in.mjs`
with a new evidence directory, the stock package EXE and its
`package-identity.json`, then the candidate EXE and its
`package-integrity.json`. Use only the generated disposable profile. This
verifies stock-to-candidate profile reuse, normal relaunch in both directions,
actual process routes and ownership, and retained fixture data. It is not a
formal installer upgrade, real-account acceptance, or a cold-switch benchmark
on the owner's history.
