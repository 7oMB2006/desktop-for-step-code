# Step Code public source: Desktop runtime candidate

This is an isolated 0.3.0 migration candidate, **not a shipping baseline**.
`manifest.json` identifies a public source commit, not a tag or proof of
equivalence to the official CLI binary. The Windows x64 default uses the
[separate v030 pin](../v030/README.md), not this evaluation identity.
Do not stack these patches on the `public-e1f1f19` candidate.

See the [pre-switch inventory](CUTOVER.zh-CN.md) for the 42 v018 contracts,
four additional evaluation markers, package 04 evidence and remaining gates.
The [dedicated runtime candidate](../v030-candidate/README.md) pins these
sources separately and is not interchangeable with the evaluation package.
From `Desktop/`, run `node --import tsx ../patches/public-ed1d6c0/audit-cutover.mjs`
to check the inventory without starting a runtime or touching a profile.

| Order | Patch | Result tree | Scope |
| --- | --- | --- | --- |
| 1 | `desktop-foundation.patch` | `6cd9152d` | Build, credentials, Ask default and workspace restore |
| 2 | `desktop-session-hooks.patch` | `fb643990` | Session summary, CLM, native Hooks, queue and Goal |
| 3 | `desktop-async-startup.patch` | `7bd3ceca` | RPC startup, private MCP leases, execution gates and auto-resume origin |
| 4 | `desktop-resident.patch` | `16f6a36b` | Windows resident RPC, immutable session binding, per-session MCP and native Job ownership |
| 5 | `desktop-delegation.patch` | `c657dffc` | Subagent and Workflow, child approvals, role models, isolated history, background replies and cancellation |
| 6 | `desktop-tasks.patch` | `f0e4ae88` | Background command control and sampling, fork isolation, Cron ownership and recovery |
| 7 | `desktop-interactions.patch` | `abf3edb5` | Plan review, structured clarification with Desktop permission to ask, temporary side questions, template provenance and one-shot completion review |
| 8 | `desktop-storage.patch` | `cf0027c9` | Scoped session images, snapshot branches, portable export and reviewed offline imports |
| 9 | `desktop-usage.patch` | `438f9316` | Managed usage ledger, import exclusion, child origins, summary attribution and recent-file-first scanning |
| 10 | `desktop-models.patch` | `becd2908` | Opt-in Ultra effort, Gemini OpenAI-compatible tool signatures and finish reasons |
| 11 | `desktop-web.patch` | `b24ed001` | Broker-only search, progressive discovery and exact-turn Web interruption |
| 12 | `desktop-plugin-bridge.patch` | `ed51cf5d` | Read-only discovery, reviewed built-ins, plugin management and removal safety, dedicated host grants, explicit MCP reload and personal subagent catalog exports |

The table identifies the current replay. The full tree IDs in the individual
layer reports below identify the original runs before packaged regression
fixes to layers 7, 8 and 12. Do not use those old IDs to stage the new tree.

The top-level patch fields in `manifest.json` describe layer 1 only.
The default replay applies all layers in order. `--foundation-only`,
`--through-hooks`, `--through-startup`, `--through-resident`,
`--through-delegation`, `--through-tasks`, `--through-interactions`,
`--through-storage`, `--through-usage`, `--through-models` and `--through-web` select shorter prefixes for diagnosis on separate clean
checkouts. The integration verifier always requires the full chain.

## Reproduce on Windows x64

Use Node 24.16.0 and Corepack pnpm 9.15.9. Start in the DFSC checkout with
Desktop dependencies installed from its frozen lockfile. Set `$source` to an
absolute path to a separate, clean detached Step Code checkout at the
manifest commit, with LF checkout (`core.autocrlf=false`). Use a fresh
checkout without existing build outputs. No daily profile is needed.

```powershell
$candidate = Resolve-Path ./patches/public-ed1d6c0
node "$candidate/replay.mjs" $source --check
node "$candidate/replay.mjs" $source --apply
node "$candidate/replay.mjs" $source --verify
corepack pnpm --dir "$source" install --frozen-lockfile --ignore-scripts
corepack pnpm --dir "$source" build:offline
corepack pnpm --dir "$source" run check
Push-Location Desktop
corepack pnpm typecheck
node "$candidate/verify-child-auth.mjs" $source
node --import tsx "$candidate/verify.mjs" $source
node --import tsx "$candidate/verify.mjs" $source --tasks
node scripts/check-questionnaire-bridge.mjs $source
node --import tsx "$candidate/verify.mjs" $source --interactions
# Optional: set DFSC_VERIFY_PREVIEW_RUNTIME to a trusted unpacked d627c7b3
# resources/runtime directory for the additional cross-version round trip.
node --import tsx "$candidate/verify.mjs" $source --storage
node --import tsx "$candidate/verify.mjs" $source --usage
node --import tsx "$candidate/verify.mjs" $source --models
node --import tsx "$candidate/verify.mjs" $source --web
Pop-Location
```

Stop on any failed command. Replay checks the source, lockfile and each patch's
bytes, constructs every intermediate tree with a private index, then applies only
in `--apply` mode. It leaves edits unstaged. `--verify` compares the working
files to that tree; it cannot certify ignored build output. Rebuild before
each acceptance run. The verifier uses the actual CLI bundle, Desktop admin
and RPC transport in a disposable profile, not `Desktop/runtime`. Its temporary
manifest identifies the tested tree. The default run declares only startup.
`--tasks` builds the native Job helper and resource sampler from Desktop
sources, pins their digests and declares the task capabilities in the disposable
runtime only. This is not a distribution manifest. Use Git for Windows with
`C:\Program Files\Git\bin` and `C:\Program Files\Git\usr\bin` on the test PATH.

