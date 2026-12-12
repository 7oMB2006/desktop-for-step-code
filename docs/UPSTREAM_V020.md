# Step Code 0.2.0 integration

## Source gate (2026-12-13)

DFSC `origin/main` was `f687cf2df2bb5e4cae342d24e985f17b32a83df6`, tree
`024657fd0571a1ae58e06be3b39550c7c87932e7`; the integration worktree was clean.
DFSC remains on `5309624e5deff3d8fee031f0853fe7e07bc68801` with v018 patches.

- StepFun's `https://static-openapi.stepfun.com/stepcode/0.2.0/manifest.json`
  and `latest.json` identified 0.2.0, generated `2026-12-12T02:49:23.991Z`.
  Both archives were downloaded and matched the official digests:
  Windows x64 `9e5777f4af7c4e1e83d1e5d6a2b21b69042ebbf8e40ad17abf6d610122b1e333`;
  macOS ARM64 `3d95435d38ba7a0651ddfdd3165025992430fcd8cc4add07ca537e2472d470e9`.
  They supply an executable, packaged dependencies, examples and docs, not
  the buildable workspace, workspace lockfile or release build recipe.
- `git ls-remote` for official Step-Code showed `e1f1f19b2c7196061e989a02bac79f3bef026e60`
  as `main`, with no 0.2.0 tag. The GitHub releases API returned an empty
  list; the commits API returned HTTP 422 for the reported release short
  SHA `a7eb56b8`, also absent from the local upstream object database.
  Nothing here authenticates public `main` as the release source.
- Intake requires an upstream-authenticated full commit/tree or source bundle
  associated with these published hashes, the lockfile and build scripts,
  native toolchain and assets, dependency registries and any release-only
  inputs. Confirm clean reproduction on both native runners before moving the
  pin. A binary protocol probe can inform tests but cannot satisfy this gate.

## Frozen controls

| Control | Identity and evidence |
| --- | --- |
| Windows x64 resident | DFSC 1.0.5 package built at PR #317 `3b955da91507f8f2fe7536b072e8fb2b5b78faa3`, exactly the same tree as the merge. Rechecked EXE `08a0933672af4eda00856891d2754ed6bd89dd2184026e15320f51af199bd664`, asar `866328cdd266eebd75d32c7ef7bab866b7828458649b7e2bf48c7e5b5811911c`, runtime manifest `71bdfd59fe82957432037521391ecc9372834d0c4c8d8d559101f202cdbe15ac`. |
| Windows package behavior | `verify-cold-submission-electron.mjs` with synthetic provider and fresh profile: 7 checks, 7 provider requests, 0 reported errors or page errors. Cold Enter/button click-to-model 75/95 ms and send-to-provider 1192/776 ms; warm 51/44 ms. These are individual scenario samples, not percentile gates. `verify-profile-lifecycle.mjs` also passed both modes and verified persisted synthetic state and exact profile cleanup. |
| Windows packaged runtime | `verify-resident-step-executor.mjs` ran with the #317 package's Node v24.16.0, Step bundle and Windows Job helper. Same- and different-project pairs passed overlapping prompt acknowledgments, scoped approvals, in-lane MCP reload, refusal without replacing a live process, independent close/reopen and peer survival. Keeper loss, concurrent-open rejection, host EOF and zero-active-process Job receipts passed. Raw `baseline-native-resident/result.json` SHA-256 `d41c946622c7cd5c35229ae7df92892882b2ad5beae79f7838c8ccc0a60dcbdb`. |
| macOS ARM64 dedicated | Actions run `48863780241`, attempt 4 (`3b955da9` PR head): one verified native candidate, all three source and package groups, and the final ARM64 gate passed. Candidate merge commit `939545e202712fa8716029f847df7137b7313b24` has the same tree as the frozen base. Promoted artifact ID `16578928631` has API digest `sha256:5986f841cb85aa1274b5e0724ea8b22df40569090c3401a051c1facb68c45602`. This is prior CI evidence, not a fresh macOS run or a resident control. |
| Synthetic data | `verify-migration-center.mjs` and `verify-session-attachments.mjs` passed against the exact old Windows package. Migration exercised explicit mapping, immutable sources, repeat import protection and relaunch. Attachments exercised legacy saved Base64, exact pasted bytes, stable selection, peer isolation, compaction, reconnect and cleanup. The old fixtures also cover explicit compaction values, saved history and branches, workspace/task association and Cron legacy migration. These are old-side controls, not a candidate export/import round trip or a rollback rehearsal. |

