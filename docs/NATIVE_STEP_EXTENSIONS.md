# Local native Step Code extensions

## Local packages in the Desktop plugin center

Open **Plugins → Native Step extensions → Install or upgrade from folder** and choose the original package directory. Desktop uses the Step CLI's package-relative `package.json` → `pi.extensions` selection. Local extension-only directories are supported. The ordinary marketplace continues to install its existing DFSC plugins. The native tab has no online catalog, archive importer or package-script runner.

For packages with dependencies, prepare the directory outside Desktop with the project's npm v3 lockfile and an already populated npm cache:

```sh
npm ci --offline --omit=dev --ignore-scripts --no-bin-links
```

Desktop checks the declared npm ranges, locked versions and integrity fields against the flat materialized runtime dependency tree. The SHA-256 in the UI covers the source, lock and installed bytes. The offline npm preparation verifies tarball integrity against the lock. The Desktop digest identifies the exact snapshot reviewed for authorization. Linked directories, install lifecycle scripts and common native binaries or build files are rejected. The original selected folder stays untouched.

Imports and revision switches are disabled by default. Select one saved local conversation and choose **Review and enable**. Review the exact version, digest, local source and workspace in the confirmation. Use **Open assigned conversation** to start the dedicated CLI. Model settings belong in the separate Step configuration folder linked on the card. Configure a model there before sending a prompt. Desktop does not project its account, provider keys, MCP plugins, browser grants or plugin-host credentials to this CLI. Static desktop instructions can still apply to the selected conversation. RPC confirmation, select, input and notifications are supported entry points. Custom TUI integrations and remote or scheduled ownership of this conversation are outside this flow.

A native extension runs with the operating system permissions of the Desktop user. Process and configuration isolation limit accidental sharing and faults. The extension can still read files or use the network as that user. Review its source and dependencies before authorizing it.

For an active assignment, switch the main window and MiniChat away, finish any work or approvals, then choose **Close idle runtime**. Desktop checks the runtime has stopped before allowing changes. Disable and reopen to return to the ordinary route. A changed installed snapshot is refused before execution. To recover, disable or select and explicitly authorize an intact historical revision. Uninstall removes only the managed snapshots and assignment. The original directory, conversation and separate Step settings are preserved.

## Developer profile

