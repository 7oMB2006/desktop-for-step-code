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

export function layoutGitHistory(commits: GitHistoryCommit[]) {
  const reserved: (string | undefined)[] = [];
  const nodes = commits.map((commit, index) => {
    let lane = reserved.indexOf(commit.sha);
    if (lane < 0) {
      lane = reserved.indexOf(undefined);
      if (lane < 0) lane = reserved.length;
    }
    reserved[lane] = undefined;
    for (const [i, parent] of commit.parents.entries()) {
      if (reserved.includes(parent)) continue;
      const free = reserved.indexOf(undefined);
      const target = i === 0 ? lane : free < 0 ? reserved.length : free;
      reserved[target] = parent;
    }
    return { ...commit, lane, column: commits.length - index - 1 };
  });
  const bySha = new Map(nodes.map(node => [node.sha, node]));
  return {
    nodes,
    edges: nodes.flatMap(child => child.parents.map(parent => ({ child, parent: bySha.get(parent), sha: parent }))),
    lanes: Math.max(1, ...nodes.map(node => node.lane + 1)),
  };
}
