# Desktop acceptance modes

Run automation with a disposable profile created by `Desktop/scripts/test-profile.mjs`.
The shared `Desktop/scripts/desktop-acceptance.mjs` launcher defaults to `background`.
It inspects the actual source entry or packaged `app.asar` before starting Electron.
Old releases, arbitrary bootstrap scripts, and unsupported switches fail before
launch. Do not bypass this check by launching the executable directly.

The application also defaults to hidden when given a test profile. Its host
windows are born hidden, not transparent, minimized or subsequently hidden.
The startup handoff, activation, single-instance notification and reopening
cannot show them. Native dialogs, external shell opens and native menus are
blocked; a fixture can stub their results, but that does not verify the OS
dialog, menu, file opening, clipboard, pointer or system focus. An ordinary
application launch with no test profile and no acceptance mode is unchanged.

| Mode | Allowed use |
| --- | --- |
| Unset or `background` | Renderer/IPC work with no visible native window. |
| `foreground` | Only following the owner's approval for this run. Set `DESKTOP_ACCEPTANCE_FOREGROUND_APPROVAL` to a JSON object containing the current `machine` (hostname), `reason` and integer `estimatedMinutes`. The launcher checks the declaration; it does not grant permission. |
| `isolated-ci` | Explicit GitHub-hosted CI only. Preserves existing native checks and the historical `DESKTOP_TEST_NO_FOCUS` behavior on those runners. It is not a local fallback. |

The full `verify-electron`, tray, MiniChat, cross-repository
`verify-plugin-broker-workflows`, floating frontend
(`verify-plugin-frontends --floating` or Windows `--with-update`), installer,
timing-sensitive packaged cold submission, and intentionally invalid resident
startup probes require a visible-capable route.
Run them only with the necessary authorization and applicable disposable
environment. Source overrides that inject an alternate Electron entry are not
approved by the background contract. The injected `verify-task-workspaces`
fixture only runs on isolated GitHub-hosted CI. On Windows the cold-submission
fixture's hidden renderer sampled frames about once per second, allowing its held MCP
gate to time out; it must not run with altered assertions in background mode.

## Coverage

- From `Desktop/`, run `node scripts/verify-background-desktop.mjs` after building
  and staging. It opens the marketplace through the hidden renderer, tests a
  second instance and relaunch, and on Windows observes the owned processes with
  Win32 show/foreground events and HWND enumeration. The observer sends no input.
  Results are written to `test-results/background-desktop/<source-or-package>/`.
- Set `DESKTOP_VERIFY_EXE` to a newly built unpacked candidate to run the same
  test against its native executable. `package-verification.mjs` records the
  contract in its integrity receipt; the bundled resident verification launcher
  requires matching executable and app archive hashes and starts hidden.
- Host scripts using the contract include startup/profile lifecycle, settings,
  plugin host settings/authorization, surfaces, frontend capabilities, reload,
  update, plugin session startup/cold start, published resident marketplace,
  the packaged cold submission and runtime candidate checks, and the in-repo
  Text Workbench and speech examples. Registration is not evidence that every
  scenario was executed in background mode. Historically visible or injected
  variants may still require isolated CI.
- The local browser-based market fixture (`verify-plugin-center.mjs`) runs in
  headless Chromium, not the native packaged application.
- Existing scripts that still call Playwright Electron directly, standalone
  PowerShell demonstrations, previously built launchers, and external tools
  are not covered by the launcher preflight. In particular, the native official
  HTTPS market installation check is `integration/verify-dfsc-github.mjs` in
  `7oMB2006/dfsc-community-plugins` (market PR #22); DFSC host PR #294 invokes
  that external script from its `verify-github-marketplace-https` composite
  action at a pinned marketplace commit. It needs separate adoption and
  verification in those repositories/branches. This change does not modify them.
