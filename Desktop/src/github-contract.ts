export interface GitHubScope {
  workspace: string;
  sessionId?: string;
  remote?: string;
}
export interface GitHubConnection {
  mode?: GitHubMode;
  id: string;
  accountId: number;
  login: string;
  label: string;
  revision: string;
  author?: GitHubAuthor;
}
export interface GitHubAuthor { name: string; email: string }
export type GitHubMode = 'read' | 'development' | 'custom';
export type GitHubLogin = { method: 'gh'; login: string } | { method: 'browser'; clientId: string; mode?: GitHubMode };
export type GitHubAccess = { login: string; mode: GitHubMode; scopes?: string[]; fineGrained: boolean };
export type GitHubPublish = { scope: GitHubScope; connectionId: string; revision: string; repository: string;
  branch: string; headSha: string; action: 'add-origin' | 'push' };
export interface GitIdentitySelection {
  scope: GitHubScope;
  id: string;
  revision: string;
  once: boolean;
  author?: GitHubAuthor;
}
export interface GitHubRemote {
  name: string;
  repository: string;
  pushIdentity: 'ssh' | 'https' | 'unknown';
  pushRepository?: string;
}
export interface GitHubHeadSource { repository: string; ref: string }
export interface GitHubStatus {
  installed: boolean;
  enabled: boolean;
  connections: GitHubConnection[];
  selectedId?: string;
  globalConnectionId?: string;
  projectConnectionId?: string;
  sessionConnectionId?: string;
  repository?: string;
  remotes: GitHubRemote[];
  author?: { name?: string; email?: string };
  branch?: string;
  headSha?: string;
  headSource?: GitHubHeadSource;
  storageUnavailable?: boolean;
}
export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  author: string;
  url: string;
}
export interface GitHubIssueComment {
  id: number;
  author: string;
  body: string;
  truncated: boolean;
  url: string;
  createdAt?: number;
  updatedAt?: number;
}
export interface GitHubPull extends GitHubIssue {
  draft: boolean;
  merged: boolean;
  headSha: string;
  headRef: string;
  headRepository?: string;
  baseRef: string;
  baseSha: string;
  mergeCommitSha?: string;
  mergeableState?: string;
}
export interface GitHubReview { id: number; author: string; body: string; state: string; commitSha?: string; submittedAt?: number }
export interface GitHubCheck { id: number; name: string; status: string; conclusion?: string }
export interface GitHubRun extends GitHubCheck { attempt: number }
export interface GitHubJob extends GitHubCheck {
  runId: number; attempt: number; headSha: string;
  steps?: { name: string; status: string; conclusion?: string }[];
}
export interface GitHubAsset { id: number; name: string; size: number; sha256?: string }
export interface GitHubRelease {
  id: number;
  tag: string;
  title: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  url: string;
  assets: GitHubAsset[];
  targetSha?: string;
}
export interface GitHubPage<T> { items: T[]; complete: boolean }
export interface GitHubRequiredChecks {
  state: 'passing' | 'pending' | 'failed' | 'none' | 'unverified';
  headSha: string;
  evaluatedSha?: string;
  reason?: string;
  unavailableAt?: 'base-branch' | 'branch-rules' | 'classic-protection' | 'required-rollup' | 'pull-recheck' | 'unprotected-branches';
  rulesUnavailable?: 'RULES_PLAN_RESTRICTED';
  source?: 'unprotected-branches';
  checks: { name: string; integrationId?: number; state: 'passing' | 'pending' | 'failed' | 'unverified' }[];
}
export interface GitHubPullDetails {
  requiredChecks?: GitHubRequiredChecks;
  pull: GitHubPull;
  reviews: GitHubPage<GitHubReview>;
  checks: GitHubPage<GitHubCheck>;
  actions: GitHubPage<GitHubRun>;
  checksUnavailable?: string;
  actionsUnavailable?: string;
  statuses?: { state: string; items: GitHubCheck[] };
  statusesUnavailable?: string;
}
export interface GitHubPRLabel {
  sha: string; number: number; title: string; url: string; evidence: 'head' | 'merge';
  headSource?: GitHubHeadSource;
  baseRef?: string;
}
export type GitHubQuery =
  | { kind: 'issues'; page?: number }
  | { kind: 'issue-comments'; number: number; page?: number; commentId?: number }
  | { kind: 'pulls'; page?: number; state?: 'all' | 'open' | 'closed' }
  | { kind: 'pull'; number: number; headSha?: string; headSource?: GitHubHeadSource }
  | { kind: 'jobs'; number: number; headSha: string; runId: number; attempt: number }
  | { kind: 'releases'; page?: number }
  | { kind: 'release'; releaseId: number }
  | { kind: 'related'; shas: string[] }
  | { kind: 'branch-related'; sha: string; branch: string | null };