For targeted upstream tests, use an isolated home, disable telemetry and
remove provider credentials from the test process. Run these from the
respective package directories in the patched checkout:

```powershell
# packages/agent-core
corepack pnpm exec vitest --run test/tool-lifecycle.test.ts test/agent-loop.test.ts
# packages/coding-agent
corepack pnpm exec vitest --run test/desktop-startup.test.ts src/step/mcp-startup.test.ts `
  test/goal-recovery.test.ts test/step-schedule.test.ts test/suite/goal-skill-kickoff.test.ts `
  test/suite/regressions/goal-clear-abort.test.ts test/step-permissions.test.ts `
  test/suite/repeat-guard-stop.test.ts test/suite/tool-search-session.test.ts `
  test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts `
  test/step-extension.test.ts test/suite/agent-session-prompt.test.ts
```

### Windows Resident

Use a fresh PowerShell process in `Desktop` with `$source` as above. Set
`$evidence` to a new absolute directory outside either checkout. The helper
build uses the Windows x64 .NET Framework compiler. Run each scenario in
a new directory; the crash test terminates its own isolated host.

```powershell
New-Item -ItemType Directory -Path $evidence
$env:DFSC_RESIDENT_JOB_TEST_HELPER = Join-Path $evidence windows-resident-job.exe
node --input-type=module -e "import {buildWindowsResidentJob} from './scripts/build-windows-resident-job.mjs'; console.log(await buildWindowsResidentJob(process.env.DFSC_RESIDENT_JOB_TEST_HELPER))"
$bundle = Join-Path $source packages/coding-agent/dist/bundle/step.js
$verify = './scripts/verify-resident-step-executor.mjs'
node $verify $bundle $env:DFSC_RESIDENT_JOB_TEST_HELPER "$evidence/resident"
node $verify $bundle $env:DFSC_RESIDENT_JOB_TEST_HELPER "$evidence/crash" --host-crash
node $verify $bundle $env:DFSC_RESIDENT_JOB_TEST_HELPER "$evidence/load" --native-lifecycle
node $verify $bundle $env:DFSC_RESIDENT_JOB_TEST_HELPER "$evidence/children" --resident-subagents
# Set DFSC_VERIFY_V018_BUNDLE to the absolute path of an unchanged, trusted
# packaged v018 Resident step/dist/bundle/step.js. Only fixtures are opened.
node $verify $bundle $env:DFSC_RESIDENT_JOB_TEST_HELPER "$evidence/images" --session-images

# Keep the trust fixtures outside any ancestor containing user skills.
Get-ChildItem Env: | Where-Object Name -match '^(STEP|OPENAI|ANTHROPIC|GOOGLE|GEMINI|AZURE)' | Remove-Item
$env:STEPCODE_DISABLE_TELEMETRY = '1'
$env:GIT_CONFIG_NOSYSTEM = '1'
$env:HOME = $env:USERPROFILE = $env:TEMP = $env:TMP = $env:TMPDIR = (New-Item -ItemType Directory "$evidence/home").FullName
Push-Location "$source/apps/cli"
corepack pnpm exec vitest --run test/package-command-paths.test.ts
Pop-Location
Push-Location "$source/packages/coding-agent"
corepack pnpm exec vitest --run test/resident-processes.test.ts `
  test/resident-job-reservation.test.ts test/resident-history-restore.test.ts `
  test/resident-desktop-hooks.test.ts test/rpc-jsonl.test.ts `
  test/rpc-prompt-response-semantics.test.ts test/process-registry.test.ts `
  test/session-process-release.test.ts test/step-runtime-context.test.ts `
  test/find-fallback.test.ts test/grep-fallback.test.ts test/shell-discovery.test.ts `
  test/desktop-startup.test.ts src/step/mcp-startup.test.ts src/step/mcp-pool.test.ts `
  test/step-extension.test.ts
# Layer 5, including overlapping Resident, permission and Goal regressions.
corepack pnpm exec vitest --run --maxWorkers=6 test/subagent- test/step-subagent `
  test/desktop-subagent- test/plugin-role- test/delegated-tool-hooks.test.ts `
  test/resident-subagent-hooks.test.ts test/workflow- `
  test/suite/regressions/8261-subagent-project-trust.test.ts `
  test/suite/regressions/subagent-lane-progress-backlog.test.ts `
  test/resident-processes.test.ts test/resident-job-reservation.test.ts `
  test/resident-history-restore.test.ts test/resident-desktop-hooks.test.ts `
  test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts `
  test/desktop-startup.test.ts src/step/mcp-startup.test.ts src/step/mcp-pool.test.ts `
  test/step-extension.test.ts test/step-permissions.test.ts test/step-schedule.test.ts `
  test/suite/regressions/goal-clear-abort.test.ts
# Layer 6
corepack pnpm exec vitest --run --maxWorkers=4 test/step-cron.test.ts `
  test/suite/cron-execution.test.ts test/desktop-tasks.test.ts `
  test/desktop-background-replies.test.ts test/background-command-lifecycle.test.ts `
  test/process-registry.test.ts test/step-background-completion.test.ts `
  test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts `
  test/resident-processes.test.ts test/desktop-startup.test.ts test/step-extension.test.ts `
  test/resident-job-reservation.test.ts test/session-process-release.test.ts `
  test/step-usage-lifecycle.test.ts