Historical Windows same-pin comparisons from the resident executor work are
separate from the current package smoke. Preserve their raw reports, including
the incomplete directory and Git attempts. Complete runs had 24 cold samples
per route and reported P95 click-to-native-ACK and process-tree P95 working set:

| Directory type | Dedicated/resident ACK (ms) | Dedicated/resident working set (MiB, rounded) |
| --- | ---: | ---: |
| Plain directory | 3362/672 | 1694/1079 |
| Git directory | 1620/773 | 1751/1083 |
| Linked worktree | 1819/983 | 1718/1152 |
| Linked worktree repeat | 1670/757 | 1711/1101 |

Final comparisons use identical synthetic accounts, service manifests, saved
histories, in-flight loads and serial alternating native package runs on the
same platform and machine. The current same-pin Windows harness is not a
cross-version or macOS harness. Carry forward its Windows cold target
(at least 30% better than the dedicated control) and compare the new Windows
candidate to the old resident control. Compare macOS to its old dedicated control.
For cold/warm native ACK and cold/warm visible saved history, a matched
platform control P95 may increase by at most `max(20 ms, 10%)`. Record first host
start and provider latency separately. For matched concurrency, P95 total
owned working set and CPU time must be at most 110% of the platform control;
an unexplained sustained upward trend, any retained lane/approval, orphan
process, duplicate execution, cross-owner access, or unproven cleanup fails.
Record machine, build and runtime hashes, reproducible scenario and raw
samples; incomplete or skipped comparisons are not successful measurements.

## Entry points and ownership

| Execution surface | Current v018 route | Migration invariant |
| --- | --- | --- |
| Desktop, MiniChat, remote new or resume, LAN takeover | Electron `SessionRuntimes` in `main.ts` and `session-runtimes.ts`, conditionally backed by `ResidentRuntime`. Legacy has its own `RpcProcess`. Remote events have a separate broker/channel. | Main owns one writer per canonical session/workspace, and the request stays bound to the initiating principal, permission generation and exact lane. Cold read/preview or a channel handoff does not create another writer. |
| Cron wake, management and recovery | `CronManagement`, `CronRecovery`, `CronSessionWake`, `CronWakeLaunches`; scoped Cron and recovery explicitly decline resident open. | Preserve schedule ownership, isolated environment, approval and touched session, including archived recovery. Acknowledgment loss is not evidence that a scheduled operation did not run. |
| Fork, clone and open-copy | `SessionRuntimes` currently bypasses `openBound` when branching; offline `session-import.ts` is separate. | Reserve one writer before opening a new branch, validate the source leaf/project, keep source history immutable and retain explicit branch permissions. Offline import may inspect data, but must not execute prompts. |
| Plugin, MCP, browser and SDK | `capability-service.ts`, upstream native MCP, managed host broker, plugin WebUI and Playwright helpers. Current fallback includes unsupported plugin/legacy BVR and incompatible engine environments. | Scope reuse to identical trust, verified installation/configuration/credential identity and revocation epoch. Do not give plugin processes, reader workers or renderer access to arbitrary execution IPC. WebUI server, browser and transport helpers are not automatically agent executors. |
| Background lanes and subagents | Upstream v018 background and subagent features, process containment and exact-turn RPC are integrated through patches; Desktop presents progress and approvals. | Propagate owner and invocation boundaries, independently stop one child, maintain exact turn/action provenance and disallow replay after an unknown result. Do not infer equivalent parent/child accounting from a title or PID. |
| Admin, history/search, import, Hook workers | Separate `admin`/capability RPC, session history readers and offline import; Hook workers have their own lifecycle. | Enumerate each permitted write. Keep parsers, scanners and configuration readers separate from model execution and prevent them from becoming alternate session writers. |

