import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { acceptanceGroups, windowsGroups } from './ci-acceptance.mjs';
import { changedPaths, docsOnly, isDocumentation } from './ci-policy.mjs';
import { validateReport } from './windows-ci-summary.mjs';

const inventory = windowsGroups.flatMap(group => acceptanceGroups[group]);
const scripts = names => names.map(name => `verify-${name}.mjs`);
const smoke = scripts(['startup', 'new-session', 'electron']);
const domains = {
  git: {
    files: ['electron/task-workspaces.ts', 'electron/git-workbench.ts', 'src/ComposerWorkspace.tsx',
      'src/GitHistory.tsx', 'src/git-history.ts', 'src/git-history.css', 'src/GitWorkbenchPanel.tsx',
      'src/git-workbench-panel.css', 'tests/task-workspaces.test.ts', 'tests/git-workbench.test.ts',
      'scripts/verify-draft-worktrees.mjs', 'scripts/verify-git-workbench.mjs'],
    checks: scripts(['git-workbench', 'github-workspace', 'task-workspaces', 'draft-worktrees',
      'task-workspace-hooks', 'session-branching', 'session-move', 'project-source-folders',
      'session-startup', 'sidebar-order', 'device-storage-electron', 'workers-electron', 'project-trust']),
  },
  'composer-history': {
    files: ['src/composer-history.ts', 'tests/composer-history.test.ts', 'scripts/verify-composer-editing.mjs'],
    checks: scripts(['composer-editing', 'composer-menu', 'composer-paste-electron', 'send-queue']),
  },
  'auto-resume': {
    files: ['src/auto-resume-message.ts', 'tests/auto-resume-message.test.ts', 'scripts/verify-auto-resume.mjs',
      'scripts/verify-auto-resume-electron.mjs'],
    checks: scripts(['auto-resume', 'auto-resume-electron', 'session-startup']),
  },
  'file-preview': {
    files: ['src/FilePreviewTable.tsx', 'src/file-preview-table.ts', 'src/FilePreviewPdf.tsx',
      'src/file-preview-interaction.ts', 'src/file-preview-document.tsx', 'src/file-preview-panel.css'],
    checks: scripts(['file-preview', 'visual-file-preview', 'file-preview-interaction', 'workbench-layout']),
  },
};

export function planShadow(paths, { release = false } = {}) {
  const files = [...new Set(paths)].sort();
  const hits = Object.entries(domains).filter(([, domain]) =>
    domain.files.some(file => files.includes(`Desktop/${file}`)));
  const unknown = files.filter(path => !isDocumentation(path)
    && !hits.some(([, domain]) => domain.files.some(file => path === `Desktop/${file}`)));
  const required = [...smoke, ...hits.flatMap(([, domain]) => domain.checks)];
  const reason = release ? 'release' : !files.length ? 'empty-diff' : docsOnly(files) ? 'documentation'
    : unknown.length ? 'unregistered-or-shared' : required.some(name => !inventory.includes(name))
      ? 'inventory-drift' : 'registered-domains';
  const route = reason === 'registered-domains' ? 'candidate' : reason === 'documentation' ? 'documentation' : 'full';
  const selected = inventory.filter(name => route === 'full' || (route === 'candidate' && required.includes(name)));
  const omitted = inventory.filter(name => !selected.includes(name));
  return { policy: 'windows-shadow-v2', files, unknown, reason, route, selected, omitted,
    domains: Object.fromEntries(hits.map(([name, domain]) => [name, domain.checks])), smoke };
}

