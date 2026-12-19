# Offline Migration

Windows and macOS 0.6.0 Settings > Session migration import local Codex and Claude Code history.
This adapts Step-Code PR #291 at source commit
`6a0984573275d2398faa812bbf661a9dc5557e06`, using the shared pinned v0.1.5
runtime. macOS 0.6.0 includes the same reviewed import service and setup UI.
Earlier Windows-only verification records below remain historical evidence; see
[Mac candidate verification](releases/v0.6.0-macos-preparation.zh-CN.md).

## Migration Center

Settings > Migration center starts with the source directory. Choose a source,
check Sessions, Skills, or both, then scan. Neither group is checked initially.
Result tabs show one list at a time; selections can be submitted in a shared
confirmation. Unchecking a type excludes it from both scan and import without
clearing its review. Reopening the same source keeps the scan and selection.

| Source | Accepted input |
| --- | --- |
| Codex | Local home, a sessions subtree, or a selected rollout JSONL file |
| Claude Code | Local `projects`, a projects subtree, or a selected session JSONL file |
| Desktop for Step Code | An external, previous profile or a native v3 conversation JSONL |
| Step Code | `~/.stepcode/agent/sessions` (or an absolute CLI agent/session override), a selected directory, or a native v3 JSONL export |
| OpenCode | Local `$XDG_DATA_HOME/opencode/opencode.db` (default `~/.local/share/opencode/opencode.db`), a compatible snapshot, or CLI `opencode export` JSON (1.18.4 format) |
| DSH | `$DSH_HOME/sessions` (default `~/.dsh/sessions`), another directory with root JSONL v0 or v4 (plaintext or zstd), or a Web export ZIP; child sessions and ZIP media are excluded |
| ZCode | Local `~/.zcode/cli/db/db.sqlite` or a closed CLI snapshot with the session-store migration marker; not a Desktop database or a live WAL |

Windows can read an already accessible WSL share such as
`\\wsl.localhost\Ubuntu-24.04\…` through the directory or file chooser. WSL is not
a provider, dependency, or startup action. The UI never maps Linux paths to a
Windows project implicitly. New adapters always require explicit target mapping.
ZCode and OpenCode use an immutable, read-only connection with file-identity
and journal checks before and after each read. Discovery queries session
metadata without copying the database. Preview reads only the selected
conversation, subject to the transcript limits. Import uses the reviewed
snapshot. If there are pending writes, close the source app or use a
standalone snapshot to scan or preview again.
The standalone Windows and WSL Step Code CLI use the same supported JSONL
format but separate homes by default. DFSC uses its own profile, not either
CLI's session directory.
An independent source is required; the active Desktop session directory is not
an archive. New adapters preserve the supported active transcript, not branch
trees, workspace state, settings, permission grants or subprocesses. Sources not
listed here have not been accepted by this migration flow.

Skills discovery uses known local user directories for the selected harness.
It does not scan entire profiles, project trees, or automatically follow
redirected folders. Under Source options, opt to choose a Skills directory
when scanning exported Skills or other locations. Setting a session location
does not opt into Skills. A regular single-folder import remains in Settings > Skills.
Review the document and supporting files before applying a batch of up to 50.
Text files have a read-only preview; binary content is listed by size. Nested
Skills, redirected files, credential filenames and paths outside the review
scope are not copied. Changed snapshots are rejected. An existing name is
skipped or renamed explicitly, never overwritten. The Off setting is persisted
before the copied skill becomes discoverable. MCP, global instructions and
subagent definitions are not migrated by this tab.

## Workflow

- Scanning is explicit, not a startup action. Sources default to `CODEX_HOME`
  or `~/.codex`, and `CLAUDE_CONFIG_DIR/projects` or `~/.claude/projects`.
  Override the source directories when needed. Codex archives and child sessions
  are excluded by default.
- Results use 20-session pages that scroll with the settings pane. Search covers
  the chosen source's candidates and returns to the first page.
  Reviewed selections survive pagination and filtering; the action bar above
  the list counts off-page selections and can clear them. A new scan clears
  selections and reviewed snapshots for the scanned type only. Pagination does
  not reduce discovery work.
- Candidates can be selected directly, by page or across all filtered matches,
  up to 100 per batch. Clicking a row toggles selection; the separate eye
  Preview button opens details without changing selection.
  Previewing is optional; import prepares missing snapshots
  sequentially before publishing any copies, with progress and cancellation.
  Missing project directories open the relevant preview for correction.
  The fingerprint binds the selected
  immutable snapshot for 15 minutes, subject to the bounded preview cache.
  A new scan replaces candidate capabilities. Preview again for later source
  changes. Imported copies never silently refresh from the source.
- Map each selected session to an existing absolute project directory, including
  through the native directory chooser. Import batches contain 1 to 100 sessions.
- Import preparation opens a confirmation dialog listing target directories and
  session counts. Returning or pressing Escape preserves selection and publishes
  nothing. "Add missing directories as sidebar projects" defaults on; turning it
  off leaves unregistered directories under independent sessions without detaching
  matches from existing projects. Only imported/skipped copies register projects,
  not failed or unprocessed candidates. Registration does not create directories,
  activate a runtime, grant project trust or change the active conversation.
  Reimporting an existing copy with this option enabled can repair its grouping
  without rewriting history. Its saved native directory takes precedence over a
  newly selected destination, since duplicate imports do not relocate copies.
- Import runs offline in its own Desktop-owned Node child, without credentials,
  source-agent execution, provider requests or changes to the active conversation.
  Account/admin-process reloads do not destroy its reviewed snapshots.
- Copies and journals remain inside the Desktop profile at
  `step-runtime/sessions/imported` and `step-runtime/agent/session-imports`.
  Reimporting an identical source/fingerprint skips its existing copy, even after
  that copy has been continued. Changed reviewed snapshots create separate copies.
