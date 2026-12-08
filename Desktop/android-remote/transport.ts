import type { Model, PermissionPreset } from '../src/contracts';
import type { ChatQuote } from '../src/chat-quotes';
import type { ReactNode } from 'react';
import type { UsageOverview } from '../src/usage-overview';
import type { RemoteSchedules, RemoteScheduleWrite } from '../src/web-remote-project-tools';
import type {
  WebRemoteActivity, WebRemoteCatalog, WebRemoteInspector, WebRemoteMobileCompose,
  WebRemoteImageData, WebRemoteMobileLive, WebRemoteModelOptions, WebRemotePermissionAnswer, WebRemotePermissionResult,
  WebRemoteSendReceipt, WebRemoteTranscript,
} from '../src/web-remote';

export type Language = 'zh' | 'en';
export type Session = WebRemoteCatalog['sessions'][number];
export type Project = WebRemoteCatalog['projects'][number];
export type Selection = Session & { proposal?: true };
export type Target = { sessionId: string } | { projectId: string };
export type Connection = {
  generation: number;
  presentation?: number;
  phase: 'pair' | 'scanning' | 'pairing' | 'pending' | 'rechecking' | 'offline' | 'ready';
  language: Language;
  host?: string;
  notice?: string;
  canSend?: boolean;
  canControl?: boolean;
  canAutoApprove?: boolean;
  canSchedule?: boolean;
  workbench?: boolean;
  projectTools?: boolean;
  modelPicker?: boolean;
  permissionPicker?: boolean;
};

export type Send = { target: Target; id: string; message: string; options: WebRemoteMobileCompose };
export type Operations = {
  scan: [undefined, null];
  cancel: [undefined, null];
  retry: [undefined, null];
  disconnect: [undefined, null];
  catalog: [undefined, WebRemoteCatalog];
  activity: [undefined, WebRemoteActivity];
  transcript: [{ sessionId: string; older?: string }, WebRemoteTranscript];
  live: [{ sessionId: string }, WebRemoteMobileLive];
  image: [{ sessionId: string; id: string }, WebRemoteImageData];
  saveOutput: [{ sessionId: string; id: string; name: string }, { status: 'saved' | 'cancelled' }];
  models: [Target, WebRemoteModelOptions];
  tasks: [{ sessionId: string }, WebRemoteInspector['tasks']];
  changes: [{ sessionId: string }, WebRemoteInspector['changes']];
  usage: [{ projectId: string }, UsageOverview];
  schedules: [{ projectId: string }, RemoteSchedules];
  scheduleWrite: [{ projectId: string; change: RemoteScheduleWrite }, null];
  send: [Send, WebRemoteSendReceipt];
  receipt: [{ target: Target; id: string }, WebRemoteSendReceipt];
  permission: [{ sessionId: string; edit: { id: string; expected: PermissionPreset; preset: PermissionPreset } }, WebRemotePermissionResult];
  permissionStatus: [{ sessionId: string; edit: { id: string } }, WebRemotePermissionResult];
  permissionAnswer: [{ target: Target; answer: WebRemotePermissionAnswer }, null];
  decision: [{ sessionId: string; id: string; option: number; form?: object }, null];
  stop: [{ sessionId: string; id: string }, null];
};
export type Operation = keyof Operations;
export interface RemoteTransport {
  request<K extends Operation>(action: K, input: Operations[K][0]): Promise<Operations[K][1]>;
  subscribe(update: (connection: Connection) => void): () => void;
  // A system Back first dismisses the innermost mobile surface.
  back?: (handle: () => boolean) => () => void;
  presented?: (id: number) => void;
}

export type Demonstration = {
  models: Model[];
  initialChat?: string;
  context?: {
    sessionId: string;
    quotes: ChatQuote[];
    reading: { position: number; prefix: string; offset: number };
    queue?: ReactNode;
    changes: ReactNode;
  };
};

export const translate = (language: Language) => (zh: string, en: string) => language === 'zh' ? zh : en;
