import type { WebRemoteActivityStatus } from '../src/web-remote';

const taskLabels: Record<WebRemoteActivityStatus, Record<'zh' | 'en', string>> = {
  running: { zh: '运行中', en: 'Running' }, waiting: { zh: '等待确认', en: 'Awaiting approval' },
  failed: { zh: '失败', en: 'Failed' }, interrupted: { zh: '已中断', en: 'Interrupted' },
};
export const taskLabel = (status: WebRemoteActivityStatus, language: 'zh' | 'en' = 'zh') => taskLabels[status][language];

export function TaskActivity({ status, language = 'zh' }: { status?: WebRemoteActivityStatus; language?: 'zh' | 'en' }) {
  if (!status) return null;
  return <span className={`web-task-status web-task-${status}`}>{taskLabel(status, language)}</span>;
}
