#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  unpacked|installed|zip-extracted) route="$1" ;;
  *) echo 'Specify the verified unpacked, installed or zip-extracted package route.' >&2; exit 2 ;;
esac
test "${RUNNER_ENVIRONMENT:-}" = github-hosted
: "${DESKTOP_VERIFY_EXE:?}" "${DFSC_PACKAGED_RUNTIME:?}" "${FIXTURE_SOURCE:?}" "${FIXTURE_PREPARED:?}"
evidence="$RUNNER_TEMP/dfsc-native-step-evidence"
result="$evidence/$route-verification.txt"
test -f "$DESKTOP_VERIFY_EXE"
test -f "$DFSC_PACKAGED_RUNTIME/manifest.json"

# Use Node path semantics on both hosts. Checking for a directory must not
# invoke Electron's userData getter, which can create its default path.
assert_default_profile_absent() {
  node --input-type=module - <<'NODE'
import { lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const root = process.platform === 'win32' ? process.env.APPDATA : join(homedir(), 'Library', 'Application Support');
if (!root || !['win32', 'darwin'].includes(process.platform)) throw new Error('Expected a native acceptance runner');
try {
  lstatSync(join(root, 'Desktop for Step Code'));
  throw new Error('Default Desktop userData must be absent for packaged acceptance');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
NODE
}

assert_default_profile_absent
printf 'defaultUserDataBefore=absent\n' > "$result"
failed=0
record() {
  local name="$1"
  shift
  if "$@"; then
    printf '%s=passed\n' "$name" >> "$result"
  else
    printf '%s=failed\n' "$name" >> "$result"
    failed=1
  fi
  assert_default_profile_absent
}
record CLI node --import tsx scripts/verify-native-step-extension-dependencies.ts --packaged-runtime "$DFSC_PACKAGED_RUNTIME" "$FIXTURE_SOURCE" "$FIXTURE_PREPARED"
export DFSC_NATIVE_STEP_EVIDENCE="$evidence/$route-dev.json"
record developer node --import tsx scripts/verify-native-step-extension-electron.ts "$FIXTURE_SOURCE" "$FIXTURE_PREPARED"
export DFSC_NATIVE_STEP_EVIDENCE="$evidence/$route-market.json"
record marketplace node --import tsx scripts/verify-native-step-extension-electron.ts "$FIXTURE_SOURCE" "$FIXTURE_PREPARED" --market
printf 'defaultUserDataAfter=absent\n' >> "$result"
exit "$failed"
