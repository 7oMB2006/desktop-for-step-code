# Native Step Code extensions in a DFSC development profile

This source-development prototype runs one reviewed local Step package or standalone `.mjs` extension in one saved local conversation. Windows x64 uses the repository's `v030` pin (`ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`). The macOS selector uses `v018` (`5309624e5deff3d8fee031f0853fe7e07bc68801`). Stage the checkout selected for your platform and build with the repository's [source instructions](../README.md#build-from-source).

The pinned CLI loads the original factory with `--extension` and runs its Extension API in the dedicated JSONL RPC process. A local package keeps its `package.json`, `pi.extensions` paths and exclusions, and source files. DFSC passes the reviewed directory to Step Code for resource resolution. The [package fixture](../Desktop/scripts/fixtures/native-step-package/package.json) declares the standard `pi-package` keyword, a TypeScript hook, and an exact exclusion. The developer entrance accepts up to 128 package entries and 4 MiB, with package-relative declarations and regular files. This workflow is for extension-only packages without external runtime dependencies or links. It runs no install scripts.

Step Code's existing package manager handles CLI package sources and resource enablement. DFSC's ordinary Plugin Center continues to use its existing MCP, Hooks, frontend and broker paths. Windows Resident admission requires a dedicated CLI for external executable extensions. The developer profile selects that dedicated transport before starting the saved session and surfaces startup failures on that path.

## Set up the profile

Run these commands from `Desktop/`. Choose a fresh profile directory outside any regular DFSC or Step Code profile.

```text
corepack pnpm native-extension init <new-profile>
corepack pnpm native-extension launch <profile>
```

The first launch is disabled. Add a test workspace to this Desktop instance, configure a local test provider, and send a turn to create a saved conversation. Close this instance before editing the extension selection. `status` shows the profile's `sessions` directory. Use the `.jsonl` file for the conversation you want to bind. The manager reads the Step Code header and verifies the session and workspace again at runtime startup.

Review the complete extension file or local package directory. `fingerprint` prints the SHA-256 to pass to `install`. For packages the digest includes relative paths and the contents of all files in the directory, including excluded files. Every new revision starts disabled.

```text
corepack pnpm native-extension fingerprint <file.mjs-or-package-directory>
corepack pnpm native-extension install <profile> <saved-session.jsonl> <file.mjs-or-package-directory> <sha256>
corepack pnpm native-extension enable <profile> --trust-local-code
corepack pnpm native-extension status <profile>
corepack pnpm native-extension launch <profile>
```

The native process reads Step configuration from the `runtime` directory printed by `status`. For a local provider, use that directory's `models.json` and set `defaultProvider` and `defaultModel` in its `config.toml`. Use a dummy value for `apiKey` if your local OpenAI-compatible server ignores it. Reopen the bound conversation in Desktop to start its dedicated process. `status` reports the saved selection and digest. A successful launch and actual extension behavior must be checked in the conversation. Step Code stops startup if a selected extension fails to load. To apply source changes, install the new revision with its new digest and repeat the enable and launch steps.

To revoke, close this Desktop instance, run `disable`, and relaunch. To return to the previous reviewed digest, close Desktop, run `rollback`, then explicitly `enable` again when ready. The developer profile lock keeps ordinary commands from modifying the selection while the launcher is running. If the launcher is forcibly terminated, check that the Desktop instance and its CLI have exited before removing the stale `native-step-extension.lock` from that developer profile.

```text
corepack pnpm native-extension disable <profile>
corepack pnpm native-extension rollback <profile>
```

## Execution boundary

The developer launcher uses a separate Desktop profile. An enabled selection is bound to one history file, its session ID and its canonical workspace. The loaded file or package comes from the profile's content-addressed copy. DFSC rechecks its bytes before starting the CLI, disables extension discovery, and keeps project resource trust off in that process. Tool approval defaults to Step Code's Ask policy and uses Desktop's existing RPC UI. Remote access, Desktop Hooks, Project Memory and the desktop plugin broker are unavailable to the selected native process. Ordinary conversations still use the existing Desktop transport selection and regular Plugin Center workflow. This prototype covers the RPC confirmation surface. Terminal widgets and other TUI-only features are outside this scope.

Native code runs with the OS user's permissions. It can access files, subprocesses and the network available to that user. A separate process isolates runtime failures and provides no sandbox for malicious code. The extension process gets an allowlisted OS environment and its own Step configuration directory. DFSC supplies neither its Desktop account payload nor its collaboration or broker tokens to that process. Use local mock configuration without credentials when evaluating an extension.

## Offline verification

Run the suite from `Desktop/` with a built, patched CLI bundle. On Windows, point to the staged `runtime/step/dist/bundle/step.js` so the dedicated worker can use the staged Job files. On Linux, the suite can use the bundle from the isolated patched `v018` or `v030` upstream checkout. The command below is for a POSIX shell.

```sh
DFSC_NATIVE_STEP_TEST_ENTRY=/absolute/path/to/step.js node --import tsx --test tests/native-step-extension.test.ts
```

The real RPC test starts a loopback streaming provider and loads the same package in the standalone CLI and the DFSC saved-session entry. It checks the tool result seen by the provider and verifies that the excluded extension never runs. It covers acceptance and cancellation of an RPC confirmation, ownership of its response, the following turn, sibling sessions, other projects, failed extension startup, and the install, disable, upgrade and rollback flows. The suite skips the real RPC case if no bundle is supplied.
