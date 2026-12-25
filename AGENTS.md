# Desktop for Step Code

## Project Boundary

- Windows is the primary development platform. macOS follows Windows and does not lead feature development. The dedicated Mac agent owns macOS adaptation, native verification, PRs, and release work.
- Preserve cross-platform compatibility in shared code. Hand off outstanding macOS checks to the Mac agent; lack of local Mac hardware or native macOS results must not block local Windows development or handoff. Required CI and native verification for joint releases still apply.
- This repository contains the desktop client in `Desktop/`. Windows x64 and macOS Apple Silicon share the Desktop source and runtime pin for joint releases. Build and verify each platform natively; see `docs/MACOS.md` and `docs/RELEASE.md`.
- `Step-Code/` is a separate upstream checkout and is intentionally excluded from this repository.
- Preserve platform behavior and renderer isolation. Do not import work from the separately maintained Linux branch or change the runtime pin as an incidental edit. WSL is not a dependency.
- The macOS 0.6.0 port's PR #163 freeze and the separate Workflow [III] authorization were specific to those historical scopes; see `docs/PLATFORM_HANDOFF.md`. They do not freeze current `main`.
- Preserve changes already present in the Step Code checkout. Do not edit it unless an integration need requires a narrowly scoped change.

## Delivery Intent

- “Release 级别 PR”, “合入后发版” and “这版要发” mean the change is intended to ship after merge. Keep the product change in the title and include its version bump, user-facing notes, target platforms and verification gaps in the same PR. Do not default to a separate release PR or bump every feature PR.
- Check both the target branch and the last published tag for release-only changes. Follow `docs/VERSIONING.md` and `docs/RELEASE.md`: scale verification to risk, reuse applicable evidence, and keep required CI and actual artifact checks. Historical release procedures are not standing requirements.
- Merge, tagging and public distribution require their own authorization. Windows normally ships first; involve the Mac agent for shared release risks, not every Windows iteration.

## Runtime Boundary

- Before upgrading the Step Code CLI baseline or changing Resident admission or fallback policy, follow [the baseline upgrade checklist](docs/CLI_BASELINE_UPGRADE.md). On Windows, verify both per-session CLI and actual Resident execution before promoting the candidate. A successful CLI fallback is not Resident coverage.
- The Electron main process owns the Step Code child process and its JSONL RPC stream.
- The renderer must not receive Node.js access or filesystem access. Use the typed preload bridge and narrow IPC handlers.
- Store desktop-owned Step Code configuration, credentials, and sessions under Electron's `userData` directory. Never fall back to the user's personal Step Code profile.
- Do not log or display credentials, cookies, or raw child-process environment values.

## Development

- Run the desktop from `Desktop/` using `corepack pnpm dev`; stage its runtime first.
- Run type checks, protocol tests, and Electron acceptance tests before considering runtime integration complete.
- Read `docs/VERIFICATION.md` before claiming release readiness; local fixture tests do not establish real model acceptance.
- Do not add AI-client co-author attribution to commits.
- Follow `DESIGN.md` for shared UI components, including animated disclosures and form focus states. Input, textarea and composite-field focus indicators must remain fully visible on all four sides and rounded corners; reserve space inside clipping/scroll containers and verify focused controls in light/dark and narrow layouts. Never hide the focus indicator to mask clipping.

## CI Triage

- Investigate the first failing job without waiting for the aggregate check. Distinguish runner allocation failures from test failures; inspect the evidence before retrying.
- Reproduce the smallest relevant check on the failing platform and in the failing mode. A source pass does not verify a packaged failure.
- Report targeted results separately from required CI. Follow `docs/CI.md` for reruns and candidate reuse; do not weaken acceptance gates to obtain green CI.

## Desktop Automation

- Development and acceptance automation must run in the background by default: do not show test windows, take desktop focus, move the physical pointer, or send system-wide input. Run ordinary GUI development launches only when requested. Use an isolated test profile and the background acceptance launcher; minimizing, making a window transparent, or hiding it after launch does not count.
- Tests requiring native dialogs, a visible desktop, OS focus, or physical input must declare that requirement and refuse an accidental launch. Obtain the owner's explicit approval for this run before using their desktop, naming the machine, reason and estimated duration. A mode flag is not authorization.
- If background operation is unsupported, stop and report it or use an isolated CI runner with no user's desktop attached. Do not switch to foreground automatically, skip required assertions, or report weaker evidence as equivalent. GitHub-hosted native CI may explicitly retain its isolated interactive coverage; local shells and self-hosted runners do not inherit that allowance.

## Windows Package Handoff

- Follow `docs/ARTIFACT_LIFECYCLE.md` for generated profiles, scratch output, retained evidence and preview-package ownership. Honor locally configured package retention, protect actively referenced or explicitly retained packages, and obtain authorization before deleting older artifacts.
- Honor the machine's ignored local build-output override. Resolve output paths before building; do not place large local preview packages in the system temporary directory or silently fall back to an unapproved drive.
- Acceptance scripts and demos must create disposable profiles through `Desktop/scripts/test-profile.mjs`, close their owned processes before cleanup, and keep formal application credentials and sessions separate. Installer residue tests require a disposable account or VM and `--disposable-account`; never erase pre-existing state to prepare a test.

- Unless the owner explicitly opts out for a particular build, a requested Windows acceptance package includes updating the existing primary desktop `Desktop for Step Code.lnk` after package verification passes. This is standing authorization; do not require a separate shortcut-update request.
- Inspect and back up that exact shortcut before editing. Point its target, working directory and icon to the newly verified package's `win-unpacked` executable, then read the saved shortcut back to verify all three fields and that the executable exists.
- Preserve existing launch arguments, profile selection, hotkey and window style. Do not introduce demo arguments, profile overrides or credential/configuration changes as part of redirecting the shortcut.
- Updating the shortcut does not switch an already-running single-instance application. Do not close or restart the owner's application, run the installer or delete the previous package without separate authorization; report when the old app is still running.
