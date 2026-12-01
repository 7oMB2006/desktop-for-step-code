export type GitWorkbenchScope =
  | { kind: 'project'; path: string }
  | { kind: 'session'; runtimeId: string };

export interface GitRepositoryGuidance {
  documents: string[];
  pullTemplate?: { path: string; body: string };
}
