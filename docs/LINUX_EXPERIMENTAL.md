# Linux x86_64 experimental archive

This port restores the previous Linux work on Desktop main at
`c1844945d14c3d6c413bdaf6a0d903fbfa70b0dd` (PR #293). It uses the same default
v018 runtime as Windows and macOS, pinned to upstream
`5309624e5deff3d8fee031f0853fe7e07bc68801` with the Desktop patches.

## Requirements and launch

The development build uses Debian 13 x86_64 and glibc 2.41. A graphical session
and a working Chromium sandbox are required. The integrated terminal normally
uses Bash without loading personal startup files or writing shell history.
Distro and glibc compatibility require separate checks.

```sh
sha256sum DFSC-1.0.5-experimental-linux-x86_64.tar.gz
mkdir dfsc-test
tar -xzf DFSC-1.0.5-experimental-linux-x86_64.tar.gz -C dfsc-test
./dfsc-test/linux-unpacked/dfsc
```

The archive includes native x64 Electron 44.4.5, Node 24.22.3, the v018 runtime,
and node-pty 1.1.0 built for bundled Node. Linux private background-directory
identity also checks creation time to reject a replaced directory even when its
inode is immediately reused. No system Node installation is needed
to launch. This is an unsigned, portable experimental archive.
Closing the main Linux window goes through the app's quit flow. Linux offers
the system default for opening files and manual release discovery for updates.
Installer downloads and in-app installs remain unavailable on Linux.

An empty Linux profile can open before a keyring has been configured. Use
**Check secure storage** in the sign-in UI to check Secret Service or KWallet.
The app checks again before starting sign-in and requires a secure backend to
store credentials. Existing credentials require access to the keyring at startup.

## Rebuild

Use Node 24.22.3 x64 and the repository-pinned pnpm 9.15.9. Have a C/C++ compiler,
make, Python 3 and native library prerequisites for upstream dependencies.
Build in a fresh writable checkout of the integrated Linux branch. Preserve
lockfiles and TLS checks.
The cloud build used its existing HTTPS proxy with `NODE_USE_ENV_PROXY=1` and
`ELECTRON_GET_USE_PROXY=1`; these are environment-specific and not app settings.

```sh
node scripts/ci-step-code.mjs
(cd Step-Code && corepack pnpm install --frozen-lockfile && corepack pnpm build:offline)
cd Desktop
corepack pnpm install --frozen-lockfile
node node_modules/electron/install.js
corepack pnpm typecheck
corepack pnpm build
corepack pnpm stage:runtime
node scripts/package-linux.mjs /absolute/writable/output
```

Generated artifacts and archive metadata can contain timestamps. Use the
candidate's SHA-256 to identify the exact archive being tested.

## Archive acceptance

Always extract the final tar into a new directory first. `DESKTOP_VERIFY_EXE`
checks against an existing build directory alone are insufficient.

```sh
mkdir /absolute/fresh-extract
tar -xzf /absolute/output/DFSC-1.0.5-experimental-linux-x86_64.tar.gz -C /absolute/fresh-extract
node scripts/verify-linux-package.mjs /absolute/fresh-extract/linux-unpacked
# Run in a disposable graphical/DBus session with a disposable unlocked keyring.
node scripts/verify-linux-archive.mjs /absolute/fresh-extract/linux-unpacked/dfsc /absolute/evidence/native
node scripts/verify-linux-negative.mjs /absolute/fresh-extract/linux-unpacked/dfsc /absolute/evidence/negative
```

`verify-linux-archive` uses the standard packaged executable, the bundled
runtime, local OpenAI-compatible SSE fixtures and synthetic credentials. It
checks native PTY, encrypted credential migration, 0600 mode, clean exits and
conversation recovery after restarting the same isolated profile. Playwright
must explicitly set `chromiumSandbox: true`; its default disables Chromium's
sandbox. Assertions check renderer isolation, absence of `--no-sandbox`, and
Linux renderer `NoNewPrivs=1`/`Seccomp=2`.

`verify-linux-negative` launches the same executable requesting the basic
password store, confirms startup refuses credential access, leaves the
synthetic migration source untouched, and writes no encrypted credential file.
Unit tests additionally cover an encryption-available `basic_text` backend,
unknown/absent backends, allowed keyrings, the empty-profile exception, and
Windows/macOS policy. Targeted Linux process tests exercise PTY session cleanup
separately from the packaged GUI checks. The historical Linux workflow from #106
used an older runtime and package entry point. This branch keeps current main's
workflow and the executable Linux checks can be run locally.
