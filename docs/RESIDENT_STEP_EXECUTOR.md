# Resident Step Code executor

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
- Unsupported executable extensions, hosted or OAuth MCP, unsafe launchers,
  and saved sessions requiring normalization use the dedicated CLI path.
  An open that cannot prove release does not fall back. Configurations that
  change after preflight may require restarting that session; an unsafe reload
  does not replace the current MCP process.
- A verified desktop plugin role catalog (for example, Agent Team presets)
  uses the dedicated CLI as well. The Job launcher does not forward role
  worker IPC. After installing a role provider, restart existing resident
  sessions before dispatching its roles.
- The legacy BVR Follow DFSC opt-in is profile-wide and pairs by dedicated CLI
  PID. While that opt-in is active, new executions use the dedicated CLI;
  independent BVR does not require this additional fallback. The shared host's
  PID is not exposed as a session PID. Changing BVR's mode does not restart
  existing sessions. A resident session must restart to adopt Follow DFSC,
  and hot reload leaves its current BVR connection untouched.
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

## Windows daily candidate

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
apply, including enabled managed StepPage and BVR Follow DFSC. A missing or
changed resident Job helper leaves the candidate on CLI and permits opting out.
The preview environment variable cannot enable a daily candidate.

For native acceptance from `Desktop/`, run `verify-resident-daily-opt-in.mjs`
with a new evidence directory, the stock package EXE and its
`package-identity.json`, then the candidate EXE and its
`package-integrity.json`. Use only the generated disposable profile. This
verifies stock-to-candidate profile reuse, normal relaunch in both directions,
actual process routes and ownership, and retained fixture data. It is not a
formal installer upgrade, real-account acceptance, or a cold-switch benchmark
on the owner's history.