# Layer 7
corepack pnpm exec vitest --run --maxWorkers=4 test/desktop-extension-ui-cancellation.test.ts `
  test/step-plan-extension.test.ts test/extension-plan-review-surface.test.ts `
  test/step-plan-state.test.ts test/suite/plan-barrier.test.ts test/suite/plan-approval-gate.test.ts `
  test/suite/plan-storage.test.ts test/plan-handoff.test.ts test/completion-check.test.ts `
  test/prompt-templates.test.ts test/desktop-startup.test.ts test/suite/agent-session-prompt.test.ts `
  test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts test/step-extension.test.ts `
  test/suite/repeat-guard-stop.test.ts
# Layer 8
corepack pnpm exec vitest --run --maxWorkers=4 test/session-import.test.ts test/session-manager/ `
  test/step-session-wrapper.test.ts test/image-attachments.test.ts test/image-attachment-bounds.test.ts `
  test/image-offload.test.ts test/session-export- test/resident-history-restore.test.ts `
  test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts test/desktop-storage.test.ts
# Layer 9
corepack pnpm exec vitest --run --maxWorkers=4 test/step-usage.test.ts test/step-usage-lifecycle.test.ts `
  test/sdk-usage-provenance.test.ts test/step-usage-telemetry.test.ts `
  test/suite/regressions/8328-zero-usage-auto-compaction.test.ts test/suite/regressions/7911-json-stream-usage.test.ts `
  test/session-import.test.ts test/session-manager/ test/step-session-wrapper.test.ts `
  test/resident-history-restore.test.ts test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts `
  test/desktop-storage.test.ts
# Layer 10
corepack pnpm exec vitest --run --maxWorkers=3 test/max-thinking.test.ts test/compaction-thinking-level.test.ts `
  test/model-resolver.test.ts test/step-provider.test.ts test/step-thinking-preferences.test.ts `
  test/stepcode-config.test.ts test/rpc-jsonl.test.ts test/rpc-prompt-response-semantics.test.ts `
  test/suite/agent-session-model-extension.test.ts
Pop-Location
Push-Location "$source/packages/providers"
corepack pnpm exec vitest --run --maxWorkers=3 test/dialect-provider-registry.test.ts test/faux-provider.test.ts `
  test/max-thinking.test.ts test/reasoning-options.test.ts test/openrouter-reasoning-options.test.ts `
  test/openai-completions-raw-stop-reason.test.ts test/openai-completions-reasoning-details.test.ts `
  test/openai-completions-prompt-cache.test.ts test/openai-completions-thinking-token-budget.test.ts `
  test/openai-responses-compat.test.ts test/google-thinking-level-map.test.ts test/google-raw-stop-reason.test.ts `
  test/anthropic-force-adaptive-thinking.test.ts
