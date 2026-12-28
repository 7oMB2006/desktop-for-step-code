import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [source, mode, ...extra] = process.argv.slice(2);
if (!source || !['--check', '--apply', '--verify'].includes(mode) || extra.length)
  throw new Error('Expected a v030 checkout and --check, --apply or --verify');
execFileSync(process.execPath, [fileURLToPath(new URL('../public-ed1d6c0/replay.mjs', import.meta.url)), source, mode, '--windows-release'],
  { stdio: 'inherit', windowsHide: true });
