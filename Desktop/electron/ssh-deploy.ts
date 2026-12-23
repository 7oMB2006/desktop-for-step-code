import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SshDeployment } from '../src/ssh-workspace';

declare const DFSC_SSH_DIGESTS: Record<string, string>;
const digests = typeof DFSC_SSH_DIGESTS === 'undefined' ? {} : DFSC_SSH_DIGESTS;
const digestPattern = /^[a-f0-9]{64}$/;
const preamble = `set -eu
umask 077
PATH=/usr/bin:/bin
export PATH
test "$(id -u)" != 0 || exit 70
base="$HOME/.local/share/dfsc-ssh"
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) target=linux-x64 ;;
  Darwin:arm64) target=darwin-arm64 ;;
  *) exit 70 ;;
esac
installed=none
if test -e "$base" || test -L "$base"; then
  installed=manual
  if test ! -L "$base" && test -f "$base/.dfsc-managed-v1" && test -L "$base/current"; then
    installed=$(readlink "$base/current")
  fi
fi`;
export const probeDeployment = `${preamble}
printf '%s %s\\n' "$target" "$installed"`;

export function parseDeployment(result: string): SshDeployment {
  const match = /^(linux-x64|darwin-arm64) (manual|none|release-([a-f0-9]{64}))\r?\n$/.exec(result);
  if (!match) throw new Error('SSH_HOST_CHECK_OUTPUT');
  const target = match[1] as SshDeployment['target'];
  return { target, digest: digests[target], current: match[3],
    installed: match[3] ? 'managed' : match[2] === 'manual' ? 'manual' : 'none' };
}

export async function deploymentPayload(info: SshDeployment, digest: string, previous: string | undefined, path: string) {
  if (!info.digest || !digestPattern.test(digest) || digest !== info.digest || previous !== info.current
    || info.installed === 'manual' || previous === digest || typeof path !== 'string' || path.length > 4096
    || (!previous && !path.startsWith('/')) || /[\x00-\x1f\x7f]/.test(path)) throw new Error('SSH_DEPLOY_INVALID');
  const archive = await readFile(join(__dirname, 'ssh-hosts', `${info.target}.tgz`));
  if (createHash('sha256').update(archive).digest('hex') !== digest) throw new Error('SSH_DEPLOY_INVALID');
  // Only fixed targets and verified hex digests enter the shell. Project paths travel as stdin data.
  return { command: deploymentCommand(info.target, digest, previous), archive, header: JSON.stringify({ path, previous, digest }) + '\n' };
}

export function deploymentCommand(target: SshDeployment['target'], digest: string, previous?: string) {
  if (!['linux-x64', 'darwin-arm64'].includes(target) || !digestPattern.test(digest)
    || previous !== undefined && !digestPattern.test(previous)) throw new Error('SSH_DEPLOY_INVALID');
  return `${preamble}
test "$target" = ${target}
test "$installed" = ${previous ? `release-${previous}` : 'none'}
mkdir -p "$HOME/.local/share"
stage=$(mktemp -d "$HOME/.local/share/.dfsc-XXXXXXXX")
trap 'rm -f "$stage/host.tgz"' EXIT
IFS= read -r request
cat > "$stage/host.tgz"
if test "$target" = linux-x64; then
  actual=$(sha256sum < "$stage/host.tgz")
else
  actual=$(shasum -a 256 < "$stage/host.tgz")
fi
test "\${actual%% *}" = ${digest}
mkdir "$stage/runtime"
tar -xzf "$stage/host.tgz" -C "$stage/runtime"
printf '%s' "$request" | "$stage/runtime/node/node" "$stage/runtime/ssh-host.cjs" provision
rm -f "$stage/host.tgz"
rmdir "$stage" 2>/dev/null || :`;
}