Pop-Location
Push-Location "$source/packages/agent-core"
corepack pnpm exec vitest --run test/agent.test.ts
Pop-Location
Push-Location "$source/apps/cli"
corepack pnpm exec vitest --run test/tui-acceptance-snapshot.test.ts test/thinking-default-marker.test.ts
Pop-Location
```

## Evidence and limits

Windows x64, 2026-12-22, DFSC base `5a171ce6`:

- Offline build in a path containing spaces; upstream `check` and Desktop
  typecheck. Clean replay, unchanged Git index and untracked-file refusal.
- Foundation-only upstream: `step-login-status` and `step-permissions` (71),
  `migrations` (12), `step-login-refresh` (10), `check-pipeline` (3).
  Windows fixtures check native absolute paths, the actual temp directory
  and escape through a junction. Migration uses the native basename.
- Session and startup regression: 58 agent-core tests passed; 346 coding-agent
  tests passed and one Windows exclusion. This overlaps the foundation tests.
  Auto-resume retains extension provenance after JSONL replay; ordinary user
  text identical to a continuation remains a user message.
- Resident regression: 26 CLI tests passed; 228 coding-agent tests passed
  and one skipped across 16 files. Counts overlap earlier layers.
- Layer 5: 986 coding-agent tests passed, 10 skipped across 63 files;
  26 CLI tests passed. These include previous regression suites. A model-only
  role leaves effort unset. Wrong inherited providers and explicit effort
  mismatches prevent sending the prompt. Goal pause stops its background
  lanes without cancelling an unrelated lane in the same session.
- Dedicated child source probe with synthetic credentials: the child consumes
  its in-memory snapshot and removes the payload. The parent session broker
  is not inherited. Rebinding the credential path prevents handoff.
- Resident Subagent: 11 assertions including scoped Ask, missing approval
  surface, late revocation, private history, sibling isolation, parent clear,
  and no replay after losing a provider receipt. Three fixture processes exited.
- QuickJS Workflow with two concurrent Resident parents: only the originating
  session can approve a write. A lane without an approval surface cannot write.
  A Hook amendment outside the writable directory is denied before execution.
- Desktop: `auth-vault`, `credential-persistence`, `permission-status`,
  `runtime`, `desktop-hook-bridge`, `extension-ui-cancellation`,
  `pending-messages`, `session-summary`, `runtime-startup`, `resident-runtime`:
  135 passed and two POSIX-only skips. Includes Full Access
  acknowledgment, explicit tool overrides, session restore and stop/restart.
- Additional fixture probes: both regions, Plan and API key, UID and
  validity (200/401/403/503), Passport refresh route and redirect policy,
  invalid projection rejection, logout and sentinel files. Desktop maps
  `credentialConfigured` with a fallback to the old `loggedIn` field; this
  run did not rebuild the old runtime.
- One RPC process at a time: Ask deny/allow, explicit Approve for Me,
  restored session writing to the overridden workspace, bare and explicitly
  configured stdio MCP servers and their descendants. All model responses
  and account exchanges are local fixtures; no live sign-in acceptance.
- Native Hooks using a loopback SSE provider and real files: prompt veto,
  final-path amendment, escape rejection, denial at confirmation and commit,
  separate `then_run` and direct command veto, abort with late responses,
  and policy changes invalidating a grant even after switching back to Ask.
  A denied queue item returns its own receipt without dropping its sibling.
  CLM rejects a real sibling-branch revision. Remote prompts use the restored
  workspace. A local Goal can ask; a remote Goal cannot reuse its token.
- `--toolsearch-mode local` with startup and Hooks enabled: a model-issued
  `DeferredToolCall` for `cron_list` is intercepted as `cron_list`. This tests
  target resolution, not Cron execution. Startup rejects premature requests
  and stale bindings. Separate slow, missing and timed-out stdio fixtures
  exercise non-blocking binding, receipt replay and cross-epoch cleanup gates.
- Desktop `ResidentRuntime` with the staged CLI and built-in extensions:
  concurrent sessions use distinct policies and broker tokens. Both invoke
  `desktop_sessions`; neither sees peer data or an unavailable `search_web`
  when Desktop owns search routing. Rebinding is rejected. Stopping A leaves
  B able to complete another turn.
- Native Windows, same and different projects: overlapping model streams,
  crossed and late approvals, private stdio MCP, per-session plugin reload,
  restart, duplicate writers, keeper loss and open/EOF races. `/mcp` now
  reads the active session manager instead of reporting another session's
  servers. All 25 observed fixture processes accounted for.
- Forced host exit: both Jobs retired and all four identified descendants
  exited. All six observed fixture processes were accounted for across the
  scenario. Recovery rejected a stale approval, did not replay an action with
  unknown completion and accepted a fresh explicit turn.
- Native lifecycle: 500 opens and closes in batches of 1, 5, 10 and 20.
  All 502 observed processes (including two observer controls) confirmed
  exited. The four native reports matched on Node, helper, verifier and
  bundle hashes for layer 5; `stepBundleTreeSha256` was
  `ba793b70d0d6f805152e0232161e8a91c6b505aaf98517781790a7fc395842b9`.

### Layer 6

Clean replay through delegation and through all six layers, full apply and
source verification passed. The final tree is `f0e4ae8846c9c6db6866b8fcd0ae85049119de4c`.
The offline build, upstream `check`, Desktop typecheck and child credential
probe passed. Targeted upstream: 238 passed in 15 files. Desktop default
verifier: 135 passed, two POSIX skips. Counts overlap earlier runs.

- `--tasks`: 134 Cron and task checks, three background RPC tests and five
  Windows resource scenarios. The task verifier rejects skips and cancellations.
  Fixtures use local model responses, isolated profiles and real JSONL workers.
- Durable Cron requires a trusted project, the session ID and the saved file.
  Recovery verifies the reviewed revision set and rejects repeated approval.
  Legacy unbound and old paused rows stay parked. An untrusted project may use
  temporary tasks without changing the durable file. An exact one-shot fired
  once across recovery, settlement and a subsequent clean reopen. This does
  not prove exactly-once delivery across a crash during persistence.
- A transient branch reader neither appends usage discovery to the original
  conversation nor runs a second scheduler for it. Background work stays with
  its owner across navigation and fork. The upstream exit notice is verified
  against the original PID and log receipt separately from command startup.
- Resident and dedicated CLI workers report live CPU, memory and ports.
  In both modes, stopping one of three listening processes leaves its
  same-session sibling and a second session's service on their original ports.
  A stale task cannot stop the new owner of a reused port. Without verified
  Job support the fixture gets lifecycle logs only. Separate CLI host and
  keeper loss checks verify the command process exits.
- Three native reports (Resident, forced host loss, Resident Subagent) match
  on Node, Job helper, verifier and bundle. All 25, 6 and 3 observed fixture
  processes respectively were accounted for. `stepBundleTreeSha256`:
  `dff93fb8f069786ed8a8ea39a6c1a0f3e62e8c48291979815892b86a8501766a`.
  The 500-cycle report above belongs to layer 5, not this build.

### Layer 7

Clean replay through tasks and the full chain, apply and working-file
verification produced `e7129eee8dba0a8e2b92adbbc13fec9279a034ec` without
staging files. Offline build, upstream `check`, Desktop typecheck, child
credential and questionnaire probes passed. The coding-agent selection
passed 420 tests across 16 files. CLI package command paths passed 26 tests.
The default verifier passed 135 tests with two POSIX skips. `--tasks`
passed 134 contracts, three background RPC and five resource scenarios.
Counts overlap previous suites.

- `--interactions`: 55 Desktop tests, plus dedicated RPC and two Desktop
  Resident sessions against a loopback provider. The Desktop parsers decoded
  the real tool call ID and full plan. Cancel emitted one matching frame;
  stale and cross-session answers could not settle a new dialog. The dedicated
  Ask permission for `exit_plan_mode` did not itself approve the plan.
  Upstream tests cover changed content, path, missing file, branch change,
  abort, feedback and dismissal. The native pending barrier remains in force.
- A Resident review issued one additional request, with a distinct unattended
  Hook origin. Startup changes, plugin reload and history recovery were
  refused while the peer remained idle. A real AgentSession test consumed a
  legacy startup receipt, admitted the follow-up separately and rejected
  reuse. Failure, abort, task stop, active Goal and detach cases are covered.
- The dedicated tests verified transient tool-free BTW streaming and separate
  cancellation, persisted review provenance and template display through
  queue delivery and reopen. The model sees expanded text, not `desktopInput`.
  Controller-only tests import the checkout's compiled module after a byte
  comparison with the staged module. RPC tests execute the staged bundle.
- Resident, forced host loss and Resident Subagent reports agree on their
  source hashes. All 25, 6 and 3 observed fixture processes respectively
  were accounted for. `stepBundleTreeSha256`:
  `2db7b59d908717f9e0b2862cf36f91ea25be29111c1b2900e3d97988d3be7170`.
  The 500-cycle test was not repeated for this layer.

### Layer 8

Clean replay through interactions and the full chain, apply and working-file
verification produced `f79781e4a3d807e74ca2ad04a642cde6d05d1681` without
staging files. Offline build, upstream `check`, Desktop typecheck, credential
and questionnaire probes passed. The coding-agent selection passed 215 tests
in 21 files. Default: 135 passed, two POSIX skips. Interactions: 55 passed.
Tasks: 134 contracts, three background RPC and five resource scenarios.
Counts overlap. These tests use local fixtures, not a live account.

- `--storage`: 54 Desktop tests and staged bundle probes. A separate importer
  exited immediately after publication but before the journal recorded the
  result. Desktop saw `interrupted`, did not replay, and skipped the matching
  snapshot on explicit retry. Source, attachment and copy bytes were unchanged.
  A new source revision produced a separate import. Historical tool calls
  are inert, history does not set the active model or usage, and imported
  compactions do not supply a native transcript path or tool search metadata.
- The first prompt persists before a reply. Managed sessions keep inline
  images in memory and use the previous Desktop `dfsc_image_ref` format on
  disk, with a 64 MiB cumulative encoded reference budget. Selected forks
  and clones use new scopes. The packaged `d627c7b3` preview created a
  fixture, this candidate reopened it without rewriting and appended a new
  image, and the preview read both. CLI `attachment` references are a
  different format: Desktop refuses them, including mixed inline blocks.
  Ordinary Step CLI sessions still use the native store.
- `--session-images`: Resident restart and loopback image request passed.
  Missing, corrupt, redirected or cross-project references failed closed.
  Export did not replace existing files. Explicit import into a different
  project and v018 replay of a separate inline copy passed. All four fixture
  processes were accounted for. `stepBundleTreeSha256`:
  `031ae8d20ad3a86c03bc81212abed5b185c31fd30a43c1a1578062773261e03e`.
  The unchanged packaged v018 Resident CLI was based on `5309624e`, SHA-256
  `ace78d46809da661a7f929fc182b87255b5148d3914558e2df6e3be7b7949b44`.
  Its manifest differs from the checkout's combined v018 and Resident source
  hashes in session-manager, desktop-role-models and rpc-adapter. This is
  evidence for that specific old package, not every v018 build.

Desktop Move uses a cwd override, not a new file. Text and legacy inline
histories remain inline after a move, including the first new image. Scoped
references cannot be reinterpreted in the new project. For a verified
transport copy, use `../public-e1f1f19/export-inline-images.mjs` with the
**new** absolute bundle directory, managed session root, source JSONL,
original project, session ID and an unused absolute output path, in that
order. This exports the full v3 tree up to 64 MiB. Reviewed native import
projects the active branch only. Do not point a legacy runtime at the
original managed profile.

### Layer 9

Clean replay through storage and the full chain, apply and verification produced
`4072e49f678304cd14260ccbe7eaef72ccebd888`. Offline build, upstream `check`,
Desktop typecheck, child credential and questionnaire probes passed. The
coding-agent selection passed 231 tests in 21 files. Windows junction and
concurrent scans passed; the file symlink test skipped on `EPERM`. Default:
135 passed, two POSIX skips. Interactions: 55. Storage: 54 plus isolated
import and branch probes. Tasks: 134 contracts, three background RPC and
five resource scenarios. Counts overlap. Layer 8 packaged image evidence
was not repeated on this tree.

`--usage` declares `desktop-usage-ledger` and `desktop-usage-recency` only
in its temporary manifest. It passed 45 Desktop tests and these probes:

- Local SSE responses yielded 139 tokens on Resident A, 239 on Resident B
  and 339 on the dedicated process. Across
  two admin readers, 600 uncached input + 27 output + 60 cache reads + 30
  writes = 717, with no second addition for reasoning. Project results
  contained no model samples or other sessions' totals.
- Managed writes precede transcript persistence. A blocked transcript append
  rolled back in memory but retained measured tokens from an aborted response.
  A child with only the header marker added tokens but no chat. Reopening
  did not duplicate either record. Pending facts and delayed summary labels
  recovered after SQLite became available. A partial temporary file reports
  limited coverage; it is not a committed fact.
- Migration over 25,001 entries, concurrent writers, imports, forks and
  continuations passed. A separate history fixture gave identical official
  and custom totals on migration, cold/warm native scans and scoped reads.
  Projection 2 invalidates import-blind caches. The 25,000-record budget
  prioritizes recent files and restores older coverage when they disappear;
  it does not remove the 10,000-file cap or reverse a single file's records.
- `step` and `step-api` classify official tokens. A `step-api` response
  cannot borrow a Plan estimate. Estimation uses the captured account and
  rules, not current login applied to historical tokens. Simulated Plan and
  API profiles, regions, sidecar restarts and identical simultaneous replies
  in separate sessions passed. No real account, charge or invoice was tested.

### Layer 10

Clean prefix check through usage and full check, apply and verify reproduced
`a5f320fc5fa72becd2f4d15a2383e9dc5e02523c` without staging. Upstream `check`,
offline build, Desktop typecheck, child auth and questionnaire probes passed.
Targeted upstream results: providers 132, coding-agent 169, agent-core 31
and CLI 28. A wider agent-core run was **not green** (592 passed, one skip,
nine failures). Re-running the five affected harness files reproduced six
symlink permission failures, two Git Bash vs Windows cwd assertions and one
unquoted preload path containing spaces. No harness assertions were disabled.

`--models` declares `desktop-ultra-effort` and `desktop-gemini-api` only in
its temporary manifest. Desktop tests: 63 passed. The three transport fixtures
also passed against an existing v018 provider build. The model RPC processes
block socket connects and hold the fetch fixture across undici installation.
A plain preload assignment alone can be overwritten by CLI startup.

- The Desktop Gemini preset and two synthetic models exercise projected
  `models.json`, memory-only fixture credentials and the built CLI over RPC.
  Cycling from `max` selected `ultra` and emitted the custom wire value.
  Switching to a model without it clamped a requested `ultra` to `max`.
  Numeric budgets cap at `high`. Neither UltraCode nor native Google API
  selection changes. No real model capability or billing was verified.
- A signed `read_file` finished with raw `stop`, executed once, and replayed
  its signature and result immediately and after restarting the process.
  A different model retained the result but not the signature. The direct
  transport cases include another provider, a lookalike host, parallel calls
  with null indices and a long-cache request. Split arguments, late signature,
  length, filtering and missing finish reasons are covered upstream.
- Two usage-only tails yielded 16 input + 16 output + 4 cache reads + 2
  writes = 38 tokens. Reasoning is already included in output.
- Regression runs on this tree: default 135 passed with two POSIX skips,
  interactions 55, storage 54, usage 45 plus the 717-token ledger probe,
  tasks 134 plus three RPC and five resource scenarios. Counts overlap.

### Layer 11

Clean prefix check through models and full check, apply and verify reproduced
`390c0d972378834e09656c9c2b1ee0fd71ae6bc2` without staging. Upstream `check`,
offline build, Desktop typecheck, child auth and questionnaire probes passed.
From `packages/coding-agent`, the targeted run passed 228 tests in 15 files:

```powershell
corepack pnpm exec vitest --run --maxWorkers=3 test/step-search-web.test.ts `
  test/step-search-chain.test.ts test/step-search-config.test.ts test/step-search-transport.test.ts `
  test/step-search-scenarios.test.ts test/step-tool-profile.test.ts test/extensions-tool-catalog.test.ts `
  test/resident-desktop-hooks.test.ts test/desktop-extension-ui-cancellation.test.ts `
  test/rpc-prompt-response-semantics.test.ts test/rpc-jsonl.test.ts test/tool-search.test.ts `
  test/suite/tool-search-session.test.ts test/suite/tool-search-mcp-session.test.ts test/subagent-child-env.test.ts
```