The developer profile runs one reviewed local Step package or standalone `.mjs` extension in one saved local conversation. Windows x64 uses the repository's `v030` pin (`ed1d6c0a8b6323ec6b0053acafe8b02e1b7e7239`). The macOS selector uses `v018` (`5309624e5deff3d8fee031f0853fe7e07bc68801`). Stage the checkout selected for your platform and build with the repository's [source instructions](../README.md#build-from-source).

The pinned CLI loads the original factory with `--extension` and runs its Extension API in the dedicated JSONL RPC process. A local package keeps its `package.json`, `pi.extensions` paths and exclusions, source files, and any admitted local dependencies. DFSC passes the reviewed directory to Step Code for resource resolution. The [package fixture](../Desktop/scripts/fixtures/native-step-package/package.json) declares the standard `pi-package` keyword, a TypeScript hook, and an exact exclusion. The package limit is 128 entries and 4 MiB, including dependencies. The prototype accepts extension-only packages with package-relative declarations and regular files.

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

The **Context → Status** view shows the package name, digest prefix and dedicated CLI route for the running conversation. The same profile can be launched with a compatible unpacked Desktop executable using `corepack pnpm native-extension launch <profile> <absolute-executable>`. On macOS, pass the executable inside `Contents/MacOS`.

To revoke, close this Desktop instance, run `disable`, and relaunch. To return to the previous reviewed digest, close Desktop, run `rollback`, then explicitly `enable` again when ready. The developer profile lock keeps ordinary commands from modifying the selection while the launcher is running. If the launcher is forcibly terminated, check that the Desktop instance and its CLI have exited before removing the stale `native-step-extension.lock` from that developer profile.

```text
corepack pnpm native-extension disable <profile>
corepack pnpm native-extension rollback <profile>
```

## Execution boundary

The developer launcher uses a separate Desktop profile. An enabled selection is bound to one history file, its session ID and its canonical workspace. The loaded file or package comes from the profile's content-addressed copy. DFSC rechecks its bytes before starting the CLI, disables extension discovery, and keeps project resource trust off in that process. Tool approval defaults to Step Code's Ask policy and uses Desktop's existing RPC UI. Remote access, Desktop Hooks, Project Memory and the desktop plugin broker are unavailable to the selected native process. Ordinary conversations still use the existing Desktop transport selection and regular Plugin Center workflow. This prototype covers the RPC confirmation surface. Terminal widgets and other TUI-only features are outside this scope.

Native code runs with the OS user's permissions. It can access files, subprocesses and the network available to that user. A separate process isolates runtime failures and provides no sandbox for malicious code. The extension process gets an allowlisted OS environment and its own Step configuration directory. DFSC supplies neither its Desktop account payload nor its collaboration or broker tokens to that process. Use local mock configuration without credentials when evaluating an extension.

## Prepare dependencies offline

DFSC consumes a reviewed, already materialized package directory. The developer authorizes dependency acquisition separately from runtime execution. Run npm in a fresh copy of the package using a cache you populated with the reviewed artifacts. These commands show the official `with-deps` example's single runtime dependency. The original `index.ts`, `package.json` and `package-lock.json` are copied unchanged.

```sh
npm cache add --cache /absolute/npm-cache --ignore-scripts https://registry.npmjs.org/ms/-/ms-2.1.3.tgz
cd '/absolute/work/扩展 with deps'
npm ci --cache /absolute/npm-cache --offline --ignore-scripts --omit=dev --no-audit --no-fund --no-bin-links
```

npm checks the lock's tarball integrity during preparation. DFSC checks the v3 lock, installed package names and versions, and that each installed version satisfies both the manifest and lock requirements. It pins the original lock and every materialized file in the reviewed digest and rechecks that digest at launch. A missing dependency fails before DFSC starts Step. This prototype accepts packages locked to npmjs.org tarballs with SHA-512 integrity. It rejects links, nested dependency trees, unlisted packages, native addons and lock entries that require an installation script. DFSC executes no npm commands or lifecycle scripts.

## Offline verification

Run the suite from `Desktop/` with a built, patched CLI bundle. On Windows, point to the staged `runtime/step/dist/bundle/step.js` so the dedicated worker can use the staged Job files. On Linux, the suite can use the bundle from the isolated patched `v018` or `v030` upstream checkout. The command below is for a POSIX shell.

```sh
DFSC_NATIVE_STEP_TEST_ENTRY=/absolute/path/to/step.js node --import tsx --test tests/native-step-extension.test.ts
```

The real RPC test starts a loopback streaming provider and loads the same package in the standalone CLI and the DFSC saved-session entry. It checks the tool result seen by the provider and verifies that the excluded extension never runs. It covers acceptance and cancellation of an RPC confirmation, ownership of its response, the following turn, sibling sessions, other projects, failed extension startup, and the install, disable, upgrade and rollback flows. The suite skips the real RPC case if no bundle is supplied.

The dependency check takes the stock Step entry from an unmodified upstream checkout, the DFSC-patched Step entry, the official example directory and the prepared copy. The upstream example is `packages/coding-agent/examples/extensions/with-deps` at both pins. With `v018` on Linux, use the stock unbundled `apps/cli/dist/main.js` entry. With `v030`, the stock `packages/coding-agent/dist/bundle/step.js` works on Linux. The equivalent DFSC bundle is staged under `runtime/step/dist/bundle/step.js`. The check compares the unchanged source and manifests, tests a clear failure when `ms` is absent, and verifies that rollback restores the same reviewed dependency tree in a disabled state. After explicitly enabling that revision, `parse_duration("1.5s")` must return `1500` milliseconds.

```sh
node --import tsx scripts/verify-native-step-extension-dependencies.ts \
  '/absolute/stock/step.js' '/absolute/desktop/runtime/step/dist/bundle/step.js' \
  '/absolute/Step-Code/packages/coding-agent/examples/extensions/with-deps' '/absolute/work/扩展 with deps'
```

The Electron smoke runner uses the background acceptance launcher and creates its own profile and workspace with spaces and non-ASCII names. It uses the official package for the duration tool and a separate synthetic extension for confirmation. It checks the renderer status, disabled restart, approval denial, MCP handshake, CLM session identity, process exit and a refused extension startup with no ordinary replay. For a source build, omit `DESKTOP_VERIFY_EXE`. For an unpacked package, set it to the executable, using the native Windows or macOS build on that operating system. No account or production profile is needed.

```powershell
$env:DESKTOP_VERIFY_EXE = 'C:\test builds\验证\win-unpacked\Desktop for Step Code.exe'
node --import tsx scripts/verify-native-step-extension-electron.ts 'C:\Step-Code\packages\coding-agent\examples\extensions\with-deps' 'C:\test builds\扩展 with deps'
```

```sh
DESKTOP_VERIFY_EXE='/absolute/test builds/验证/Desktop for Step Code.app/Contents/MacOS/Desktop for Step Code' \
  node --import tsx scripts/verify-native-step-extension-electron.ts '/absolute/Step-Code/packages/coding-agent/examples/extensions/with-deps' '/absolute/work/扩展 with deps'
```

## Native package acceptance

The [native package workflow](../.github/workflows/native-step-package-acceptance.yml) runs for relevant pull requests to `main`. It records the PR head, target base and tested commit. It checks out the exact head when it already has the combined tree and tests the GitHub merge result when the trees differ. Each job stages the platform's pinned upstream and builds unsigned packages on GitHub-hosted Windows x64 and macOS ARM64. Windows verifies the NSIS payload, performs a per-user install on a disposable runner, and checks the installed and unpacked executables. macOS verifies the distribution ZIP and runs its extracted app. Outputs are limited to checksums and test evidence. The workflow uses read-only checkout without persisted credentials.

Both the developer and market routes use a loopback model fixture and an isolated profile. The smoke checks the original `with-deps` tool result, local trust and dependencies, approval and denial, RPC confirmation and cancellation, the next turn, disable and restart, and failure without replay. Windows verifies dedicated CLI and child exit through its Job. The ordinary Git marketplace regression uses an offline local Git repository.

### Windows x64 local reproduction

Use a clean isolated checkout, PowerShell 7, Node `24.16.0`, Corepack and full 7-Zip. Set `DFSC_NATIVE_SCRATCH` to an existing canonical build directory outside the checkout, using the machine's configured build output location. The `nsis package` and `扩展 with deps` paths must be fresh. This local route launches the unpacked executable whose bytes are checked against the NSIS payload. The hosted job performs the per-user installer step.

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$root = (Get-Location).Path
$scratch = $env:DFSC_NATIVE_SCRATCH
$fixture = Join-Path $scratch '扩展 with deps'
$cache = Join-Path $scratch 'fixture npm cache'
$package = Join-Path $scratch 'nsis package'
corepack enable pnpm
node scripts/ci-step-code.mjs
node scripts/ci-canvas-prebuild.mjs (Join-Path $scratch 'canvas')
$env:npm_config_canvas_local_prebuilds = Join-Path $scratch 'canvas'
Set-Location Step-Code
corepack pnpm install --frozen-lockfile
corepack pnpm build:offline
Set-Location $root
node scripts/prepare-native-step-fixture.mjs (Join-Path $root Step-Code) $fixture
npm cache add --cache $cache --ignore-scripts https://registry.npmjs.org/ms/-/ms-2.1.3.tgz
Set-Location -LiteralPath $fixture
npm ci --cache $cache --offline --ignore-scripts --omit=dev --no-audit --no-fund --no-bin-links
Set-Location (Join-Path $root Desktop)
$env:electron_config_cache = Join-Path $scratch 'electron cache'
corepack pnpm install --frozen-lockfile
node ../scripts/ci-electron-prebuild.mjs $env:electron_config_cache
node node_modules/electron/install.js
corepack pnpm build
corepack pnpm stage:runtime --ci-default
node scripts/package-verification.mjs $package
$env:DESKTOP_VERIFY_EXE = Join-Path $package 'package/win-unpacked/Desktop for Step Code.exe'
$runtime = Join-Path $package 'package/win-unpacked/resources/runtime'
$original = Join-Path $root 'Step-Code/packages/coding-agent/examples/extensions/with-deps'
$env:DFSC_NATIVE_STEP_EVIDENCE = Join-Path $scratch 'windows-electron.json'
node --import tsx scripts/verify-native-step-extension-dependencies.ts --packaged-runtime $runtime $original $fixture
node --import tsx scripts/verify-native-step-extension-electron.ts $original $fixture
$env:DFSC_NATIVE_STEP_TEST_ENTRY = Join-Path $runtime 'step/dist/bundle/step.js'
node --import tsx --test --test-concurrency=1 tests/native-step-extension.test.ts tests/clm-runtime.test.ts
```

### macOS ARM64 local reproduction

Use a clean isolated checkout on Apple Silicon with command-line developer tools, Node `24.16.0` and Corepack. Run the smoke in a disposable macOS account with an unlocked test Keychain for Electron safeStorage. Set `DFSC_NATIVE_SCRATCH` to an existing build directory outside the checkout. Start in the repository root. The extracted app stays in that scratch directory.

```bash
set -e
test "$(uname -m)" = arm64
root="$PWD"
scratch="${DFSC_NATIVE_SCRATCH:?Set a canonical build directory outside the checkout}"
fixture="$scratch/扩展 with deps"
cache="$scratch/fixture npm cache"
corepack enable pnpm
node scripts/ci-step-code.mjs
node scripts/ci-canvas-prebuild.mjs "$scratch/canvas"
export npm_config_canvas_local_prebuilds="$scratch/canvas"
(cd Step-Code && corepack pnpm install --frozen-lockfile && corepack pnpm build:offline)
node scripts/prepare-native-step-fixture.mjs "$root/Step-Code" "$fixture"
npm cache add --cache "$cache" --ignore-scripts https://registry.npmjs.org/ms/-/ms-2.1.3.tgz
(cd "$fixture" && npm ci --cache "$cache" --offline --ignore-scripts --omit=dev --no-audit --no-fund --no-bin-links)
cd Desktop
export electron_config_cache="$scratch/electron cache"
corepack pnpm install --frozen-lockfile
node ../scripts/ci-electron-prebuild.mjs "$electron_config_cache"
node node_modules/electron/install.js
corepack pnpm build
corepack pnpm stage:runtime --ci-default
node scripts/package-macos.mjs
node scripts/verify-macos-package.mjs
node scripts/prepare-macos-release.mjs
version="$(node -p 'require("./package.json").version')"
archive_dir="$PWD/release/v$version"
(cd "$archive_dir" && shasum -a 256 -c SHA256SUMS-macos-arm64.txt)
mkdir "$scratch/验证 macOS app"
ditto -x -k "$archive_dir/Desktop.for.Step.Code.$version.arm64.zip" "$scratch/验证 macOS app"
bundle="$scratch/验证 macOS app/Desktop for Step Code.app"
node scripts/verify-macos-package.mjs "$bundle"
export DESKTOP_VERIFY_EXE="$bundle/Contents/MacOS/Desktop for Step Code"
runtime="$bundle/Contents/Resources/runtime"
original="$root/Step-Code/packages/coding-agent/examples/extensions/with-deps"
export DFSC_NATIVE_STEP_EVIDENCE="$scratch/macos-electron.json"
node --import tsx scripts/verify-native-step-extension-dependencies.ts --packaged-runtime "$runtime" "$original" "$fixture"
node --import tsx scripts/verify-native-step-extension-electron.ts "$original" "$fixture"
DFSC_NATIVE_STEP_TEST_ENTRY="$runtime/step/dist/bundle/step.js" \
  node --import tsx --test --test-concurrency=1 tests/native-step-extension.test.ts tests/clm-runtime.test.ts
```

### Reproduce the marketplace smoke

Use the same staged runtime, official `with-deps` fixture, isolated test profile and background packaged Electron launcher as above. Add `--market` to the end of the smoke command:

```sh
node --import tsx scripts/verify-native-step-extension-electron.ts '/absolute/official with-deps' '/absolute/prepared with-deps' --market
```

Set `DESKTOP_VERIFY_EXE` for the built artifact, `DFSC_NATIVE_STEP_EVIDENCE` for a JSON report and optionally `DFSC_NATIVE_STEP_MARKET_SCREENSHOT` for a screenshot of the synthetic profile. The automation supplies the native directory picker and message-box answers to exercise the renderer, preload and main-process management path in the background. Native picker presentation and window focus require platform UI verification. Run the same command with the native Windows NSIS-installed and unpacked executables and the native macOS ZIP-extracted app after review.
