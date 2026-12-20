import type { RepositoryFileDiff, RepositoryStatusEntry } from './contracts';

export type GitHistoryRef = { name: string; kind: 'branch' | 'remote' | 'tag' };
export type GitHistoryCommit = {
  sha: string;
  parents: string[];
  author: string;
  authoredAt: string;
  subject: string;
  refs: GitHistoryRef[];
};
export type GitHistoryCursor = { stamp: string; offset: number };
export type GitHistoryPage = { commits: GitHistoryCommit[]; next?: GitHistoryCursor; shallow: boolean; truncated: boolean };
export type GitHistoryChanges = {
  files: RepositoryStatusEntry[];
  truncated: boolean;
  boundary: boolean;
  parent: string | null;
  diff?: RepositoryFileDiff;
};

export function layoutGitHistory(commits: GitHistoryCommit[], currentBranch?: string | null) {
  type Chain = { first: number; last: number; lane: number; color: number };
  const byCommit = new Map(commits.map(commit => [commit.sha, commit]));
  const columns = new Map(commits.map((commit, index) => [commit.sha, commits.length - index - 1]));
  const refs = commits.flatMap(commit => commit.refs.map(ref => ({ commit, ref })));
  const primary = (['main', 'master'] as const).map(name =>
    refs.find(({ ref }) => ref.kind === 'branch' && ref.name === name)
    ?? refs.find(({ ref }) => ref.kind === 'remote' && ref.name === `origin/${name}`)
    ?? refs.find(({ ref }) => ref.kind === 'remote' && ref.name.endsWith(`/${name}`))).find(Boolean);
  const branches = refs.filter(({ ref }) => ref.kind === 'branch');
  const checkedOut = branches.find(({ ref }) => ref.name === currentBranch);
  const chains: Chain[] = [];
  const owners = new Map<string, Chain>();

  function follow(start: GitHistoryCommit | undefined) {
    if (!start || owners.has(start.sha)) return;
    const last = columns.get(start.sha)!;
    const chain = { first: last, last, lane: 0, color: chains.length };
    chains.push(chain);
    for (let commit = start; commit;) {
      owners.set(commit.sha, chain);
      const column = columns.get(commit.sha)!;
      chain.first = Math.min(chain.first, column);
      const parent = byCommit.get(commit.parents[0]);
      if (!parent || owners.has(parent.sha)) break;
      commit = parent;
    }
  }

  // Reserve the main first-parent chain before considering newer topic tips.
  follow(primary?.commit ?? checkedOut?.commit ?? branches[0]?.commit ?? commits[0]);
  follow(checkedOut?.commit);
  branches.forEach(({ commit }) => follow(commit));
  refs.forEach(({ commit, ref }) => { if (ref.kind === 'remote') follow(commit); });
  commits.forEach(follow);

  function edgeChain(child: Chain, parent: Chain | undefined, parentIndex: number) {
    return parent && parentIndex > 0 && parent.color !== 0 ? parent : child;
  }

  // Include fork and merge approaches when reserving space for reused lanes.
  for (const commit of commits) {
    const child = owners.get(commit.sha)!;
    commit.parents.forEach((sha, index) => {
      const parent = owners.get(sha);
      if (!parent || parent === child) return;
      const chain = edgeChain(child, parent, index);
      chain.first = Math.min(chain.first, columns.get(sha)!);
      chain.last = Math.max(chain.last, columns.get(commit.sha)!);
    });
  }
  const tracks: Chain[][] = [[]];
  for (const chain of chains.slice(1).sort((a, b) => a.first - b.first || a.color - b.color)) {
    const existing = tracks.findIndex((track, lane) => lane > 0 && track[track.length - 1].last < chain.first);
    chain.lane = existing < 0 ? tracks.length : existing;
    (tracks[chain.lane] ??= []).push(chain);
  }
  const nodes = commits.map(commit => {
    const { lane, color } = owners.get(commit.sha)!;
    return { ...commit, lane, color, column: columns.get(commit.sha)! };
  });
  const bySha = new Map(nodes.map(node => [node.sha, node]));
  return {
    nodes,
    edges: nodes.flatMap(child => child.parents.map((sha, index) => ({
      child, parent: bySha.get(sha), sha,
      color: edgeChain(owners.get(child.sha)!, owners.get(sha), index).color,
    }))),
    lanes: tracks.length,
  };
}
