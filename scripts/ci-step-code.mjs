import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, readRuntimeBaseline, residentRuntimeBaseline } from '../Desktop/scripts/runtime-baseline.mjs';

// CI never selects a checkout from the caller's staging environment.
const [operation = 'all', target, destination, ...extra] = process.argv.slice(2);
if (!['fetch', 'patch', 'all'].includes(operation)) throw new Error('Expected fetch, patch or all');
if (extra.length || target !== undefined && !['v018', residentRuntimeBaseline, candidateRuntimeBaseline].includes(target))
  throw new Error('Expected an explicit v018, v018-resident or v030-candidate control');
if (destination !== undefined && (!isAbsolute(destination) || operation !== 'all')
  || target === candidateRuntimeBaseline && !destination)
  throw new Error('Use all with a fresh absolute destination for an isolated checkout');
const upstream = destination ?? 'Step-Code';
if (operation !== 'patch' && lstatSync(upstream, { throwIfNoEntry: false }))
  throw new Error('CI requires a new Step-Code checkout');
const { manifest, patchFile } = target === undefined
  ? await readRuntimeBaseline(defaultRuntimeBaseline)
  : await readRuntimeBaseline(target, { allowCandidate: target === candidateRuntimeBaseline });
const git = (...args) => execFileSync('git', ['-C', upstream, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
});
if (operation !== 'patch') {
  // Reserve the destination exclusively after reading the pin.
  mkdirSync(upstream);
  execFileSync('git', ['init', upstream], { stdio: 'inherit' });
  git('config', 'core.autocrlf', 'false');
  git('remote', 'add', 'origin', 'https://github.com/stepfun-ai/Step-Code.git');
  git('fetch', '--depth', '1', '--no-tags', 'origin', manifest.commit);
  git('checkout', '--detach', 'FETCH_HEAD');
}
if (git('rev-parse', 'HEAD').trim() !== manifest.commit) throw new Error('Unexpected Step Code revision');
if (operation !== 'fetch') {
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./apply-step-code-desktop-patch.mjs', import.meta.url)),
    upstream, fileURLToPath(new URL(`../${patchFile}`, import.meta.url)),
  ], { stdio: 'inherit' });
  execFileSync('git', ['-C', upstream, 'diff', '--check'], { stdio: 'inherit' });
}