- Cancel stops remaining sessions between atomic publications. Completed copies
  remain. Closing settings does not stop the job. Application exit settles the
  current publication and cancels remaining work before stopping the child.
  A crash leaves a recoverable interrupted journal, not a falsely completed batch.
- Finished batches default to collapsed summaries showing imported, skipped and
  failed counts. Details use a 280px scrolling region with the shared disclosure
  arrow and motion. Finished history uses five-batch pages; running jobs remain
  visible outside that pagination. Preview has no duplicate selection control.

## Continuation And Display

The runtime patch supplies the shared adapters, snapshot service, provenance,
context projection and usage exclusion from #291. Historical tools enter model
context as text evidence with explicit completed, failed or unknown outcomes,
not live tool protocol. Source system/developer controls, approvals, credentials
and hidden reasoning are not activated. Source models are not restored as the
Desktop model and imported usage is not new StepCode spend.

The Desktop renderer reads original active-path history for imported sessions,
separately from this model-only context projection. Historical tools use existing
tool disclosures with a historical label and retain unknown outcomes. They cannot
become active Plan/Workflow state, new file-change receipts or native tool groups
claiming successful current operations. Historical call IDs have a separate
display-only namespace, so a new provider's IDs cannot pair with old results.
Native continuations retain their normal messages, usage and entry IDs.

The admin catalog explicitly includes the imported child directory because
`SessionManager.listAll(customRoot)` scans only direct files. It never falls
back to a personal Step Code profile. Opening a result uses normal Desktop
navigation and its existing project/trust/permission checks.

## Limits

This is conversation migration, not a lossless backup or restoration of source
processes, checkpoints or encrypted reasoning. Missing/unsupported attachments
produce preview warnings. Local supported images must be contained in the selected
source root. Claude compaction and message-chain gaps are reported explicitly.
Source files are opened read-only. The service keeps upstream bounds:
128 MiB source files, 5,000 candidates, 16 discovery levels, a 256 MiB preview cache,
20 MiB per local image and 32 MiB total local images. Windows session-history RPC
has a separate 256 Mi-character ceiling to accommodate reviewed histories and
embedded images; management and other RPC transports retain their 32 Mi-character
ceiling. This is a maximum supported envelope, not a promise of instant rendering
for hundreds of megabytes of history.

Verification commands:

```powershell
corepack pnpm typecheck
node --import tsx --test tests/session-import.test.ts tests/migration-sources.test.ts
corepack pnpm build
node scripts/verify-session-import.mjs
node scripts/verify-migration-center.mjs
```

The native verifiers use format fixtures, isolated profiles and a local fake
provider. To also exercise the file and directory pickers against WSL, set
`DFSC_MIGRATION_WSL_SHARE` to a writable temporary directory on an already
running distro, for example `\\wsl.localhost\Ubuntu-24.04\tmp`. The verifier
creates and removes its own fixture directory there. These tests do not imply
acceptance of personal histories, paid model execution or installer upgrades.

### Migration Center Acceptance (2026-11-30)

- Windows source Electron exercised the legacy Codex and Claude Code flows,
  plus all five new sources. The new-source suite ran on local storage and a
  real Ubuntu 24.04 WSL share, checking explicit mapping, unchanged source bytes
  and duplicate imports that leave existing copies untouched.
- The Step Code CLI parser accepted a JSONL from the pinned runtime's exporter.
  The OpenCode parser accepted a JSON exported by CLI 1.18.4 from a synthetic
  two-message session in an isolated profile. DSH and ZCode were exercised with
  format fixtures in Electron, not by running those clients.
- The Skills suite exercised batch selection, document and attachment preview,
  same-name rename without replacement, rejection of changed files, and Off
  state after relaunch. There was no macOS or installer acceptance in this run.

## Local Verification (2026-10-22)

- The standard patch applier replayed the complete Windows manifest against a
  clean checkout of the unchanged pin. Staging with Node v24.16.0 passed and
  advertises `desktop-session-import`. The importer has an explicit system/source
  path environment allowlist rather than inheriting unrelated provider tokens.
- Typecheck and production build passed. Desktop unit tests: 610 passed and
  13 skipped. CI policy and runner tests: 15 passed. Upstream adapter, lifecycle,
  context, compaction and usage regressions: 90 passed across five files.
- `verify-session-import.mjs` passed against source Electron: explicit scan;
  archive opt-in and child exclusion; both Codex and Claude imports; reviewed
  snapshot preservation while the source appends; duplicate skip without overwrite;
  destination chooser IPC with a stubbed native dialog; normal result navigation;
  historical transcript and zero historical spend; a new native continuation
  through the local fake provider; unchanged source files; persisted copies and
  job journals after relaunch.
- Native light/dark theme switching and the 640px minimum window passed. The separate
  browser fixture was visually checked in Chinese/light and English/dark at
  375px, with no horizontal overflow. This fixture is a mock, not the import service.
- General Electron acceptance passed, including real RPC, settings, navigation,
  renamed sessions, MCP, themes, narrow window and renderer Node isolation.

No installer was built, real personal history was not imported, and no paid
provider, remote CI, macOS import or first-install migration was accepted here.

## PR Integration Check (2026-10-22)

Rebased onto main `079540c`, preserving its tool disclosure animation and MCP icon.
Typecheck, production build and 15 CI policy/runner tests passed. The complete
serial Desktop run reported 623 passed, 13 skipped and one failure in the existing
terminal-count test: its nine mock terminal processes did not terminate within
the cleanup deadline. That test and the terminal implementation are unchanged
by this feature. Owned test descendants were explicitly stopped so the runner
could report the failure; this is not a fully green suite.