`--web` advertises `desktop-web-search` and `desktop-web-takeover` only in
the temporary runtime. It exercises the built bundles, not a daily profile.

- The routing marker already suppresses standalone search in layer 4 and
  propagates to child processes in layer 5. Only the bundled broker may
  register `search_web` under this marker. This is a name reservation, not
  an extension sandbox. A same-basename extension kept its unrelated tool.
  Local progressive mode discovered search, executed it, rejected a stale
  deferred call after disabling search, and recovered on re-enable. Missing
  credentials and both child markers hid the tool even with a ready flag.
- The private Step adapter uses the supplied endpoint and credential without
  the standalone provider chain. Loopback MCP covered success, 401, 307,
  429 with and without fallback, 504, quota in a tool error, 503 and cancel.
  The optional stream's 405 must not mask a tool failure. Fallback used a
  mock provider. A separate successful query also passed against the existing
  `5309624e` build; that is not a declaration of identical failure semantics.
- Two resident lanes searched concurrently. A peer token failed, stopping
  the owner cancelled only its turn, and the peer finished. Both dedicated
  and resident takeover tests passed, including queued messages, stale and
  duplicate stops, answering and cancelling clarification. Desktop Web,
  TLS, routing and browser policy tests passed 96 cases. The listener was
  loopback only. No physical phone, LAN, live search service, real account
  or Electron UI was exercised.
