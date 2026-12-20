import type { Message, RepositoryDiff, RepositoryFileDiff, TerminalSnapshot, UIRequest } from './contracts';
import type { LaunchState } from './launch-state';

export const sshProtocolVersion = 1;
export const sshBridgeCommand = 'exec "$HOME/.local/share/dfsc-ssh/connect"';
export const sshRequestLimit = 256 * 1024;
export const sshReplyLimit = 16 * 1024 * 1024;
export const sshId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface SshHostInput {
  label: string;
  hostname: string;
  port: number;
  username: string;
  identityFile?: string;
}
export interface SshHost extends SshHostInput {
  id: string;
  fingerprint: string;
}
export interface SshHostProbe {
  probeId: string;
  fingerprint: string;
}
export type SshDeployment = { target: 'linux-x64' | 'darwin-arm64'; installed: 'manual' | 'managed' | 'none'; digest?: string; current?: string };
export interface SshHello {
  version: typeof sshProtocolVersion;
  epoch: string;
  platform: 'linux' | 'darwin';
  arch: 'x64' | 'arm64';
  root: string;
  catalog?: boolean;
  managed?: boolean;
}
export interface SshConnection extends SshHello {
  id: string;
  hostId: string;
}
export interface SshProject { id: string; name: string; cwd: string }
export interface SshSession { id: string; name: string; projectId: string }
export type SshCatalog = (SshProject & { sessions: (SshSession & { activity?: 'running' | 'waiting' })[] })[];
export interface SshApproval {
  request: UIRequest;
  turnId: string;
}
export interface SshSessionState {
  revision: number;
  session: SshSession;
  mounted: boolean;
  model?: { provider: string; id: string };
  turnId: string | null;
  status: 'starting' | 'idle' | 'running' | 'waiting' | 'failed' | 'interrupted';
  messages: Message[];
  approvals: SshApproval[];
  launch?: LaunchState;
  error?: string;
  truncated?: boolean;
}
export interface SshDirectoryEntry { name: string; path: string; kind: 'directory' | 'file' }
export interface SshFile { path: string; name: string; size: number; text: string }
export interface SshForward { id: string; remotePort: number; localPort: number; url: string }
export interface SshTerminalSnapshot extends TerminalSnapshot { inputSeq: number }
export interface SshActionReceipt {
  status: 'accepted' | 'dispatched' | 'delivered' | 'completed' | 'rejected' | 'unknown';
  turnId?: string;
  sessionId?: string;
  terminalId?: string;
}

type HostScope = { epoch: string };
type ProjectScope = HostScope & { projectId: string };
type SessionScope = ProjectScope & { sessionId: string };
type Action = { actionId: string };
type TurnScope = SessionScope & Action & { turnId: string | null };
type TerminalScope = ProjectScope & { terminalId: string };

export interface SshOperations {
  hello: { args: Record<string, never>; value: SshHello };
  'operation.status': { args: HostScope & Action; value: SshActionReceipt | null };
  'host.stop': { args: HostScope; value: null };
  'project.list': { args: HostScope; value: SshProject[] };
  'project.catalog': { args: HostScope; value: SshCatalog };
  'project.browse': { args: HostScope & { path: string }; value: { cwd: string; folders: string[]; parent?: string; truncated: boolean } };
  'project.register': { args: HostScope & Action & { path: string }; value: SshProject };
  'session.list': { args: ProjectScope; value: SshSession[] };
  'session.open': { args: ProjectScope & Action & { sessionId?: string }; value: SshSessionState };
  'session.state': { args: SessionScope & { afterRevision?: number }; value: SshSessionState | null };
  'session.submit': { args: TurnScope & { message: string }; value: { turnId: string } };
  'session.plan': { args: TurnScope & { enabled: boolean }; value: null };
  'session.stop': { args: TurnScope; value: null };
  'session.approve': {
    args: TurnScope & { turnId: string; requestId: string; answer: { confirmed?: boolean; cancelled?: boolean; value?: string } };
    value: null;
  };
  'file.list': { args: ProjectScope & { path: string }; value: SshDirectoryEntry[] };
  'file.read': { args: ProjectScope & { path: string }; value: SshFile };
  'git.diff': { args: ProjectScope & { base?: string }; value: RepositoryDiff };
  'git.fileDiff': { args: ProjectScope & { base: string; path: string }; value: RepositoryFileDiff };
  'terminal.list': { args: ProjectScope; value: SshTerminalSnapshot[] };
  'terminal.create': { args: ProjectScope & Action & { cols: number; rows: number }; value: SshTerminalSnapshot };
  'terminal.write': { args: TerminalScope & { seq: number; data: string }; value: null };
  'terminal.resize': { args: TerminalScope & { cols: number; rows: number }; value: null };
  'terminal.close': { args: TerminalScope; value: null };
}
export type SshOperation = keyof SshOperations;
export const sshOperations: { [Op in SshOperation]: true } = {
  hello: true, 'host.stop': true, 'operation.status': true, 'project.list': true, 'session.list': true, 'session.open': true,
  'project.catalog': true, 'project.register': true, 'project.browse': true,
  'session.state': true, 'session.submit': true, 'session.plan': true, 'session.stop': true, 'session.approve': true,
  'file.list': true, 'file.read': true, 'git.diff': true, 'git.fileDiff': true,
  'terminal.list': true, 'terminal.create': true, 'terminal.write': true, 'terminal.resize': true, 'terminal.close': true,
};
export type SshArgs<Op extends SshOperation> = SshOperations[Op]['args'];
export type SshValue<Op extends SshOperation> = SshOperations[Op]['value'];
export interface SshWireRequest<Op extends SshOperation = SshOperation> { id: string; op: Op; args: SshArgs<Op> }
export type SshWireReply = { id: string; ok: true; value: unknown } |
  { id: string; ok: false; error: { code: string; message: string } };

export interface SshWorkspaceBridge {
  hosts(): Promise<SshHost[]>;
  candidates(): Promise<SshHostInput[]>;
  deployment(id: string): Promise<SshDeployment>;
  install(id: string, digest: string, previous: string | undefined, path: string): Promise<void>;
  chooseIdentity(): Promise<string | null>;
  inspectHost(input: SshHostInput): Promise<SshHostProbe>;
  saveHost(probeId: string, expectedFingerprint: string, replaceId?: string): Promise<SshHost>;
  removeHost(hostId: string): Promise<void>;
  connect(hostId: string, attachOnly?: boolean): Promise<SshConnection>;
  disconnect(connectionId: string): Promise<void>;
  onDisconnected(receive: (connectionId: string, reason: string) => void): () => void;
  call<Op extends Exclude<SshOperation, 'hello'>>(connectionId: string, op: Op, args: SshArgs<Op>): Promise<SshValue<Op>>;
  forwards(connectionId: string): Promise<SshForward[]>;
  forward(connectionId: string, remotePort: number): Promise<SshForward>;
  unforward(connectionId: string, forwardId: string): Promise<void>;
  openPreview(connectionId: string, forwardId: string): Promise<void>;
}
