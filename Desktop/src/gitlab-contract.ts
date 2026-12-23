import type { GitHubScope } from './github-contract';

export interface GitLabConnection {
  id: string;
  revision: string;
  origin: string;
  accountId: number;
  login: string;
  label: string;
}
export interface GitLabRemote { name: string; repository: string; origin: string }
export interface GitLabStatus {
  enabled: boolean;
  storageUnavailable?: boolean;
  connections: GitLabConnection[];
  remotes: GitLabRemote[];
  repository?: string;
  origin?: string;
  branch?: string;
  headSha?: string;
  selectedId?: string;
}
export interface GitLabIssue {
  number: number; title: string; body: string; state: string; author: string; url: string;
}
export interface GitLabMergeRequest extends GitLabIssue {
  draft: boolean; headSha: string; sourceBranch: string; targetBranch: string;
  mergeStatus: string; projectId: number; sourceProjectId: number; squash: boolean;
}
export interface GitLabNote { id: number; body: string; author: string; system: boolean }
export interface GitLabPipeline { id: number; name: string; status: string; sha: string; ref: string; url: string }
export interface GitLabRelease { tag: string; title: string; body: string; url: string; releasedAt: string }
export interface GitLabPage<T> { items: T[]; complete: boolean }
export interface GitLabMergeRequestDetails {
  mergeRequest: GitLabMergeRequest;
  notes: GitLabPage<GitLabNote>;
  pipeline?: GitLabPipeline;
}
export type GitLabQuery =
  | { kind: 'merge-requests'; page?: number; state?: 'all' | 'opened' | 'closed' | 'merged' }
  | { kind: 'merge-request'; number: number }
  | { kind: 'issues'; page?: number }
  | { kind: 'pipelines'; page?: number }
  | { kind: 'releases'; page?: number };
export type GitLabReadResult<Q extends GitLabQuery> =
  Q extends { kind: 'merge-requests' } ? GitLabPage<GitLabMergeRequest> :
  Q extends { kind: 'merge-request' } ? GitLabMergeRequestDetails :
  Q extends { kind: 'issues' } ? GitLabPage<GitLabIssue> :
  Q extends { kind: 'pipelines' } ? GitLabPage<GitLabPipeline> : GitLabPage<GitLabRelease>;
export type GitLabMutation =
  | { kind: 'merge-request-create'; sourceBranch: string; headSha: string; targetBranch: string; title: string; body: string }
  | { kind: 'merge-request-comment'; number: number; headSha: string; body: string }
  | { kind: 'merge-request-merge'; number: number; headSha: string };
export interface GitLabPreview {
  id: string; kind: GitLabMutation['kind']; origin: string; repository: string;
  account: string; connectionLabel: string; target: string; lines: string[]; expiresAt: number;
}
export interface GitLabOutcome {
  id: string; kind: GitLabMutation['kind']; origin: string; repository: string; account: string;
  target: string; status: 'succeeded' | 'cancelled' | 'unknown' | 'rejected'; url?: string; code?: string;
}
export interface GitLabBridge {
  gitlabStatus(scope?: GitHubScope): Promise<GitLabStatus>;
  gitlabSetEnabled(enabled: boolean): Promise<void>;
  gitlabConnect(input: { origin: string; label?: string; id?: string; revision?: string }): Promise<GitLabConnection | null>;
  gitlabDisconnect(input: Pick<GitLabConnection, 'id' | 'revision'>): Promise<boolean>;
  gitlabSelect(input: { scope: GitHubScope; connectionId: string | null }): Promise<void>;
  gitlabRead<Q extends GitLabQuery>(input: { scope: GitHubScope; query: Q }): Promise<GitLabReadResult<Q>>;
  gitlabPrepare(input: { scope: GitHubScope; mutation: GitLabMutation }): Promise<GitLabPreview>;
  gitlabConfirm(input: { id: string }): Promise<GitLabOutcome>;
}
