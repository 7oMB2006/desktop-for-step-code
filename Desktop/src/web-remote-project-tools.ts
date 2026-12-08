import type { CronHistoryEntry, CronJobData, CronTask } from './contracts';
import type { WebRemoteCatalog } from './web-remote';

type Chat = WebRemoteCatalog['sessions'][number];

export type RemoteScheduleHistory = Pick<CronHistoryEntry, 'id' | 'state' | 'updatedAt' | 'reviewedAt'> & { session?: Chat };
export interface RemoteScheduleHost {
  id: string;
  name: string;
  trusted: boolean;
  busy: boolean;
  model?: string;
  permission?: string;
  writable?: true;
}
export interface RemoteScheduleTask extends Omit<CronJobData, 'id'> {
  id: string;
  hostId?: string;
  hostName?: string;
  online: boolean;
  scheduling?: CronTask['scheduling'];
  revision?: string;
  hostSession?: Chat;
  associatedSession?: Chat;
  history: RemoteScheduleHistory[];
}
export interface RemoteSchedules {
  timezone: string;
  hosts: RemoteScheduleHost[];
  tasks: RemoteScheduleTask[];
  history: RemoteScheduleHistory[];
  issues: ('unavailable' | 'untrusted')[];
  limited?: true;
}

type ScheduleChange = { cron?: string; prompt?: string; paused?: boolean };
export type RemoteScheduleWrite = { requestId: string } & (
  { kind: 'create'; host: string; cron: string; prompt: string; recurring: boolean; durable: boolean }
  | ({ kind: 'update'; task: string; revision: string } & ScheduleChange)
  | { kind: 'delete'; task: string; revision: string }
);
