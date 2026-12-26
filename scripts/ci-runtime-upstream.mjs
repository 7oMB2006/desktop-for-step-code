import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { candidateRuntimeBaseline, defaultRuntimeBaseline, readRuntimeBaseline, rollbackRuntimeBaseline, windowsReleaseBaseline } from '../Desktop/scripts/runtime-baseline.mjs';
import inventory from './ci-windows-upstream.json' with { type: 'json' };
import { mkdtemp } from '../Desktop/scripts/test-profile.mjs';

// Keep the native step in every job, including both halves of the split Ultra suite.
export function windowsUpstreamGroups(baseline, stage, suites = inventory) {
  assert.ok([rollbackRuntimeBaseline, candidateRuntimeBaseline, windowsReleaseBaseline].includes(baseline), 'Unknown Windows test baseline');
  const groups = Object.entries(suites).map(([name, files]) => {
    assert.ok(Array.isArray(files) && files.length && files.every(file =>
      typeof file === 'string' && /^(?:test|src)\/(?:[\w-]+\/)*[\w-]+\.test\.ts$/.test(file)));
    return { name, pkg: 'coding-agent', files: [...files] };
  });
  assert.deepEqual(groups.map(group => group.name).sort(), ['native', 'upstream_clm', 'upstream_compatibility',
    'upstream_plan', 'upstream_shell', 'upstream_v016', 'upstream_v017', 'upstream_workflow']);
  const all = groups.flatMap(group => group.files);
  assert.ok(all.length >= 54 && new Set(all).size === all.length, 'Incomplete or duplicate Windows inventory');
  const native = groups.find(group => group.name === 'native');
  const old = native.files.indexOf('test/desktop-ultra.test.ts');
  assert.notEqual(old, -1, 'Review the Ultra migration against the required Windows workflow');
  assert.ok(!all.includes('test/max-thinking.test.ts'), 'Review duplicate Ultra coverage');
  if (stage !== undefined) assert.ok(Object.hasOwn(suites, stage), 'Unknown Windows upstream stage');
  if (baseline !== rollbackRuntimeBaseline) {
    native.files[old] = 'test/max-thinking.test.ts';
    groups.push({ name: 'providers', pkg: 'providers', files: ['test/max-thinking.test.ts'] });
  }
  if (baseline === windowsReleaseBaseline) {
    groups.find(group => group.name === 'upstream_compatibility').files.push(
      'test/desktop-subagent-display-names.test.ts', 'test/resident-desktop-hooks.test.ts',
      'test/step-subagent-description.test.ts', 'test/step-runtime-context.test.ts',
      'test/step-runtime-git-observation.test.ts');
    groups.find(group => group.name === 'providers').files.push('test/step-model-catalog.test.ts',
      'test/step-plan-deepseek.test.ts');
  }
  return groups.filter(group => stage === undefined || group.name === stage || stage === 'native' && group.name === 'providers');
}

// These are upstream conditions, not filters: run each file and audit what Vitest skipped.
const knownSkips = {
  'test/shell-process-tree.test.ts': [
    'Linux command descendant cleanup kills nested descendants in separate groups without targeting an unrelated process',
    'Linux command descendant cleanup does not signal a descendant PID whose start time changed after the snapshot',
    'Linux command descendant cleanup retains process-group cleanup when proc discovery is unavailable',
  ],
  'src/step/mcp.test.ts': [
    'a missing executable is reported with the installer command instead of a raw ENOENT',
    'the installer override is honoured in the guidance',
  ],
  'test/compaction.test.ts': [
    'LLM summarization should generate a compaction result for the large session',
    'LLM summarization should produce valid session after compaction',
  ],
  'test/suite/regressions/find-removed-host-cwd.test.ts': ['find with a removed host cwd matches path globs through fd'],
};

export function checkReport({ files }, cwd, report, baseline) {
  assert.ok(report.success && report.numFailedTests === 0 && report.numFailedTestSuites === 0);
  const actual = report.testResults.map(file => relative(cwd, file.name).split(sep).join('/'));
  assert.deepEqual([...actual].sort(), [...files].sort(), 'Vitest collected a different file set');
  const skipped = [];
  let passed = 0;
  for (const [index, file] of report.testResults.entries()) {
    const name = actual[index];
    assert.ok(file.assertionResults.length, `Empty suite: ${name}`);
    for (const test of file.assertionResults) {
      if (test.status === 'passed') passed++;
      else {
        assert.ok(['pending', 'skipped'].includes(test.status), `Unexpected ${test.status}: ${test.fullName}`);
        const allowed = !(baseline === rollbackRuntimeBaseline && name === 'src/step/mcp.test.ts')
          && knownSkips[name]?.includes(test.fullName);
        assert.ok(allowed, `Unreviewed skip: ${name}: ${test.fullName}`);
        skipped.push({ file: name, test: test.fullName });
      }
    }
  }
  assert.equal(passed, report.numPassedTests);
  assert.equal(passed + skipped.length, report.numTotalTests);
  return { passed, skipped };
}

