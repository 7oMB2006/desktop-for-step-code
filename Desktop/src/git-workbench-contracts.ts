import type { RepositoryFileDiff, RepositoryStatusEntry } from './contracts';

export interface GitWorkbenchDetails {
  root: string;
  commonDir: string;
  unavailable?: ('branches' | 'worktrees' | 'remotes')[];
  worktrees: { path: string; branch: string | null; head: string | null }[];
  branches: { name: string; sha: string; checkedOutAt?: string }[];
  remotes: { name: string; fetchUrl: string; pushUrl: string; transport: 'https' | 'ssh' | 'local' | 'other' }[];
  upstream?: { remote: string; branch: string };
}

export interface GitWorkbenchDiff extends RepositoryFileDiff {
  hunks: { id: string; rowStart: number; rowCount: number }[];
}

export type GitWorkbenchOperation =
  | { kind: 'stage-file' | 'unstage-file'; path: string }
  | { kind: 'stage-hunk' | 'unstage-hunk'; path: string; hunkId: string }
  | { kind: 'commit'; message: string; identity?: import('./github-contract').GitIdentitySelection }
  | { kind: 'create-branch' | 'switch-branch'; branch: string }
  | { kind: 'fetch' | 'pull' | 'push'; remote: string; branch?: string; identity?: import('./github-contract').GitIdentitySelection };

export interface GitWorkbenchApproval {
  id: string;
  operation: GitWorkbenchOperation;
  title: string;
  message: string;
  detail: string;
  commit?: {
    tree: string;
    head: string | null;
    branch: string | null;
    author: string;
    committer: string;
    files: RepositoryStatusEntry[];
  };
}

export interface GitWorkbenchResult {
  status: 'applied' | 'cancelled';
  commit?: string;
}