export type GitHubReadResult<Q extends GitHubQuery> =
  Q extends { kind: 'issues' } ? GitHubPage<GitHubIssue> :
  Q extends { kind: 'issue-comments' } ? GitHubPage<GitHubIssueComment> :
  Q extends { kind: 'pulls' } ? GitHubPage<GitHubPull> :
  Q extends { kind: 'pull' } ? GitHubPullDetails :
  Q extends { kind: 'jobs' } ? GitHubPage<GitHubJob> :
  Q extends { kind: 'releases' } ? GitHubPage<GitHubRelease> :
  Q extends { kind: 'release' } ? GitHubRelease :
  Q extends { kind: 'branch-related' } ? GitHubPage<GitHubPRLabel> : GitHubPRLabel[];
export type GitHubMutation =
  | { kind: 'issue-create'; title: string; body: string }
  | { kind: 'issue-comment'; number: number; body: string }
  | { kind: 'pull-create'; headRef: string; headSha: string; baseRef: string; title: string; body: string; issueNumber?: number; headRemote?: string }
  | { kind: 'pull-update'; number: number; headSha: string; title: string; body: string }
  | { kind: 'pull-ready'; number: number; headSha: string }
  | { kind: 'pull-review'; number: number; headSha: string; event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body: string }
  | { kind: 'job-rerun'; number: number; headSha: string; runId: number; attempt: number; jobId: number }
  | { kind: 'pull-merge'; number: number; headSha: string; method: 'merge' | 'squash' | 'rebase' }
  | { kind: 'release-create'; tag: string; targetSha: string; title: string; body: string; prerelease: boolean }
  | { kind: 'release-update'; releaseId: number; tag: string; targetSha: string; title: string; body: string; prerelease: boolean }
  | { kind: 'release-asset'; releaseId: number; tag: string; targetSha: string; assetGrant: string }
  | { kind: 'release-publish'; releaseId: number; tag: string; targetSha: string };
export interface GitHubFileGrant { id: string; name: string; size: number; sha256: string }
export interface GitHubPreview {
  requiredChecks?: GitHubRequiredChecks;
  releaseChannel?: 'prerelease' | 'stable';
  id: string;
  kind: GitHubMutation['kind'];
  account: string;
  connectionLabel: string;
  repository: string;
  target: string;
  lines: string[];
  expiresAt: number;
}
export interface GitHubOutcome {
  id: string;
  kind: GitHubMutation['kind'];
  repository: string;
  account: string;
  target: string;
  status: 'succeeded' | 'observed' | 'cancelled' | 'unknown' | 'rejected';
  url?: string;
  code?: string;
}
export interface GitHubBridge {
  githubAccess(input: Pick<GitHubConnection, 'id' | 'revision'>): Promise<GitHubAccess>;
  githubPublish(input: GitHubPublish): Promise<'cancelled' | 'succeeded' | 'unknown'>;
  githubCreateRepository(input: { scope: GitHubScope; connectionId: string; revision: string;
    name: string; visibility: 'private' | 'public' }): Promise<{ status: 'succeeded' | 'cancelled' | 'unknown'; repository: string; url?: string }>;
  githubStatus(scope?: GitHubScope): Promise<GitHubStatus>;
  githubSetEnabled(enabled: boolean): Promise<void>;
  githubConnect(input: { id?: string; revision?: string; label?: string; source?: GitHubLogin; mode?: GitHubMode }): Promise<GitHubConnection | null>;
  githubAuthor(input: { id: string; revision: string; author: GitHubAuthor | null }): Promise<void>;
  githubDisconnect(input: Pick<GitHubConnection, 'id' | 'revision'>): Promise<boolean>;
  githubSelect(input: { scope: GitHubScope | 'global'; connectionId: string | null }): Promise<void>;
  githubRead<Q extends GitHubQuery>(input: { scope: GitHubScope; query: Q }): Promise<GitHubReadResult<Q>>;
  githubChooseAsset(scope: GitHubScope): Promise<GitHubFileGrant | null>;
  githubPrepare(input: { scope: GitHubScope; mutation: GitHubMutation }): Promise<GitHubPreview>;
  githubConfirm(input: { id: string }): Promise<GitHubOutcome>;
  githubReceipts(scope: GitHubScope): Promise<GitHubOutcome[]>;
  githubVerify(input: { id: string }): Promise<GitHubOutcome>;
}
