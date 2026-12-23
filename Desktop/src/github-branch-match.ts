import type { GitHubHeadSource, GitHubPage, GitHubPRLabel, GitHubPull } from './github-contract';

export function sameGitHubHeadSource(expected?: GitHubHeadSource, actual?: GitHubHeadSource) {
  return Boolean(expected && actual && expected.ref === actual.ref
    && expected.repository.toLowerCase() === actual.repository.toLowerCase());
}

export function currentBranchPulls(associated: GitHubPage<GitHubPRLabel> | undefined, sha: string | null,
  source?: GitHubHeadSource, selected?: number) {
  const matching = associated?.items.filter(pull => pull.evidence === 'head' && pull.sha === sha
    && sameGitHubHeadSource(source, pull.headSource)) ?? [];
  const active = matching.find(pull => pull.number === selected)
    ?? (associated?.complete && matching.length === 1 ? matching[0] : undefined);
  return { active, matching };
}

export function matchesCurrentPull(label: GitHubPRLabel, pull: GitHubPull) {
  return label.number === pull.number && label.sha === pull.headSha
    && sameGitHubHeadSource(label.headSource,
      pull.headRepository ? { repository: pull.headRepository, ref: pull.headRef } : undefined);
}