- Regression runs on this tree: default 135 passed with two POSIX skips,
  interactions 55 passed. Counts overlap.

### Layer 12

Clean `--check --through-web`, full check, apply and verify reproduced
`696fa3dc1c9bd5d112f18e4a4798dbe0c1372619` with an unchanged real index.
Upstream `check`, offline build and Desktop typecheck passed. The default
regression passed 135 tests with two POSIX skips; interactions passed 55.
The recovery probe below also passed again. From `packages/coding-agent`
with an isolated home and no provider credentials, 14 files passed (259 tests,
four skips). Two Windows fixture corrections use the platform path separator
and a basename for the plugin ID; the project trust assertions are unchanged.

```powershell
corepack pnpm exec vitest --run --maxWorkers=3 test/desktop-plugin-installation.test.ts `
  test/desktop-plugin-host.test.ts test/step-plugins.test.ts test/step-plugin-discovery-replacement.test.ts `
  test/step-plugin-state.test.ts test/desktop-startup.test.ts test/plugin-role-authority.test.ts `
  test/suite/tool-search-mcp-session.test.ts src/step/mcp-startup.test.ts src/step/mcp-catalog.test.ts `
  src/step/mcp-pool.test.ts src/step/mcp-shared.test.ts test/step-mcp-remote-tool.test.ts `
  test/resident-desktop-hooks.test.ts
