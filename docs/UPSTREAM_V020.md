# Step Code 0.2.0 integration

## Public source qualification (2026-12-13)

DFSC `origin/main` through `b489384368c5e6966fa02eec0290742446a2020c`
(#319) is merged without rewriting the #318 branch. DFSC remains on
`5309624e5deff3d8fee031f0853fe7e07bc68801` with v018 patches while the
public candidate is qualified.

Independent public-source builds are allowed, as for v018. A public commit
does not need to be associated with a GitHub release, reproduce the vendor
binary, or use the vendor's private build recipe. Pin an exact full commit
and deterministic overlays only after the native build and behavior gates
pass. Record the origin, tree, dependency lock, toolchains and bundle hashes.
Keep the resulting DFSC runtime identity distinct from the official package.

- The historical official 0.2.0 manifest (`2026-12-12T02:49:23.991Z`)
  provides these archive controls:
  Windows x64 `9e5777f4af7c4e1e83d1e5d6a2b21b69042ebbf8e40ad17abf6d610122b1e333`;
  macOS ARM64 `3d95435d38ba7a0651ddfdd3165025992430fcd8cc4add07ca537e2472d470e9`.
  The archives matched those digests. The reported `a7eb56b8` has not been
  mapped to a public commit. This is a provenance distinction, not a gate.
- StepFun public `main` is `e1f1f19b2c7196061e989a02bac79f3bef026e60`
  (tree `b86317547a69aecf12815f726401e2acb6a92c07`). The commit-addressed
  archive SHA-256 is `55887bf4bd897313a1c5a8b6de2865b51a121ef29fed86c112db72fb4cfedb53`;
  `pnpm-lock.yaml` SHA-256 is `039cc1293ce6c34ea045b631d27ef4ce2b6b6edc1547fd70b7fb99b456c06979`.
  No public tag was advertised. Version strings are not capability evidence.
- Four relevant public heads diverge from main. GitHub's compare API reports:
  subagent live-update `0f3e428bef0db56268c67f82f7017a1877c105dd` (8 ahead,
  89 behind, progress budgets/projection); session import
  `6a0984573275d2398faa812bbf661a9dc5557e06` (116/103, Web host and import);
  desktop Cron `347f1da945f9b3d4682ae0684bef1551ebdca31e` (2/67,
  scheduled sessions); workflow concurrency
  `81a60a568e4e0856b060f63f3e47695ba0ffdc08` (7/154, workflow lifecycle and
  retry). These are focused source leads, not tested replacement pins. In
  particular, Web attachment routes and a Web writer lease do not establish
  the coding-agent or Electron persistence and execution contracts.

### Windows candidate evidence

The frozen install (`corepack pnpm install --frozen-lockfile --ignore-scripts
--prefer-offline`, pnpm 9.15.9) succeeded. `corepack pnpm build:offline` on
Windows Node 24.15.0 first failed at
`scripts/build-coding-agent-bundle.mjs` (`spawnSync npm ENOENT`). An isolated
build-only change invokes the active package-manager JS entry
(`npm_execpath`) through `process.execPath` on Windows and retains the original
argv. With this change the offline workspace compile and esbuild passed.
With that change alone the bundled CLI failed before `--help` on Node
24.15.0 and 24.16.0: the bundled Lark SDK's `getSdkVersion` reads CommonJS
`__dirname` inside an ESM entry. A second isolated build-only change
initializes its cached version from the locked SDK's verified package
metadata at bundle time. The compiled unbundled and corrected bundled
entries both passed the same behavior probe on Node 24.16.0. Corrected
`step.js` SHA-256: `5cc005aca73adc09f1b14f120d6d3605cfb101416f1a6e9b267c414cac0d9101`.
Two rebuilds in the same workspace produced identical SHA-256 hashes for
all 25 bundle files. The corrected bundle probe receipt SHA-256 is
`fc29c534214b5ce0a233c38d2bd945c51bbc6b53bbfd861558bc61d17f0544d7`.
The build changes are experiments, not updates to DFSC staging or the pin.
No Desktop package was built with this runtime.

In an allowlisted disposable environment with Node 24.16.0, focused
upstream Vitest ran 15 files: 300 passed, 4 failed, 1 skipped. Failures were
the Windows representation of a retained subagent output path, the MCP
startup test's POSIX path expectation, the session index list/query path
mismatch, and one symlink creation denied by the local Windows account.
None was waived. The targeted follow-up below distinguishes fixture
portability from missing product behavior. Node 24.15.0 failed earlier
resolving Vitest's `#module-evaluator` import.

| Requirement | Evidence and gap | Integration work and risk |
| --- | --- | --- |
| MCP hot update and safe same-process reuse | `step/mcp.ts` listens for `notifications/tools/list_changed`; the real compiled RPC probe retained the original MCP PID, finished an in-flight tool call, and offered the changed catalog on a later turn. Editing the configured server did not reconnect it; `desktop_plugin_reload` returned `Unknown command`, and a new CLI process was needed to pick up the changed declaration. Connections belong to each extension's start/shutdown, and status publication is process-global. | Preserve the Desktop reload contract and build a lease/retirement owner keyed by exact install, configuration, credential, workspace/trust and revocation generation. Keep request cancellation and catalog/status projection per lane. Do not share a connection merely because names match, or kill a peer when one lease ends. |
| Child title, stream, tools, queue, approvals, stop, trace | `features/subagent/{rpc-adapter,lane-events,lane-lifecycle,execute}.ts` and focused tests exercise progress, queueing, lane-specific stop and EOF. The RPC adapter spawns an external child and answers blocking UI dialogs with `cancelled: true`; this is not Desktop child approval. The Windows notification fixture now verifies both the decoded path and the full output in the saved report. | Retain identity/title mapping, child-turn approval scopes, trace privacy and late-reply rejection from DFSC; replace the child execution route with owned lanes and verify unrelated lanes survive. Preserve the separately permitted transport/service helpers. |
| Image references, legacy Base64 and replay | `modes/rpc/rpc-types.ts` accepts inline `ImageContent` and `core/session-manager.ts` writes message JSONL. The compiled CLI probe wrote exact inline image bytes and replayed them to the loopback provider after reopening the saved session in a new process. It did not write or resolve a native durable attachment reference. | Keep the existing DFSC attachment boundary; adapt it at persistence and model projection, verify atomic blob/reference writes, restore, fork/import/export, and project ownership, and preserve Base64 reads. An unresolved blob must not silently disappear or fall through to another project's store. |
| Resident host, fault handling and all entry points | `step/stdio-host.ts` is an SDK framed host: `query.start` returns `SESSION_BUSY` with another active query. Public source does not have the DFSC `--desktop-resident-stdio` entry. | Port the resident protocol and process containment independently of the upstream SDK host; migrate all entry points in the table below. Keep one writer, fail closed on an unknown receipt, preserve pending drafts and rebuild without retrying side effects. |
| Usage, thinking/output/cache, retry and records | `step/usage/`, provider adapters, `core/thinking-timing.ts` and RPC controls provide starting points. The local activity test is not a Step Plan vs Key entitlement/billing test. Source presence and selected retry/usage tests do not establish DFSC per-lane attribution, cache strategy, output limits, durable execution trace or undo. | Port/compare the existing ledger and write tracking. Prove restart deduplication, explicit values, account separation and rollback of only the authorized write; require an isolated authorized account for actual plan/key behavior. |
| Index, compaction, saved search and migration | `core/session-index/`, `core/compaction/`, `core/session-manager.ts` and `server/session-search-service.ts` contain partial upstream coverage. Windows index list parity passes with the same canonical working directory used for the write and query; alternate path spellings and repair are not established. Inline replay and branch primitives are not data rollback or reference-aware import/export. | Verify native path normalization and rebuild/repair behavior, then exercise explicit compaction values, original/derived branch and search identity, migration interruption, cross-project denial and old-package rollback. |
| Desktop surfaces and platform parity | The probe saw Plan, Goal, Cron, workflow and tool registration; it did not test their Desktop ownership or UX. Feedback source exists, but cold preview, the model selector and Full Access, shared browser/Playwright, plugin lifecycle and parallel SDK, Hooks, LAN/mobile and ACP still need candidate integration evidence. | Use the frozen platform controls and the exact final packages. Browser helpers, local services and scans must not become alternate model executors or session writers. |

The Windows probe used the compiled CLI with an actual stdio MCP child and a
loopback SSE model, no real accounts. Four model requests completed; the
same session ID reopened and replayed image SHA-256
`22056e41cc4106ac582c0cc793e17b2b138ad590685718c387c4d091ae8fa75d`.
This was the unported probe. The resident overlay and independent Windows
replay are covered below. Windows now has a separate, narrowly scoped image
evaluation package; native macOS build/behavior and the release package
matrix are unverified. Public main is an integration candidate, not a
shipping pin.

### Resident port and Windows failure attribution

An isolated Git fetch independently verified the exact upstream commit and
tree. Comparing the extracted archive's Git tree to the fetched tree found
only 16 executable-mode differences, with no file-content differences. A
three-way comparison used the exact upstream tree, unpatched v018 as the
comparison base, and v018 with the manifest-verified Windows resident stack
applied. The complete stack changes 156 files on v018; the resident patch
alone changes 56 and cannot be applied directly to pristine public main.
The full stack yielded 19 conflicting files (55 text conflict blocks).
These include the CLI entry, agent session, child execution and RPC adapter,
runtime context, MCP, search tools, and process cleanup. The comparison
commits were synthetic, not upstream provenance, and the conflicted
checkout was not executed.

The Windows rerun on Node 24.16.0 was 121 passed, 1 skipped, and 1 failed
across five files, including two added tests. The attribution changes were
test-only; the separate ownership test carried in two unchanged DFSC
modules. No gate was removed.

| Original failure | Attribution and follow-up |
| --- | --- |
| MCP plugin working directory | The fixture compared a POSIX literal to an absolute native path. A native absolute fixture kept the existing default and explicit working-directory assertions and passed. |
| Index listing parity | The saved canonical Windows working directory was queried using a different literal (`/work/app`); the store compares the values exactly. Creating one real absolute workspace for both sides preserves list-field parity. Alternate spellings, legacy normalization and repair remain separate tests. |
| Oversized child output | The actual path is JSON-quoted, then XML-escaped. Decoding both layers, checking the owned output directory and reading the full expected body from the retained report all passed. |
| Usage scanner | The original Windows directory/file-symlink case still fails at setup (`EPERM`) before the scanner is called. A separate native junction fixture passed two concurrent readers and a warm read, all with 235 tokens and no inclusion of the outside target. This is not coverage of file symlinks; rerun the original case on an authorized symlink-capable runner. |

Two isolated port experiments used the public candidate workspace and the
existing DFSC code, with no change to the shipping overlay:

- **Native Windows process ownership:** The unmodified
  `core/resident-admission.ts` and `utils/resident-processes.ts` from the
  verified control worked with the real Windows Job helper and public
  `SessionManager`. Two workspaces had distinct Jobs and saved histories.
  The test rejected cross-Job membership, scoped the refusal to A,
  stopped A, confirmed a zero-active-process receipt, and used the same
  still-running B payload. Both histories reopened with their own IDs and
  content, and both Jobs confirmed zero active processes. This is
  component-level evidence: no resident CLI or Electron package, no
  product approval routing, and no cross-project history lookup or
  concurrent-writer authorization test.
- **Targeted plugin reconnect:** The merged MCP implementation combined
  the upstream child-environment handling with DFSC's startup cancellation
  and scoped tool registry. Its isolated extension suite passed 53 tests
  with 1 skip. Two owner contexts used a real loopback streamable HTTP
  server and synthetic discovery/extension contexts. A changed plugin URL
  reconnected only A and published the new catalog. A shutdown did not
  reinitialize B, and B's original tool successfully called the old
  endpoint. The existing sidecar-change rejection also passed. The
  targeted reload supports the same set of ordinary plugin server slots at
  the same root; it refuses busy, hosted or structurally changed slots.
  This demonstrates same-host reload with **separate** connections, not
  unrestricted global configuration reload, cross-lane connection sharing,
  or a packaged #319 plugin-host regression.

### Replayed resident host overlay

The [evaluation overlay](../patches/public-e1f1f19/README.md) resolves all 19
conflicts and records the decision for each path. It applies against the
real public Git tree using `git apply --index`, with all 16 archive-mode
differences excluded. The evaluation manifest verifies the exact resulting
tree `b6809900f1f6eef2d67061441122f5859ca89395`. It does not participate in
production staging or patch application. That tree is the host-port
control before the MCP lease overlay described below.

The port retains DFSC's single-writer and Job ownership checks, prompt
receipts, admission and late-reply fencing, and merges upstream child
environment handling, route checks, model queue flow, runtime dates and MCP
tool catalog notifications. Ordinary helper launches sanitize the parent
Electron mode; the adapter requests it only for its own Electron runtime.
A real ordinary child regression verifies that the selector is removed and
the rest of the scoped environment is preserved. The Windows broken-pipe
fixture's startup phase gets time to compile its handle helper without
relaxing any turn failure or pending-reply assertion.

The patched checkout passed a frozen install and `pnpm build:offline` on
Windows x64 (Node 24.16.0, pnpm 9.15.9). Independent builds produced the
same `step.js` SHA-256
`d7c6eb65a0969d50159a521bf9a9d3ee7d1fe5dbc05f6c645da4dcf0f9d9316d`;
the final 29-file bundle tree SHA-256 was
`886254b1ea972fe4d98250ff00d586ca36bbb900a35d07918de5d7d64a41c701`.
Root `tsgo --noEmit` and all 20 individual `check:*` scripts passed. The
focused contracts ran 21 files (344 passes, six skips); a three-file rerun
with the native Job helper exercised the five conditional process tests
(79 passes, one existing StepPage skip). These are overlapping runs, not
additive totals. The original usage-scanner symlink case still needs an
authorized symlink-capable Windows runner.

The unmodified DFSC resident verifier ran the final bundle using the real
Windows Job helper and a loopback model. Same- and different-project lanes
passed overlapping acknowledgments, exact history restoration, scoped
approvals, separate Jobs and targeted MCP replacement. Stopping a lane
while awaiting approval, keeper loss, stop/reopen, duplicate-writer
rejection and host EOF/open races preserved the peer or retired the
applicable Jobs as expected. The host exited 0, the verifier recorded no
model errors, and the post-run process inventory found no matching
candidate Node or Job-helper processes. Native receipt
`resident-port-r1/native-verified/result.json` SHA-256:
`78e3e4f5c16e2a1347b74a245bb02c90508ee5449a94e91881f2af6441df82a2`.
This is an actual Windows CLI and helper test, not an Electron package,
macOS run, load test or platform-wide fault audit.

### Scoped MCP connection reuse

The current evaluation tree is `eb03dcdb205520dbe892fedff3a3a8a438017c50`.
The resident host owns each shared client and transport in a distinct
native Job, never in a consumer's Job. Its lease key includes canonical
workspace, current permission policy fingerprint, opaque account and grant
generation, resolved declaration, and installed plugin instance and
fingerprint. Tools still use the session's own Step permission and
approval pipeline. Lease and catalog identity are checked at dispatch
and again before result publication. A stale lane, permission change,
trust withdrawal, or stale installation cannot use an old tool wrapper.

The trusted parent supplies opaque account and authorization generations
on the control pipe; renderer, session transcript, project, model and
MCP server cannot grant a lease. A launch-time review list certifies
exact inline source and admitted tools; the digest is a review identity,
not proof that arbitrary code is stateless. It is empty unless explicitly
provided by the trusted launcher. The implementation rejects mutable script
paths, unrelated working directories, credential injection, hosted or
provisioned services, remote HTTP, OAuth and browser sharing. Unreviewed
services retain their individual connections. The Desktop launcher does
not issue production sharing grants or enroll third-party artifacts in
this candidate. Product enablement requires a reviewed inventory and
integration of host-owned account/revocation epochs with the vault and
runtime lifecycle, not a plugin-declared flag.

A revoke frame checks the live lane, generation and Job, and confirms
fencing rather than pretending to confirm remote cancellation. Pending
success receipts are dropped. Retiring one lease never closes another
live peer's transport. Loss fences holders without retrying calls. The
broker closes and proves its own Job retirement at the last release; an
unconfirmed release quarantines that key and is reported on shutdown.
Explicit reload can renew one unchanged lease or connect the newly
verified declaration after the last old lease is released. An installed
package revision change invalidates old grants at dispatch/result checks;
generation-local status and catalog publication remain separate.

Windows verification uses the actual CLI bundle, Jobs, stdio MCP fixture
and scoped model I/O. The fixture checks same-PID reuse, different PIDs
across project, account and grant, exclusion from consumer Jobs, stale
revoke rejection, late-result rejection, account switch, peer continuity,
declaration replacement, explicit fault recovery without replay, and
last-lease cleanup. No paid or personal account is used. This does not
qualify Electron packaging, macOS containment, or general sharing of
remote or media services.

Replay against clean public source, a frozen install and offline build
reproduced `step.js` SHA-256
`640385990422e33e31eba32c519ac5105f37c55919a7fc0e7566bd33ae810904`.
Typecheck and all 20 individual static checks passed; the targeted suite
passed 275 tests with one existing StepPage skip. Both native hosts exited
0. The reuse receipt (`shared-mcp-native-final/result.json`) SHA-256 is
`59ae30c3d950558a0eab49c0dd3284ecd65f3400eda8dc9f7ad1d6498fd413dd`;
the unchanged admission/ordinary-connection control receipt
(`shared-mcp-native-control/result.json`) SHA-256 is
`77fe7bd739610b8d2fa0434cc14734ce65764c110b9273f5e75d361b2fbcc50b`.

### Resident child qualification

The evaluation host now mounts ordinary subagents in the resident process.
Every child has a private canonical transcript and an independent Windows
Job for descendants. The parent keeps dispatch and result records, not the
child's writable manager. The live parent generation and stop revision,
original tool dispatch, child run and existing Hook request/ticket scope fence
approvals. The trusted launcher has to advertise a child approval surface;
headless and unattended runs cannot consume a confirmation. Revocation,
parent stop and clear cancel child admission and queued follow-ups. Goal pause,
clear and budget/usage stop call the same owner cancellation path. The
individual lane stop does not use the parent's cancellation path.

Private child transcripts cannot be opened as unrelated top-level lanes.
An explicit reply may resume the same dispatch's transcript within its live
parent generation after retirement is confirmed. A new generation does not
scan and reissue old work. Unknown release fences the writer. The in-process
route disables independent scheduling and extension discovery, and does not
silently fall back to a child CLI. This is a runtime ownership boundary, not
an operating-system filesystem sandbox.

The verifier uses isolated projects, a synthetic loopback provider and the
verified Windows Job helper. It checks live events, short persisted titles,
cross-parent approval refusal, headless refusal, correct writes, revocation
and stale replies, overlapping children with an independent stop, parent
clear, child transcript resume and no replay after the provider drops the
post-write response and the parent reopens. Goal transitions have separate
contract coverage. No test uses an account credential.

The clean Windows x64 replay of patched tree
`69bc6a97c7bbf69c5ebf2aa52691e3cd0b8dfc03` passed the frozen offline install,
offline build, type check, Node mode selector check, and 190 focused tests.
Bundle SHA-256:
`08a290477c258bed144ba1416fafaa91ee3a2202ede38380d552a25c7dcdc9e9`.
Both native host runs exited successfully. Under `resident-port-r1/`,
`subagent-native-final/result.json` has SHA-256
`478ffc5c88b875474a3c61233e431c851c159a669bb22c70e8378d2ea6e6ec70`;
the unchanged MCP scenario's `subagent-mcp-control/result.json` has SHA-256
`cb32c4373449a1151c6cccc830ba7278a96cf9ddca644956f232e4ac7b5d41cd`.
Three existing failures in `packages/coding-agent/test/step-plugins.test.ts`
reproduced on the pre-child candidate and again with the image changes
(25 passed, 3 failed). None is skipped or counted as passing:

| Case | Root cause and follow-up |
| --- | --- |
| Default storage (`:42`) | The plugin/marketplace helpers use native `path.join`, but the test expects literal `/tmp/...` paths. Use a native absolute fixture and derive both expected suffixes with `join`, preserving the exact `.stepcode/plugins` and `.stepcode/marketplaces` namespaces. |
| Trusted project resources (`:303`) | `writeMarketplacePlaceholder` uses `pluginDir.split("/").pop()` for `id`. On Windows that puts the entire backslash path in the manifest; the safe plugin-ID validator rejects both fixtures before applying trust. Use `basename(pluginDir)`, assert the fixtures load, and retain both the untrusted-global-only and trusted-both assertions. |
| Git marketplace update (`:616`) | The clone inherits Git's CRLF checkout setting but the assertion expects LF. Give the test's source repository an explicit `updated.txt text eol=lf` attribute, and assert the exact updated bytes and revision. Do not change the user's Git settings or weaken manifest trust. |

The separate `step-session-wrapper.test.ts` returned the same four failures
before and after the image patch (9 passed, 4 failed). Its Windows assertions
concatenate `/` to a native path at lines 51, 107, 153 and 270. Replace those
containment checks with native relative path comparisons while preserving
the Step-versus-Pi storage assertions. The pre-image control log is retained
as `image-wrapper-control.log`.

### Durable image evaluation

The candidate stores supported canonical PNG/JPEG/GIF/WebP blocks as
`dfsc_image_ref` v1. References contain no path: their scope hashes the
canonical project, session ID and managed transcript's relative path. The
blob store is below that profile's session root. The writer flushes bytes,
publishes by rename and verifies the digest before committing the reference.
Reads reject mismatched scope, links, malformed metadata, missing and corrupt
blobs. Desktop main supplies the selected project for cold history, and
reader requests for different project/profile scopes do not share a result.
The provider and renderer only see verified inline bytes. Existing inline
images are still usable. Same-project branches get new scopes. Desktop's
Move to Project verifies source images, rebinds the header and image references
at the same managed path and ID, and verifies the destination before committing
the project redirect. The original blobs are retained. Moving a transcript
manually or importing it from outside the profile requires a
verified inline export. The export never overwrites an existing file, keeps
record IDs/order/branch/compaction fields, and writes a separate recoverable
copy. Ordinary migration import remains a reviewed active-path import and
assigns new destination IDs; it is not the lossless rollback mechanism.

- Clean upstream replay verified `53369fef35035e2264038c4640aebc8233214f81`;
  Node 24.16.0 offline build, candidate typecheck and 140 session/import/RPC
  tests passed. Desktop build, typecheck and 55 focused
  history/search/import contracts passed.
- Windows x64: the actual packaged CLI and native Job helper verified
  prompt image delivery, a different project's empty image history,
  rebound same-project branch, cold projection, real import service,
  provider replay after host restart and exact v018 provider replay.
  Missing/corrupt blob, junction and wrong project were refused; failed
  export did not overwrite the source or create a final copy.
  `image-native-final-verified/result.json`: SHA-256
  `171bf0372137473bf339dc24dd2642b35382f7a7cda8a6736a1b95fcb1133947`.
- The isolated Windows Electron package also exercised real paste,
  persisted-reference bytes, attachment selection, reconnect, compaction
  with legacy Base64 and cache cleanup. Its verified export opened in a
  separate unchanged v018 Electron package, returning all three new images
  byte-for-byte. `image-windows-roundtrip-final.json`: SHA-256
  `32b0b1b7c715a8c3989d83648a1884841c91863017581f0b329630c154418c42`.
  Candidate EXE SHA-256
  `c05ba929fc46184e00e457a64314ee8381f7f8b84133c650a6bc6fbbc449eed5`;
  the final unpacked package and receipt are in
  `resident-port-r1/image-windows-package-final` under the approved Windows
  build root. Both packages used disposable profiles and a loopback model.
  The evaluation package output is 579,693,411 logical bytes, plus
  197,494,970 bytes of rebuildable staging excluding junction targets.
  The preceding package iteration, exact replay and diagnostic output are
  retained; no historical artifact was removed.

### Separate candidate CI

The candidate-only workflow builds the pinned public tree on Windows x64 and
macOS ARM64 and runs `step-plugins` and `step-session-wrapper` without waiving
their assertions. The seven Windows failures were fixture defects: default
storage and resource IDs assumed POSIX paths, the Git clone did not pin the
updated fixture's line endings, and session-root checks used hard-coded
separators. The repaired suite requires native path containment, keeps the
legacy `.pi` rejection, and checks both the exact updated bytes and Git revision.

The jobs publish separate provenance and behavior receipts, never a v018 or
release receipt. Windows exercises the same evaluation package's bundled host
for session isolation, reviewed MCP leases, child tasks and image rollback; a
separate Electron check exercises the #319 host authorization contract on that
package. On macOS the native shell test verifies detached descendant
cancellation and peer survival. macOS resident admission and forced host-death
recovery are not part of that shell result and remain unqualified.

Windows run `49130566955` passed both project layouts before timing out
while waiting for the fault injector's readiness line. The resident
host exited cleanly on cleanup. The original injector also passed
locally with the same packaged `step.js` hash, so the CI receipt does
not distinguish a CIM lookup stall from PowerShell compilation or
termination and pipe handling. The replacement fixture observes the
packaged keeper's real ready frame and uses a separately built,
test-only helper to verify the image and exact creation time on the
same native handle used for termination. It reports stages, retains
only a Job query handle, and leaves production code and deadlines
unchanged. Local Windows packaged acceptance passed the two layouts,
wrong creation time and image rejection, retained-Job cleanup and
retry, unchanged peer stream, open/EOF races, reviewed MCP, child
tasks, and v018 image rollback. Isolation receipt SHA-256:
`e2a267ac6a9659696e5bffc8f1672130ec582fcf47e0476e1730607e17f8c455`.
This is local candidate evidence; the hosted Windows result must be
verified separately against the fixed commit.

In Windows run `49137884265`, all four resident scenarios passed, but
the Electron host authorization fixture could not start its SDK consumer.
The package build staged v018 outside the checkout; the fixture still
pointed to `Desktop/runtime/node`, which did not exist on the runner.
Running the old fixture locally without that directory reproduced the
same handshake timeout. The fixed fixture uses Node from the launched
package's resources, and candidate CI now runs from a directory without
a staged runtime. The same local Windows evaluation package passed all
authorization and account-replacement assertions from that layout.
Local authorization receipt SHA-256:
`553475b7d1225c4e49dd2b37e1c16179cf2caa448cd8621b3ccff298603e7a9c`.
This does not establish the next hosted run's result.

Local Windows x64: exact tree `0d19244ce60dbc3564ec224840faeb2906f2ca7a`
replayed from the public Git remote. The offline build, native typecheck,
Node-mode check, and both repaired suites (41 tests) passed. The separate
Electron run exercised the real SDK consumer with synthetic accounts:
denial, pending and in-flight cancellation, account replacement, old
launch rejection, and ordinary chat with a failed hosted tool. It exposed
two candidate differences: an admitted empty session needed a durable
header before account-driven reconnection, and the model received the
upstream date reminder after the user message. New admitted lanes now write
their header with exclusive creation; the fixture accounts for only the
specific reminder and keeps its tool-exclusion and account assertions.
This verifies #319's host-authorization contract, not every frontend task
flow, nor Electron issuance of cross-lane shared MCP grants.

### December 16 Windows candidate qualification

The recorded public upstream `main` is still
`e1f1f19b2c7196061e989a02bac79f3bef026e60`; the replay tree remains
`0d19244ce60dbc3564ec224840faeb2906f2ca7a`. DFSC `origin/main` at
`b489384368c5e6966fa02eec0290742446a2020c` remains an ancestor. On the
previous draft head `bdcc3b1cb1ef68500f4e0ca9684b6922cdef2a93`, 15
checks passed with 2 documentation skips. The macOS product checks were
for v018, and the Darwin public-candidate job covered build, focused
upstream tests and shell cleanup, not a resident package.

The candidate workflow now invokes two additional Windows checks using
the same unpacked candidate as the reviewed MCP, subagent, attachment and
#319 host authorization cases:

- The packaged Node, Step bundle and Job helper run 500 native lane
  lifecycles in 61 batches at 1, 5, 10 and 20 concurrent sessions. Every
  batch proves simultaneous model streams, private saved history, a single
  provider request per turn, independent Job retirement and a stale-lane
  rejection. The local Windows run passed and the host exited normally
  without provider or cleanup errors. Receipt SHA-256:
  `ac1bf21e4404c449933199e6dae52166c2890dc91ee718972b728f7b80793151`.
- The packaged Electron fixture verifies wrong-lane approval denial,
  independent stop and peer continuity before driving 200 real session
  list clicks. It checks selected history, permission preset and lane
  identity without exposing or focusing a desktop window. The local
  Windows run passed with three expected provider requests, no dedicated
  worker and a clean host exit. Its receipt SHA-256 is
  `6d565644a29e7d9709c104540301519d2ec161590ce474838b97c3b1bf4982a9`;
  the CLI and Electron receipts refer to the same packaged bundle tree
  `9fca03ae459c8db41a65c792a66f26e38c93adb07320881986d0774a197f6bb2`.
  Its isolated synthetic histories and provider are not live account or
  foreground acceptance. Switch timings measure the click and selected
  snapshot, not a controlled P95 history or CPU/working-set comparison.

The `--host-crash` check adds a separate Windows packaged-runtime case.
It terminates the spawned resident host with one committed write awaiting
turn completion and a second project's approval still pending. Before
reopening, it checks the signalled handles of both MCP servers and their
children and the disappearance of both named Jobs. The replacement uses
fresh generations and admits a new explicit turn without replaying either
old turn, applying the stale approval, or altering existing transcript
bytes. Only the session-start usage-capability entry for that session is
allowed on reopen. The local run used the unpacked evaluation package's
Node, runtime bundle (`9fca03ae459c8db41a65c792a66f26e38c93adb07320881986d0774a197f6bb2`)
and Job helper. See `public-candidate-host-crash-1c1c4f8d-r4/result.json`
(SHA-256 `eb84c751c45812af9f22ce4620e1690bfe3272ab5641c3a6f1fefba79c746a25`).
The fixture drives the resident protocol and explicitly waits for native
retirement before restarting. This does not certify automatic recovery by
the new Desktop package, loss of the *initial* prompt ACK, or any Darwin route.

This adds packaged Windows coverage, not a prerequisite waiver or pin
change. The 24-hour soak needs an isolated native environment with an
uninterrupted 24-hour lease on each OS; consecutive short CI jobs do not
substitute for it. The v018 production and public-candidate receipts remain
separate.

### Design and acceptance still open

The candidate is buildable and has narrow Windows package evidence. This
does not finish common runtime ownership or the production migration.

| Work | Reuse and remaining risk |
| --- | --- |
| Resident CLI, session writer and lifecycle | Use the tested overlay for Windows. macOS needs an independently verified native owner, not a Windows Job emulation. Migrate the entry points below through the same admission and receipt rules. No silent fallback or replay after unknown delivery; the candidate still tests the current legacy refusal contract. |
| Production MCP grants and parity | The Windows candidate broker exists. Integrate account/permission/revocation epochs with trusted Desktop launch and the account vault; do not change or reissue a live grant from a renderer. Qualify an approved inventory, Darwin ownership and platform cleanup, and the original broader hot-update and package cases. |
| Resident child production parity | The evaluation path covers ordinary same-project children. Bind the approval surface to production Desktop and its trusted account/permission authority; qualify scoped workflow and plugin roles without bypassing their policy. Retain old transcripts for inspection; qualify cross-generation user-authorized recovery, native host-crash cleanup, Goal actions through actual Electron, Darwin descendant ownership and dual-platform packages. |
| Durable image references and rollback | Windows evaluation covers the verified copy path above. Before enabling this in production, qualify bounded projection on long image-heavy histories (current reference expansion fails explicitly at the byte budget), project relocation and archive lifecycle with the path-bound format, orphan collection with concurrent writers, filesystem crash/power-loss behavior (Node cannot fsync Windows directories), macOS native persistence, and post-rollback search/settings/workflow parity. The managed root must be protected by the host; path checks do not sandbox arbitrary tools already running as the same OS user with full filesystem access. |

The production pin can advance only after the open gates are met. The
Windows evaluation does not cover the cutover entry points or remove old
fallbacks; the Darwin resident package and equivalent native load and
failure tests remain outstanding. Packaged bidirectional plugin tasks,
full data rollback, authorized accounts, matched performance and resource
comparison and a 24-hour soak also remain required.

### #319 integration baseline

On the merge tree `bf14f4562bc238265ba1ca6954fb1104fccf1f0d`, Desktop
typecheck and 82 focused plugin/account/remote contracts passed. Windows
source Electron with the v018 fixture runtime passed all 11 checks in
`verify-plugin-frontend-capabilities.mjs --verify-wav-handoff
--verify-replacement --verify-account-switch` with exact pinned StepAudio
and Catalyst preview.2 prototype inputs. This covers both task directions,
account and session changes, consent revocation, stale replies, update and
reinstallation. Synthetic account/provider only. Receipt SHA-256:
`e0b6c54c641ad2ecdb7b2fc46577c7de8061d71e99073ffa6bcbb08930efd72a`.
The separate, documented unmodified Catalyst preview.1 invocation passed:
both sessions found 11 ordinary MCP tools, and the pre-install session kept
its identity after an explicit reconnect. Receipt SHA-256:
`d1f0783bc3d05306eded30604bcf69fef527d7acbce130c136ba2869d22ba139`.
An earlier preview.1 run combined with the optional StepAudio replacement,
account-switch and WAV flags did not see the expected service; that combined
path remains unverified. These runs did not use the public candidate runtime
or a new platform package.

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
| Fork, clone and open-copy | `copy_session` prepares a list-level copy. For a selected-entry fork/clone from a resident lane, `copy_selected_session` checks a read-only snapshot and prepares a new saved identity before `SessionRuntimes` opens it by path and exact copy ID. The nonresident and oversized-history route remains dedicated. Offline `session-import.ts` is separate. | Reserve one writer before opening the new branch, validate the source leaf/project, keep source history immutable and retain explicit branch permissions. Offline import may inspect data, but must not execute prompts. |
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

Mode migration is incomplete. The old configuration switch, legacy BVR and gated Cron
exclusions, oversized-history branch fallback, one-engine routing and Windows
Job verifier are still in force. The cross-platform design must prove native descendant
containment and retirement on both OSes, and separately fence session revision,
workspace, permission and principal. Generation numbers alone are not proof of
these boundaries.

The list-level branch now admits the independently created copy through the
same saved-history path as other resident opens. A lost open reply fences
the copied ID and file until verified retirement, not the source. Only an
explicit resident decline allows the dedicated fallback. The existing Windows
resident acceptance now right-clicks the session list and selects Branch:
one unchanged resident host, no dedicated chat worker, exact legacy PNG and
inherited permission, unchanged source file and no extra model request. Local
evidence from the current source Electron build with staged v018 resident:
`resident-prepared-image-branch-v018-source/result.json` (SHA-256
`78a12b29fc55ba891cbd5eb59be9043f5d32bc8b228ab959deb3edb5b000ed65`).
The same build with the public candidate runtime taken from unpacked Windows
resources also passed (`resident-prepared-image-branch-public-runtime-source/result.json`,
SHA-256 `ea40378fa484f296f942c6fbe19dcde5b9c75d544441e4c0f7a2248dac2d4c00`).
Neither run launches the packaged Electron executable or qualifies
selected-entry branching, matched performance, or full profile rollback.
The same case runs in the existing Windows packaged evaluation and resident
verification, without changing either pin.

### Selected-message copies and remaining entry gates

Selected-message fork cuts immediately before the active-path user entry;
clone requires the latest assistant reply but copies through the saved leaf,
including trailing metadata. The management reader does not open or migrate
the original on disk. Both overlays use the upstream branch writer for
labels, lineage and date context; the public overlay writes newly scoped image
references before it publishes the copied transcript. The exact copy ID and
path are fenced while resident retirement is unknown. An explicit pre-copy
size decline retains the old route; an attachment validation or writer
admission failure is not a reason to reopen the original.

The background Windows Electron verifier exercises the reply's Branch button
and the existing fork IPC (including before the first message), with an
unchanged host, no dedicated chat worker, original bytes unchanged, legacy
PNG bytes intact and the copied non-elevated permission. The public package
also checks that forking a reference-backed clone writes a new reference scope.
Unknown admission and exact-generation retirement remain separate protocol
controls; native host-crash evidence does not by itself validate the branch UI.
Local replays of both patch stacks built successfully. The v018 source
Electron run passed the new entry assertions. The local public Windows
evaluation package passed 200 background switches and the selected-copy
checks, including reference re-scoping. Its receipt
`selected-branch-public-win-evidence/result.json` has SHA-256
`89f4e8337e212b337ae52dce310098402c634d48c077dba7cdc9c19ab5957e0f`.
That package precedes the final defensive receipt-alias and bounded-reader
fallback checks in Desktop; the commit-matched public application is a CI
qualification. The same rebuilt public runtime passed the separate native
crash scenario: two retired Jobs, four exact descendants exited, stale
approval rejected, no unknown completion replayed, and explicit recovery
succeeded.

Cron recovery currently passes `DESKTOP_CRON_RECOVERY` and a forced `ask`
preset, while legacy scoped management uses `DESKTOP_CRON_SCOPE_DIR`. These
are dedicated routes. Add a per-lane startup gate and a job/session/path
ownership receipt before moving either route; prove archive recovery,
revocation and no replay from the same package. The public evaluation
manifest does not yet attest Cron ownership. Verified generic BVR installs
already allow a resident open; the routing fixture now proves a gated Cron
launch cannot replace that peer, and leaves Follow DFSC opt-in untouched.
The v018 source Electron upgrade verifier separately passed the original
owner's single scheduled turn after a full application restart with the
resident overlay selected; the wake stayed on the guarded dedicated route.
This does not qualify a live BVR consumer or account. Keep the legacy BVR
PID route until the installed consumer proves its broker identity and the
permission/account revocation round trip through the exact packaged entry.

Retire dedicated execution and the switch only after entry parity and native
ownership on both platforms, then rehearse data export/import and return to
the old pin from a disposable snapshot (including images, Cron, and imported
history). Recheck #319 on the resulting package; compare matched platform
controls for ACK latency, working set and multi-lane load before the dual
24-hour soak. None of those gates is replaced by the short Windows branch run.

### Darwin resident ownership qualification

The existing Darwin shell test can discover detached children while the
original ancestor is still alive. It does not prove cleanup after that
ancestor has crashed. `launchd` documents its automatic cleanup in terms of
the job's [process group ID](https://github.com/apple-oss-distributions/launchd/blob/d448a1c8f70a61202f8705f94337f686b87c30c4/man/launchd.plist.5),
not all descendants. XNU's [EVFILT_PROC definitions](https://github.com/apple-oss-distributions/xnu/blob/f6217f891ac0bb64f3d375211650a4c1ff8ca1ea/bsd/sys/event.h)
also document that `NOTE_TRACK` is unsupported and a `NOTE_FORK` event
does not return the child PID. Neither observation justifies an empty-group
receipt or recovery by rescanning ancestors after a crash.

The candidate workflow has a separate, non-Electron ARM64 OS control
(`darwin-ownership-control.json`). It compares ordinary group termination
with a detached descendant that can still answer on its original control
channel after its leader dies and its original group no longer exists. It
requires an independent peer to keep responding and reclaims the fixture
using its own loopback channels. A passing control makes the limitation
reproducible; it does **not** qualify the candidate Desktop runtime.

The ARM64 workflow also builds a separate, unsigned public-source evaluation
`.app` with the replayed bundle and v018 carrier resources. Its packaged
Desktop entry rejects before profile initialization (whether or not the
resident environment flag is set). Its bundled Node/CLI entry independently
rejects resident stdio even with explicit test paths. The harness checks the
replay, carrier, app and runtime identities and compares the isolated profile,
home and project trees before and after each refusal. This is packaged
**negative** evidence (`darwin-resident-denial/result.json`); the ordinary
v018 package is tested separately and is not enrolled in the preview guard.

Do not enable a Darwin resident route that can release the writer on
`ESRCH` for a PID or group, or on a missing `ps` row. For unrestricted
native subprocesses we still need a lifetime boundary independent of
ancestry and process groups, with admission stopped before teardown and
an independent, generation-bound retirement proof even after host or
keeper failure. A privileged monitor would require a separate entitlement
and deployment decision and would still have to prove failure handling
when the monitor or its event stream is lost. An isolated execution
environment would require explicit validation of filesystem, tool and
service parity. Restricting evaluation to cooperative commands would not
qualify the existing shell, MCP, browser and plugin scope.

Virtualization.framework is one candidate for an OS-owned boundary, not a
drop-in replacement. A Linux guest would need an explicit workspace and
credential bridge, compatibility checks for Darwin toolchains, and proof that
a lost controller cannot leave a guest or host-side bridge writing. A write
lease cannot return on a lost reply: recovery must establish both guest
termination and withdrawal of that generation's host-side write rights.
The ARM64 job records `VZVirtualMachine.isSupported` as a capability only.
A positive result would still not prove entitlement, guest launch, teardown,
or parity. A native test host must be isolated from daily use and able to run
the selected backend; a regular hosted runner's job duration is also
insufficient for a 24-hour continuous soak.

The same-tree ARM64 candidate (`49779144605`, attempt 2, job
`153367403714`, evidence artifact `16991476945`) returned `false` from
`VZVirtualMachine.isSupported`. GitHub tested merge ref
`64e92de139206be84417a8818491460bbabd0d4a`, whose tree matches draft head
`1c1c4f8d34e0fed17b34adbde201ae2640fa0a2b`. The process control again
observed the detached descendant responding after its original group
disappeared; the package proved refusal only. The production macOS
`49779144590` attempt 2 passed source and packaged sessions on v018;
neither run establishes a Darwin resident writer.

The next virtualization probe needs an authorized ARM64 Apple host where
the framework reports support, a disposable native-compatible guest and a
signed test controller with the virtualization entitlement. Keep the
authoritative session store outside the guest: give the guest no writable
host share for that store and no alternative direct writer. Have a separate
host-side owner gate writes by an exact generation, revoke and drain
already-admitted writes before handing over, and record retirement
independently of the launch controller. Test both a crash before revocation
and a lost revocation/termination receipt: a retained guest or outstanding
write must fence the replacement; an old-generation request must still be
rejected after explicit recovery. Independently establish guest and
descendant termination, not merely the disappearance of a host process.
Then test real Darwin tool, filesystem, plugin, browser and credential parity
before positive package admission. This is a qualification plan, not a
decision to replace native Darwin tools with Linux guest tools.

On head `824bd1995d2dfa7c2930d3d4488189aa83ff50bf`, ARM64 candidate run
`49968154117`, job `154019628278`, artifact `17077332296`, still recorded
`VZVirtualMachine.isSupported == false`, the detached descendant's response,
and all three packaged refusal cases. Production macOS `49968154079` passed
all three groups and promotion on v018. Neither result changes the gate.

For a Virtualization.framework qualification, use a separate lifecycle owner
that owns the `VZVirtualMachine` instance and outlives the Desktop controller.
`requestStop()` asks the guest to stop; it is not a retirement result.
Use `stop(completionHandler:)` only when `canStop` permits it, and observe
the final VM state from the retained owner. Separately, the authoritative
host-store writer must fence the
exact session and generation at commit, drain old admitted operations, and
deny new ownership while the previous outcome or VM retirement is unknown.
Do not give the guest, plugin or bridge an alternate write path to the store.
An owner crash is a separate case: a lost client or owner channel, an
elapsed timeout, or an unavailable VM state query is not a stopped-state
receipt. Acceptance must kill the controller, then the lifecycle owner in a
separate run, keep a descendant active until teardown, issue old and new
writes during revocation, and prove no old write can succeed after the
replacement is admitted. Also demonstrate independent stop with a peer
still active: stopping one VM does not establish independent stop for several
unrestricted lanes sharing that VM. Measure the isolation design against
the existing concurrency and resource budget before selecting it.
If the backend cannot supply independent retirement evidence
after owner loss, leave that owner quarantined and do not admit a positive
Darwin package.

The short qualification needs an approved non-daily Apple-silicon host with
a supported macOS version, a real `isSupported == true` result, a disposable
Darwin guest, signing for the virtualization-entitled controller, and
isolated storage and loopback fixtures (no personal account or shared writable
store). The subsequent continuous gate needs a Windows x64 and a Darwin
ARM64 native test host, each reserved for setup, an uninterrupted 24-hour
run and teardown, with no sleep/reboot and with telemetry and exact
package identities retained. The Darwin host must support the selected
backend for this gate. Hosted runner capability probes and chained shorter
jobs cannot provide that evidence.

Until that boundary is available, macOS packaged resident approval,
independent stop, crash and normal-exit reclamation and no-replay
acceptance remain unverified. Retain the current pin and routes. The
ARM64 runner can run the short native control; neither that nor repeated
short jobs supplies an uninterrupted 24-hour soak on either platform.

## Patch decision ledger

The v018 manifest is the authoritative ordered file/hash inventory. Keep the
production stack intact while qualifying a public source and its overlays.
Each row records the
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