`ResidentRuntime.create` now claims its transport route before asynchronous
eligibility and before a dedicated launch. Only an explicit decline restores an
unclaimed route; a failed or cancelled open does not silently switch. Contract
tests exercise a stop during eligibility, independent pending-command rejection,
older frames on a reopened generation, and 500 synthetic lane lifecycles
at fan-out 1/5/10/20 with 200 alternating lane-to-peer round trips. These
exercise the Desktop transport, not a second platform, UI switching, actual
runtime/tool concurrency, crash replay or 24-hour soak.

On Windows, the source build and typecheck passed. The Desktop contract batch
passed 380 tests (2 native history cases skipped without a local stage); a
serial batch using the verified old package and its Node v24.16.0 passed all 8
native tests for compaction, Cron ownership, long-session settlement/cancellation
and LAN takeover. The first mixed native run lacked suite-specific runtime
paths and timed out on one cancellation case under parallel load. It is not a
pass; the serial packaged-runtime rerun used the explicit per-suite paths.
The final resident/mode subset passed all 14 cases after tightening fixture
cleanup, and local CI-policy tests passed 69 with 1 platform skip.

## Same-pin failure isolation

- Queue preparation, issued receipts and private rejections are tied to the
  attempt's session and transport. A lost acknowledgment, host loss or
  cancellation of an issued draft preserves it for manual review and keeps it
  out of both automatic FIFO and the generic Enter shortcut. The UI warns
  that a deliberate resend can duplicate execution. A never-issued draft
  remains distinguishable and can still be withdrawn.
- Local stop does `abort` then `clear_queue` on the captured transport,
  rechecking the worker/session identity after each reply before recovering
  drafts or marking an external task stopped. An edit with an ambiguous
  issued prompt cannot restore the previous leaf on either transport. A
  confirmed rejection can use the existing restore path only while the worker,
  stop revision and permission remain valid.
- The v018 authoritative user event still identifies input by content, not a
  durable attempt ID. This work rejects cross-generation receipts; it does
  not claim exact same-generation matching for identical inputs, nor
  exactly-once execution after an explicit resend.
- Windows build/typecheck and 439 source contracts passed across session
  runtimes, queues, cold submission, remote/external routing, resident
  lifecycle, permissions, import and attachment references. The native
  Electron `verify-send-queue.mjs` also passed against the changed Desktop
  source build with a copy of the old package runtime, once on each v018
  route. It checked real FIFO/steering, the manual resend warning, another
  successful run without replay, host/child termination, and local withdrawal
  after disconnect. The resident verifier requires a matching process owned
  by the isolated Electron fixture before injecting failure.
  Use `DESKTOP_VERIFY_CWD` for the staged source runtime and
  `DFSC_QUEUE_EVIDENCE` for a new evidence directory; the v018 Windows
  source preview selects resident via `DFSC_RESIDENT_EXECUTOR=1`.

## Saved-session admission and native isolation

- Cold desktop/MiniChat history navigation, Remote resume, Cron recovery and
  session relocation now supply the known session ID with the managed file.
  The resident open checks its existing correlated receipt; both routes
  verify the reported identity before the Desktop startup binding and opened
  hook. A failed, unconfirmed startup reserves both the requested ID and file
  until its transport retires. This does not change how the v018 CLI initially
  opens history or migrate the excluded executions.
- `verify-resident-session-isolation.mjs` drives real Electron IPC and the
  pinned Windows resident runtime with a loopback provider and separate
  projects. While B runs with `approve-for-me`, A still pauses in `ask`. A's
  approval sent to B is rejected; the real approval writes only in A. Stopping
  A with B selected disconnects only A's stream. B completes, neither
  provider history contains the peer's prompt, and there are exactly three
  provider requests. The verifier detects one unchanged owned resident host,
  rejects any dedicated worker and confirms host exit before profile removal.
- Windows source Electron and the frozen #317 unpacked candidate both passed
  the verifier. Under the local evidence root the receipts are
  `native-cross-session-final-source-r5/result.json` (SHA-256
  `17acc576506b24a97900aa2152809f00f686a35564f209c2cac1bfa25aa6eed2`)
  and `native-cross-session-packaged-ci-env-r2/resident-session-isolation/result.json`
  (SHA-256 `4a5e5269e18336a1c323718b9e2abc8e79c7928cdf2c8215694e891964216a13`).
  Windows CI reuses its existing sessions-group resident candidate. This
  verifier has an explicit macOS exclusion for v018; the platform-neutral
  admission contracts remain in both protocol inventories.