export async function runWindowsUpstream(source, output, baseline, stage) {
  assert.ok(isAbsolute(source) && isAbsolute(output), 'Expected absolute checkout and fresh output');
  const groups = windowsUpstreamGroups(baseline, stage);
  source = await realpath(source);
  output = join(await realpath(dirname(output)), basename(output));
  const child = relative(source, output);
  assert.ok(isAbsolute(child) || child.startsWith(`..${sep}`), 'Keep evidence outside the checkout');
  const { manifest: pin, patchFile } = await readRuntimeBaseline(baseline,
    { allowCandidate: baseline === candidateRuntimeBaseline, releaseRehearsal: baseline === windowsReleaseBaseline && !stage });
  const verify = () => {
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8', windowsHide: true }).trim(), pin.commit);
    if (pin.tree) execFileSync(process.execPath, [resolve(import.meta.dirname, '..', dirname(patchFile),
      'replay.mjs'), source, '--verify'], { windowsHide: true });
  };
  verify();
  await mkdir(output);
  // A fixture under the Desktop repo inherits its writable Git worktree root.
  const scratch = await realpath(tmpdir());
  const gitRoot = resolve(import.meta.dirname, '..');
  const scratchRelative = relative(gitRoot, scratch);
  assert.ok(isAbsolute(scratchRelative) || scratchRelative === '..' || scratchRelative.startsWith(`..${sep}`),
    'Upstream test profiles must be outside the Desktop repository');
  const home = await mkdtemp(join(scratch, 'dfsc-upstream-home-'));
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|pathext|windir|systemroot|systemdrive|comspec|programfiles.*|programw6432|processor_architecture)$/i.test(key))),
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'),
    TEMP: home, TMP: home, TMPDIR: home, STEPCODE_DISABLE_TELEMETRY: '1',
    HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost' };
  await Promise.all([mkdir(env.APPDATA), mkdir(env.LOCALAPPDATA)]);
  const results = [];
  for (const group of groups) {
    const cwd = join(source, 'packages', group.pkg);
    for (const file of group.files) assert.ok((await stat(join(cwd, file))).isFile(), `Missing ${file}`);
    const path = join(output, `${group.name}.json`);
    console.log(`${group.name}: ${group.files.length} files`);
    const testEnv = { ...env };
    if (group.files.includes('test/step-runtime-git-observation.test.ts')) {
      // Hosted PATH can select Git\bin before the supported Git\cmd launcher.
      const key = Object.keys(testEnv).find(name => name.toLowerCase() === 'path');
      const cmd = join(process.env.ProgramFiles, 'Git', 'cmd');
      if (key && (await stat(join(cmd, 'git.exe')).catch(() => undefined))?.isFile())
        testEnv[key] = `${cmd};${testEnv[key]}`;
      console.log('Git observation launcher:', execFileSync('where.exe', ['git.exe'],
        { cwd, env: testEnv, windowsHide: true, encoding: 'utf8' }).split(/\r?\n/)[0]);
    }
    execFileSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=3',
      '--reporter=default', '--reporter=json', `--outputFile.json=${path}`, ...group.files],
      { cwd, env: testEnv, windowsHide: true, stdio: 'inherit' });
    const result = checkReport(group, cwd, JSON.parse(await readFile(path, 'utf8')), baseline);
    results.push({ ...group, ...result });
  }
  // The replacement provider tests don't explicitly check a null mapping.
  const ultraMapping = groups.some(group => group.pkg === 'providers');
  if (ultraMapping) execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { getSupportedThinkingLevels } from './dist/models.js';
    const levels = ultra => getSupportedThinkingLevels({ reasoning: true, thinkingLevelMap: { ultra } });
    assert.ok(levels('ultra').includes('ultra'));
    assert.ok(!levels(null).includes('ultra'));
  `], { cwd: join(source, 'packages/providers'), env, windowsHide: true, stdio: 'inherit' });
  const harness = pin.tree && (!stage || stage === 'upstream_shell')
    ? JSON.parse(execFileSync(process.execPath, [resolve(import.meta.dirname, '../patches/v030-candidate/windows-harness.mjs')],
      { cwd: join(source, 'packages/agent-core'), env, windowsHide: true, encoding: 'utf8' })) : undefined;
  verify();
  const summary = { baseline, stage, commit: pin.commit, tree: pin.tree, node: process.version, ultraMapping, harness, results };
  await writeFile(join(output, 'upstream.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
  console.log(`Upstream: ${results.reduce((n, group) => n + group.passed, 0)} passed, ` +
    `${results.flatMap(group => group.skipped).length} reviewed skips.` + (harness ? ` File symlinks: ${harness.fileSymlink}` : ''));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args[0] === '--ci') {
    assert.equal(args.length, 2, 'CI requires one Windows upstream stage');
    const root = resolve(import.meta.dirname, '..');
    const stage = args[1];
    windowsUpstreamGroups(defaultRuntimeBaseline, stage);
    const output = join(root, 'Desktop/test-results/upstream');
    await mkdir(output, { recursive: true });
    await runWindowsUpstream(join(root, 'Step-Code'), join(output, stage), defaultRuntimeBaseline, stage);
  } else {
    const rehearsal = args[0] === '--rehearse-v030';
    if (rehearsal) args.shift();
    assert.equal(args.length, 2, 'Expected checkout and fresh output');
    await runWindowsUpstream(args[0], args[1], rehearsal ? windowsReleaseBaseline : candidateRuntimeBaseline);
  }
}
