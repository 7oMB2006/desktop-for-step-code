import { ArrowUpRight, CircleGauge, Lightbulb, Send, ShieldCheck } from 'lucide-react';
import type { WebRemoteActivityStatus, WebRemoteDecision, WebRemoteMobileState } from '../src/web-remote';
import { taskLabel } from '../web-remote/TaskActivity';
import { decisionKinds } from '../web-remote/Takeover';
import { translate, type Connection } from './transport';

export type InspectorObservation = {
  sessionId: string;
  state?: WebRemoteMobileState;
  unavailable: boolean;
  resident: boolean;
  localOnly?: boolean;
  decisions: Pick<WebRemoteDecision, 'id' | 'kind' | 'title'>[];
};
export type InspectorIntent = { type: 'refresh' } | { type: 'decision'; id: string };

export function InspectorStatus({ connection, observation, sessionId, proposal, activity, onDecision }: {
  connection: Connection; observation?: InspectorObservation; sessionId?: string; proposal?: boolean;
  activity?: WebRemoteActivityStatus; onDecision(id: string): void;
}) {
  const { language, canControl, canSend } = connection;
  const t = translate(language);
  if (!sessionId) return <p className="web-empty">{proposal ? t('尚未创建会话', 'Chat has not been created') : t('请选择会话', 'Choose a chat')}</p>;
  const { state, resident, unavailable } = observation ?? {};
  const localOnly = canControl && observation?.localOnly;
  const decisions = canControl ? observation?.decisions ?? [] : [];
  const access = state?.permission && {
    ask: t('请求批准', 'Ask'), 'approve-for-me': t('代我批准', 'Approve for Me'), 'full-access': t('完全访问', 'Full Access'),
  }[state.permission];
  const needsInput = !unavailable && (decisions.length > 0 || localOnly || activity === 'waiting');
  const runLabel = unavailable ? t('暂不可用', 'Unavailable') : needsInput ? t('等待处理', 'Waiting for input')
    : state?.running ? t('运行中', 'Running')
      : activity && activity !== 'running' ? taskLabel(activity, language)
        : !state ? t('正在核对…', 'Checking…') : resident ? t('空闲', 'Idle') : t('未连接会话运行态', 'No live runtime');
  const sendLabel = !canSend ? t('仅可阅读', 'Read only')
    : unavailable ? t('暂不可用', 'Unavailable') : !state ? t('正在核对…', 'Checking…')
      : state.running ? t('本轮进行中', 'Turn in progress')
        : state.ready ? t('可发送', 'Ready') : t('需在 Desktop 核对', 'Check in Desktop');
  const showAttention = needsInput && (decisions.length > 0 || localOnly || !canControl);
  const showPolicy = resident && !unavailable;
  return <div className="android-status-content session-status-content">
    {showAttention && <section aria-label={t('待处理', 'Needs attention')}>
      <div className="sb-section-heading"><h3>{t('待处理', 'Needs attention')}</h3>
        {!!decisions.length && <span className="sb-step-count">{decisions.length}</span>}</div>
      {!!decisions.length && <ul className="android-attention-list">
        {decisions.map(({ id, kind, title }) => {
          const { Icon, [language]: label } = decisionKinds[kind];
          return <li key={id}><button type="button" onClick={() => onDecision(id)}>
            <Icon size={16} aria-hidden="true"/><span><strong>{label}</strong>{title && <small>{title}</small>}</span>
            <ArrowUpRight size={14} aria-hidden="true"/>
          </button></li>;
        })}
      </ul>}
      {(localOnly || !canControl) && <p className="sb-state">{localOnly && decisions.length
        ? t('其他请求请在 Desktop 处理。', 'Review other requests in Desktop.')
        : t('请在 Desktop 处理。', 'Review in Desktop.')}</p>}
    </section>}
    <section aria-label={t('当前会话', 'Current chat')}>
      <h3>{t('当前会话', 'Current chat')}</h3>
      <dl>
        <div className="session-status-row"><dt><CircleGauge size={15}/>{t('运行状态', 'Activity')}</dt><dd>
          <strong data-task-status={needsInput ? 'waiting' : !unavailable && state?.running ? 'running' : undefined}>{runLabel}</strong></dd></div>
        {showPolicy && access && <div className="session-status-row"><dt><ShieldCheck size={15}/>{t('本机权限', 'Desktop policy')}</dt><dd>{access}</dd></div>}
        {showPolicy && state && <div className="session-status-row"><dt><Lightbulb size={15}/>{t('计划模式', 'Plan mode')}</dt>
          <dd>{state.plan ? t('开启', 'On') : t('关闭', 'Off')}</dd></div>}
        <div className="session-status-row"><dt><Send size={14}/>{t('手机发送', 'Send from phone')}</dt><dd>{sendLabel}</dd></div>
      </dl>
    </section>
  </div>;
}