```

## Cross-version checks

Run each command separately from `Desktop` after the build above. Supply a
trusted, staged Windows x64 **v018** runtime, not a daily installation or the
resident overlay. Put the source checkout under an isolated build directory
outside any user home or project with inherited skills. These probes create
temporary profiles next to the checkout, not under the system temp directory.

```powershell
$env:DFSC_VERIFY_V018_RUNTIME = 'D:\isolated-builds\staged-v018\runtime'
node --import tsx "$candidate/verify.mjs" $source --upgrade
# Independent plugin control, live stdio replacement and Desktop tests.
node --import tsx "$candidate/verify.mjs" $source --contracts
```

Both probes compare the old manifest with the v018 commit, upstream commits,
42 patch IDs and 127 source hashes. They check the platform, Node version
and Node executable digests, and print CLI and SDK digests for comparison.
This does not authenticate the supplied bundles. The two staged v018 copies
used here had identical CLI and SDK hashes, not two different release versions.

### Runtime recovery: passed

`--upgrade` runs real dedicated CLI and admin processes with synthetic data
and a loopback model. It seeds a branched v3 history and paused durable Cron
job in v018, closes the processes, then freezes the entire fixture including
user data and project-local `.stepcode`. The reference bytes are taken **after**
v018 initialization; v018 itself changes `retry.enabled` on first startup.

1. Open a verified copy with the candidate, continue with an image and save
   the upgraded copy separately.
2. Restore another verified copy of the frozen fixture at the same absolute
   paths (Cron ownership depends on them). Open only this copy with v018.
3. Reopen the saved candidate copy and verify both assistant replies and
   images. The candidate-only turn must be searchable only on that copy.

Checks cover the active branch, exclusion of its sibling, the original JSONL
prefix, inline images and new `dfsc_image_ref` storage, compaction settings,
Cron ownership and rejection of the wrong session. Cold opens may append
only linked capability records and known built-in skill discoveries. Cron,
preferences, trust, config and model files stay byte-identical. The frozen
backup and the candidate copy during rollback are checked by file digest.
There were two model calls, neither on cold reopen. This is backup recovery,
**not** a downgrade that lets v018 write candidate data.

### Plugin bridge: focused checks passed

`--contracts` assigns every v018 patch ID exactly once. All 42 now have a
candidate layer responsible for them; this is not 42 independent passes. The Windows
resident overlay and Darwin additions are separate. The old CI fixture has
no separate ID. Three plugin IDs account for the four original differences:

| v018 ID | Probe | v018 and layer 12 | Layer 11 |
| --- | --- | --- | --- |
| `desktop-plugin-management` | SDK `readStepPluginManifest` export | Present | Missing |
| `desktop-plugin-management` | Uninstall a new empty `agent-team` directory without a receipt | Blocked | Removed |
| `desktop-plugin-host-launch` | `desktop_plugin_host list` after discovery | Empty inventory | Unknown command |
| `desktop-plugin-mcp-reload` | `desktop_plugin_reload inspect` for a missing plugin | `absent` | Rejected as non-resident |

The gate exits nonzero on a mismatch. Its disposable candidate runtime
advertises the three plugin IDs. Results include 166 Desktop tests, no skips:

- Both SDKs installed and read two local versions in separate staging
  directories, then removed each. The Desktop management test passes a
  matching removal identity after revocation to the built candidate SDK.
  Upstream tests exercise protected state, stale identities and tampering.
  The guard runs before the upstream staging rename. A cleanup error must
  reach Desktop, not discard its removing receipt. Physical locked-file
  recovery and a real community update were not tested.
- The dedicated CLI launched the SDK example through the Desktop broker
  under legacy and asynchronous startup. A mock provider handled a local
  call, invalidation rejected stale access, and failed startup did not echo
  launch data into events or history. A worker without native opt-in kept
  ordinary MCP behavior. Resident `/plugin` is read-only.
- A separate private stdio fixture changed its launch arguments and PID.
  The previous process exited. A wrong session, different root and newly
  added sidecar could not reload it. A hosted plugin needs a dedicated
  restart, not an ordinary reload. These checks do not establish HTTP
  retirement under network faults, Electron UI or live provider behavior.

## Windows background evaluation package

The shared patch applier accepts **this manifest**, not a single layer:
`node scripts/apply-step-code-desktop-patch.mjs $source patches/public-ed1d6c0/manifest.json`
is an alternative to `replay.mjs --apply` on the clean detached checkout.
Full replay compares `sources.json` to the Git blob IDs before and after
the twelve layers (144 modified, 59 added). Only when reviewing a new
patch set, regenerate it with `replay.mjs $clean --check --write-sources`.
The real index must stay clean. Staging verifies the replay before and
after the upstream offline workspace build.

Start in `Desktop/` after installing the frozen dependencies as above.
Use a disposable shell, Windows x64, Node 24.16.0 with npm and Git Bash on
PATH. Set `$runtime` and `$output` to **new** absolute sibling directories
outside both source trees on the approved build drive. Set `$previous` to
the trusted staged v018 runtime used by `--upgrade`. No account is needed.

```powershell
$env:DESKTOP_RUNTIME_BASELINE = 'public-ed1d6c0'
$env:DESKTOP_VERIFY_RUNTIME = $runtime
$env:DFSC_VERIFY_V018_RUNTIME = $previous
node scripts/stage-runtime.mjs $source $runtime
node scripts/build.mjs
node scripts/package-verification.mjs $output --dir --runtime-evaluation
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output
node --import tsx ../patches/public-ed1d6c0/verify-package.mjs $output --regression
```

`evaluationPatchIds` explicitly selects the protocols used for this test.
It does not inherit the v018 inventory or declare shipping parity.
The isolated package has no update feed, installer or daily authorization.
Its main process checks the staged manifest digest and requires background
acceptance with a separate profile. Never redirect a daily shortcut to it.
`source-receipt.json` records local inputs including uncommitted changes;
`package-integrity.json` covers the EXE, ASAR, bundle and full Runtime tree.

`acceptance-*/acceptance.json` is written only after checking the packaged
bytes again. The probes cover real image, usage and SQLite workers, offline
Lark adapter exports and deduplication, and the CLI/admin frozen-profile
round trip described above. They also exercise two hidden Electron launches,
second-instance handling and restart/quit with two live process trees.
Dedicated mode uses separate CLI processes. Resident mode uses a profile
with the initial plugin marker already present and StepPage disabled:
unprovisioned profiles require a dedicated CLI. The test checks a shared
host PID and separate native Jobs; a fallback cannot pass as Resident.
These are loopback fixtures, not real account or installer upgrade results.

### Packaged regression

`--regression` runs the 13 checks in `verify-regression.mjs` in order, with
separate profiles, working directories and synthetic providers. To diagnose
a failure, append check names, for example `--regression plugin-reload-electron`.
Each `regression-*/report.json` binds results to the EXE, runtime and test
script digests. Subsets do not report full completion. The controller checks
EXE, ASAR and runtime bytes before and after the run.

The Windows x64 evaluation of `f15ee49f` used separate batches on the same
unpacked package, including a full plugin reload rerun after a hidden-window
screenshot timeout. It covered tasks, Cron transcripts, session branching,
attachments, import, large-history continuation, question and plan drawers,
plugin authorization, settings, reload, cold startup and profile lifecycle.
It reproduced and fixed the following differences:

- An import retry with a new destination now recognizes an intact previous
  import, retaining its original directory and subsequent conversation.
- The Desktop `/init` rewrite also applies to the native undo record; neither
  history nor search may retain the internal project instructions template.
- Dedicated MCP reload waits for calls bound to the selected plugin, including
  calls awaiting permission. Unrelated model streaming no longer blocks it.
  Resident streaming restrictions and hosted-plugin restart requirements remain.

For the Desktop protocol tests, set `DFSC_TEST_PUBLIC_EVALUATION=1` only in
an isolated test process with this candidate staged as `runtime`. The helper
checks the commit, tree, patch hashes and IDs. The v018 control runs without
that flag. The public runtime uses a 0.9 compaction trigger, a single warm
summary in the large-result scenario and an elapsed-time retry budget.
The attempt-count test explicitly selects count-based retries.

### Catalog compatibility

The `f15ee49f` protocol follow-up passed 42 of 44 files. The two failures
were a stale staging tree assertion and two catalog checks. The native
plugin skeleton file passed 21 tests in 322 seconds with the whole-file
timeout disabled for diagnosis. This is **not** a pass under the 300-second
CI limit. Do not combine files from different packages into one CI result.

The `ae5bfddb` replay fixes the catalog path:

- Desktop passes its path-checked, read-only configuration to installed
  plugin and skill discovery. An absent file means empty settings, not an
  instruction to create global config and editor schemas. Existing plugin
  enablement rules still apply.
- Desktop materializes the same per-plugin refresh marker in the built-in
  market that native installation writes. An install by reviewed reference
  checks the whole package, including this marker. Fresh installation
  regenerates the marker from embedded files rather than trusting a copied
  list of stale paths. The normal CLI marketplace format is unchanged.
- StepPage identification requires the unique complete copy, including
  `skills/steppage-site/SKILL.md`, and the preinstallation record. Modifying
  the skill, marker or manifest invalidates identification. Preinstallation
  does not confer a Desktop receipt or permission to overwrite a conflict.

On Windows x64 the 14 upstream plugin/MCP files above passed 260 tests with
four skips. `--contracts` passed 166 tests. The packaged core checks passed,
including dedicated and Resident restart, frozen-profile recovery and two
background launches. Six selected catalog cases also passed against a
separate v018 SDK copy with the updated Desktop management helper.
All 13 packaged regression checks passed in one `--regression` run on
`ae5bfddb`, with EXE, ASAR and runtime digests checked before and after.
The separate core run observed no visible or foreground test windows in
658 samples. Both runs used isolated fixtures, not a daily installation.

The fourth package's 44 selected Desktop protocol files passed 526 tests
with two platform skips (POSIX filename semantics and macOS StepPage).
This count replaces, rather than adds to, the original catalog run with a
full rerun after adding the marker and disabled-skill assertions. It also
replaces the skipped Windows process test with a successful isolated run:
set `DFSC_TEST_BACKGROUND_COMMAND_ENTRY` to the staged absolute
`step/dist/bundle/step.js` and `DFSC_TEST_BACKGROUND_NOTICES=1` for
`tests/background-command-runtime.test.ts`. The plugin skeleton diagnostic
passed 21 tests in 296 seconds, again without the whole-file deadline.
Neither this subset nor its timing establishes a full CI pass.

## Remaining boundaries

Resident delegation requires the owning parent and its live Hook scope.
Child Ask forwarding additionally requires an explicit local `subagentApproval`
binding. The verifier opts in for one lane; the normal Desktop caller does not
enable it. An unavailable approval surface cannot grant a confirmation.
Resident rejects plugin roles, a different working directory and explicit
child billing routes (including `null`). Use a dedicated process for these
cases. Plugin role fixtures do not qualify a real marketplace installation.
The verified MCP path uses
private connections, not reviewed sharing. OAuth, hosted sidecars and managed
StepPage installation require a dedicated process. Per-session reload does
not establish hosted plugin support or live provider rotation.

Remaining work includes full installed Desktop upgrade and rollback, native CLI
attachment conversion, graphical Move, foreground-only OS interactions,
live accounts, installer and macOS acceptance. ACP integration belongs to
the separate Baigong effort.
The existing public candidate workflow targets `public-e1f1f19`, not this
tree. The staging and selector path above is evaluation-only. Shipping
still requires a separately reviewed default pin, platform verification
and CI work. Do not register the candidate for shipping from these results.
