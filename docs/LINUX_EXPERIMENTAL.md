# Linux x86_64 experimental archive

This local port starts at Desktop commit `6bb5801852dfbe3503fd856aacb01a4ffc8535dd`
(PR #270). It does not merge/rebase the old Linux draft or change the Windows
1.0.0 release. Default runtime remains v017, upstream
`29eb460780489801ce8afc8bffc1a2efae7cbded`, with the current verified Desktop patches.
No remote publication, push, PR, real OAuth or paid model calls are part of this work.

## Requirements and launch

Tested on Debian 13 x86_64, glibc 2.41, Linux 6.18.57. Other distributions and
older glibc versions are unverified. A graphical X11/Wayland session, Bash,
working Chromium user namespaces or correctly installed system sandbox helper,
and an unlocked Secret Service/KWallet system keyring are required. Do not use
`--no-sandbox`, `--disable-setuid-sandbox`, or a plaintext password store.

```sh
sha256sum DFSC-0.6.0-experimental-linux-x86_64.tar.gz
mkdir dfsc-test
 tar -xzf DFSC-0.6.0-experimental-linux-x86_64.tar.gz -C dfsc-test
./dfsc-test/linux-unpacked/dfsc
```

The archive includes native x64 Electron 44.4.5, Node 24.22.3, v017 runtime,
and node-pty 1.1.0 built for bundled Node. Linux private background-directory
identity also checks creation time to reject a replaced directory even when its
inode is immediately reused. No system Node installation is needed
to launch. This is an unsigned portable experimental archive, not an installer.
Linux automatic update operations are explicitly unavailable so Windows assets
cannot be offered as Linux updates. External application discovery, desktop
integration, distribution packaging and real account login remain outside acceptance.

## Rebuild

Use Node 24.22.3 x64 and the repository-pinned pnpm 9.15.9. Have a C/C++ compiler,
make, Python 3 and native library prerequisites for upstream dependencies.
Build entirely in a fresh writable checkout. Preserve lockfiles and TLS checks.
The cloud build used its existing HTTPS proxy with `NODE_USE_ENV_PROXY=1` and
`ELECTRON_GET_USE_PROXY=1`; these are environment-specific and not app settings.

```sh
git clone https://github.com/7oMB2006/desktop-for-step-code.git dfsc-linux
cd dfsc-linux
git switch -c experimental/linux-x64-270 6bb5801852dfbe3503fd856aacb01a4ffc8535dd
git apply /path/to/linux-x64.patch
git clone https://github.com/stepfun-ai/Step-Code.git Step-Code
git -C Step-Code checkout --detach 29eb460780489801ce8afc8bffc1a2efae7cbded
node scripts/apply-step-code-desktop-patch.mjs Step-Code patches/v017/step-code-desktop.patch
(cd Step-Code && corepack pnpm install --frozen-lockfile && corepack pnpm build:offline)
cd Desktop
corepack pnpm install --frozen-lockfile
node node_modules/electron/install.js
corepack pnpm typecheck
corepack pnpm build
corepack pnpm stage:runtime
node scripts/package-linux.mjs /absolute/writable/output
```

The recipe reproduces the build process; byte-identical tar output is not claimed
because generated artifacts and archive metadata contain timestamps. The
handoff SHA-256 identifies the actual accepted archive.

## Archive acceptance

Always extract the final tar into a new directory first. `DESKTOP_VERIFY_EXE`
checks against an existing build directory alone are insufficient.

```sh
mkdir /absolute/fresh-extract
tar -xzf /absolute/output/DFSC-0.6.0-experimental-linux-x86_64.tar.gz -C /absolute/fresh-extract
node scripts/verify-linux-package.mjs /absolute/fresh-extract/linux-unpacked
# Run in a disposable graphical/DBus session with a disposable unlocked keyring.
node scripts/verify-linux-archive.mjs /absolute/fresh-extract/linux-unpacked/dfsc /absolute/evidence/native
node scripts/verify-linux-negative.mjs /absolute/fresh-extract/linux-unpacked/dfsc /absolute/evidence/negative
```

`verify-linux-archive` uses the standard packaged executable, the current v017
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
unknown/absent backends, all allowed keyrings and Windows/macOS policy.

The handoff includes an archive fault-injection receipt: a separate copy of the
tar had only the main executable's mode changed to 0644. Its extracted normal
entry failed with EACCES while the untouched build directory remained executable.
The accepted archive was not altered. This is a simulated packaging regression,
not a claim that the final archive contains that defect.