function elapsed(row) {
  const seconds = (Date.parse(row?.completed_at) - Date.parse(row?.started_at)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

export function compare(plan, reports, jobs, gate) {
  const groups = {};
  const missed = [];
  for (const group of windowsGroups) {
    const report = reports[group];
    const expected = acceptanceGroups[group];
    try { validateReport(report, group, expected); } catch {
      groups[group] = { state: report ? 'invalid' : 'missing', unknown: expected };
      continue;
    }
    const results = report.results.map(({ script, seconds, status }) => ({ script, seconds, status }));
    const omitted = results.filter(row => plan.omitted.includes(row.script));
    missed.push(...omitted.filter(row => row.status === 'failure').map(row => row.script));
    const matches = Array.isArray(jobs) ? jobs.filter(j => j?.name === `Windows ${group} / Build and acceptance`) : [];
    const job = matches.length === 1 ? matches[0] : undefined;
    const total = elapsed(job);
    const sum = rows => rows.reduce((n, row) => n + row.seconds, 0);
    groups[group] = { state: report.complete ? 'complete' : 'partial', results,
      unknown: expected.slice(results.length), seconds: total, electronSeconds: sum(results),
      omittedSeconds: sum(omitted), protocolSeconds: elapsed(job?.steps?.find(s => s.name === 'Protocol tests')) };
  }
  const rows = Object.values(groups);
  const complete = gate === 'success' && rows.every(row => row.state === 'complete');
  const outcome = missed.length ? 'miss' : !complete ? 'incomplete' : plan.route === 'candidate' ? 'observed' : 'baseline';
  // Keep all non-Electron work fixed and assume simultaneous starts. No queue time or billing estimates.
  let estimate = null;
  if (complete && rows.every(row => row.seconds !== null && row.seconds >= row.electronSeconds)) {
    const longest = Math.max(...rows.map(row => row.seconds));
    estimate = { runnerSecondsSaved: rows.reduce((n, row) => n + row.omittedSeconds, 0),
      longestGroupSeconds: longest, waitSecondsSaved: longest - Math.max(...rows.map(row => row.seconds - row.omittedSeconds)) };
  }
  return { outcome, missed, groups, estimate };
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { BASE_SHA: base, HEAD_SHA: head, GITHUB_SHA: merge, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt,
    PR_NUMBER: pr, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY, SHADOW_RELEASE, DOCS_ONLY, GATE_RESULT: gate } = process.env;
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (![base, head, merge].every(id => /^[a-f0-9]{40}$/.test(id)) || git('rev-parse', 'HEAD').trim() !== merge
    || ![run, attempt, pr].every(id => /^\d+$/.test(id))) throw new Error('Invalid shadow identity');
  const files = changedPaths(git('diff', '--name-status', '-z', '-M', `${base}...${head}`));
  const plan = planShadow(files, { release: SHADOW_RELEASE === 'true' });
  const docs = DOCS_ONLY === 'true';
  const reports = Object.fromEntries(windowsGroups.map(group => [group,
    readJson(join(temp, 'timings', `acceptance-timings-${group}-${attempt}`, `ci-${group}.json`))]));
  const comparison = docs ? { outcome: 'not-applicable' } : compare(plan, reports, readJson(join(temp, 'jobs.json')), gate);
  const record = { pr, run, attempt, base, head, merge, tree: git('rev-parse', 'HEAD^{tree}').trim(),
    gate, docs, inventory: acceptanceGroups, plan, comparison };
  writeFileSync(join(temp, 'shadow.json'), JSON.stringify(record, null, 2));
  const estimate = comparison.estimate;
  const minutes = n => (n / 60).toFixed(1);
  appendFileSync(GITHUB_STEP_SUMMARY, [
    '### Windows shadow (advisory only)', '',
    `PR #${pr} · ${head.slice(0, 8)} · ${plan.policy} · actual ${docs ? 'documentation' : 'full'} gate: ${gate}`,
    '', `Suggested: **${plan.route}** (${plan.reason}); domains: ${Object.keys(plan.domains).join(', ') || 'none'}.`,
    `Electron: ${plan.selected.length}/${inventory.length} selected. Comparison: **${comparison.outcome}**.`,
    `Missed failures: ${comparison.missed?.join(', ') || 'none recorded'}.`,
    estimate ? `Estimated savings: ${minutes(estimate.waitSecondsSaved)} min waiting, ${minutes(estimate.runnerSecondsSaved)} runner-min.`
      : 'Timing estimate unavailable.', '', `See ci-shadow-${attempt} for paths, scripts, results and unknowns. No gate changes.`, '',
  ].join('\n'));
}
