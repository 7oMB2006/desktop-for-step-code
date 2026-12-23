import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { changedPaths, docsOnly } from './ci-policy.mjs';

// This is deliberately a conservative observer. It never selects a smaller CI
// route; it describes the route that could be tried after a separately reviewed
// dependency closure is established.
export const shadowPolicyVersion = 'v1-git-workflow-observer';
export const gitWorkflowChecks = Object.freeze([
  'verify-git-workbench.mjs',
  'verify-task-workspaces.mjs',
  'verify-draft-worktrees.mjs',
  'verify-session-branching.mjs',
  'verify-session-move.mjs',
  'verify-project-source-folders.mjs',
  'verify-new-session.mjs',
  'verify-session-startup.mjs',
]);

const sharedRisk = /^(?:\.github\/|scripts\/|patches\/|Desktop\/(?:package\.json|pnpm-lock\.yaml|electron\/(?:main|preload|runtime|session-runtimes)\.ts|src\/main\.tsx))/u;
const gitClosure = [
  /^Desktop\/electron\/(?:git|task-workspaces|workspace-management|session-workspaces|workspace-)/u,
  /^Desktop\/src\/(?:Git|git-|ComposerWorkspace|SessionStatus|main\.tsx)/u,
  /^Desktop\/tests\/(?:git|task-workspaces|workspace|session).*\.test\.[cm]?[jt]s$/u,
  /^Desktop\/scripts\/(?:verify-(?:git-workbench|task-workspaces|draft-worktrees|session-branching|session-move|project-source-folders|new-session|session-startup))\.mjs$/u,
];

const hasMatch = (path, patterns) => patterns.some(pattern => pattern.test(path));
const reason = (paths, fallback) => paths.find(path => fallback(path));

export function planShadow(paths, { release = false } = {}) {
  const normalized = [...new Set(paths)].sort();
  const documentation = docsOnly(normalized);
  const reasons = [];
  let route = 'full';
  let confidence = 'unknown';
  let checks = [];

  if (release) {
    reasons.push('release-signal');
  } else if (!normalized.length) {
    reasons.push('empty-diff');
  } else if (documentation) {
    route = 'documentation';
    confidence = 'explicit';
    reasons.push('documentation-only');
  } else if (normalized.every(path => hasMatch(path, gitClosure))
    && !normalized.some(path => sharedRisk.test(path))) {
    route = 'git-workflow-candidate';
    confidence = 'candidate';
    checks = [...gitWorkflowChecks];
    reasons.push('registered-git-closure');
  } else {
    const risk = reason(normalized, path => sharedRisk.test(path));
    reasons.push(risk ? `shared-or-ci-path:${risk}` : 'outside-registered-closure');
  }

  return {
    policyVersion: shadowPolicyVersion,
    mode: 'shadow',
    route,
    confidence,
    reasons,
    changedPaths: normalized,
    proposedChecks: checks,
    actualGate: documentation ? 'documentation-or-full-integration' : 'full-integration',
    gateChanged: false,
  };
}

function gitDiff(base, head) {
  const output = execFileSync('git', ['diff', '--name-status', '-z', '-M', `${base}...${head}`], { encoding: 'utf8' });
  return changedPaths(output);
}

function markdown(plan) {
  const list = plan.proposedChecks.length ? plan.proposedChecks.map(check => `\`${check}\``).join(', ') : '（影子模式没有提出窄选清单）';
  return [
    '### CI shadow plan',
    '',
    `- Policy: \`${plan.policyVersion}\``,
    `- Shadow route: **${plan.route}** (${plan.confidence})`,
    `- Reason: ${plan.reasons.join('; ')}`,
    `- Changed paths (${plan.changedPaths.length}): ${plan.changedPaths.length ? plan.changedPaths.map(path => `\`${path}\``).join(', ') : '（空）'}`,
    `- Proposed checks: ${list}`,
    `- Required gate: **${plan.actualGate}**; gate changed: **no**`,
    '',
    '> This is an observation only. It does not skip, cancel, or satisfy any required check.',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== 'plan') throw new Error('Expected plan');
  const { BASE_SHA, HEAD_SHA, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, SHADOW_RELEASE } = process.env;
  if (![BASE_SHA, HEAD_SHA].every(value => /^[a-f0-9]{40}$/u.test(value ?? ''))) throw new Error('Missing or invalid shadow inputs');
  const plan = planShadow(gitDiff(BASE_SHA, HEAD_SHA), { release: SHADOW_RELEASE === 'true' });
  const output = JSON.stringify(plan);
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `shadow-route=${plan.route}\nshadow-policy=${plan.policyVersion}\n`);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${markdown(plan)}\n`);
  if (process.env.SHADOW_PLAN_FILE) writeFileSync(process.env.SHADOW_PLAN_FILE, `${output}\n`);
  console.log(output);
}