## Architecture work still gated

Mode migration is not yet implemented. The old configuration switch, BVR and
Cron exclusions, branch bypass, one-engine routing and Windows Job verifier
are still in force. The cross-platform design must prove native descendant
containment and retirement on both OSes, and separately fence session revision,
workspace, permission and principal. Generation numbers alone are not proof of
these boundaries.

## Patch decision ledger

The v018 manifest is the authoritative ordered file/hash inventory. Keep the
current stack intact until an exact v020 tree is buildable. Each row records the
provisional disposition and what can justify a change; no patch has been
verified equivalent or deleted. The main patch's rows are logical groups, not
new patch application boundaries.

| v018 group | Disposition and evidence required |
| --- | --- |
| `step-code-desktop.patch`: build, authentication, session startup and lifecycle | Retain Desktop path/env/auth isolation and model-ready/settlement gates. Rewrite OS-specific launch/containment only once the common transport, native teardown and packaged binaries pass. |
| Main patch: summary, Plan, clarification, BTW, completion review, workflow and Ultra | Retain Desktop IPC behavior; delete individual shims only after matching ordering, approval, command, model/effort and compaction tests against the new runtime. |
| Main patch: Cron, session import, background, subagent redaction/reply and ownership | Retain until the mapped replacement passes exact owner/start/stop, import/fork and unknown-outcome checks. Rewrite the route, not the protection. |
| Main patch: plugin management, host launch, credential isolation, MCP reload | Retain authority and update/revocation semantics. Rewrite reuse and hot reload around instance identity and lifecycle; verify an in-flight tool, concurrent unrelated service and separate accounts. |
| `subagent-session-privacy`, `custom-subagents`, `subagent-display-names` | Retain private histories, role identities, runtime selection and exact-turn routing across concurrent approval and cancellation. Remove duplication only once native tracing and identity match. |
| `gemini-api`, `web-search`, `web-takeover` | Retain until actual provider fixture, search handoff, browser ownership and LAN takeover tests show contract equivalence; model names alone are insufficient. |
| `usage-recency`, `usage-ledger` | Retain separate per-lane usage attribution and restart deduplication; compare cumulative values, model caches, Step Plan versus Key usage and interrupted writes. |
| `hooks`, `ci-fixtures` | Retain host authorization, lifecycle and regression gates. Rewrite fixture setup only as needed for exact new dependencies; do not weaken checks. |
| Darwin `desktop-darwin-process-tree` and Windows `resident-executor` overlay | Rewrite native lifecycle pieces behind a common contract rather than port Windows Job assumptions. Keep platform cleanup protections until native equivalence. Make the common pin flow through the patch applier, staging, both package verifiers and both CI workflows together. |

## Remaining acceptance

1. Reconcile each patch by exact source diff and fixture evidence. Add
   deterministic contract coverage for MCP hot updates, subagent streaming and
   approvals, model thinking/output/cache, usage, index repair, compaction
   explicit values, retry, execution trace and write-review undo. Test partial
   transport acknowledgments without replaying a side effect.
2. Use synthetic old-profile snapshots and both legacy Base64 and native
   attachment references. Verify search, branches, import/export/restore,
   refusal of cross-project references, and migration interruption. Reopen the
   untouched backup with the old package after the candidate exits; compare
   canonical entries, leaf, attachments, schedules and explicit settings.
   Keep candidate-only writes separate; never silently downgrade the upgraded
   store or discard changes made after the backup.
3. Recheck native cold preview/model selector/Full Access, shared browser,
   Playwright, parallel plugin SDK and install/update/revoke, Hooks, Plan,
   Goal, Cron, mobile LAN, feedback and ACP. Run 1/5/10/20 actual lanes, 200 UI
   switches, 500 real lifecycles and a 24-hour soak with fault injection on
   Windows x64 and macOS ARM64 packages. Record fault and teardown evidence
   without raw credentials or traces containing private user data.
4. Validate authorized real-account scenarios only in isolated profiles. After
   both platform packages, migration rehearsal, performance and long-run
   gates pass, require green Windows and ARM64 checks and review of the exact
   conflict-free PR head. A draft, historical CI pass or test-harness pass
   does not authorize merge, release or a change to a daily installation.
