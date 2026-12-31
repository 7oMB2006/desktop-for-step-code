import { useEffect, useRef, useState } from 'react';
import { CirclePause, Route, Terminal } from 'lucide-react';
import type { Message, RuntimeSummary } from './contracts';
import { DisclosureChevron } from './DisclosureChevron';
import { useAnimatedDisclosure } from './useAnimatedDisclosure';
import './guard-recovery.css';

export function GuardRecovery({ stop, zh, messages, blocked, action, reveal }: {
  stop: NonNullable<RuntimeSummary['guardStop']>; zh: boolean; messages: Message[]; blocked?: string;
  action: (type: 'resume_guard' | 'ignore_guard') => Promise<unknown>; reveal: (index: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { details, body } = useAnimatedDisclosure(expanded);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const lock = useRef(false);
  const t = (cn: string, en: string) => zh ? cn : en;
  const reason = {
    repeated_tool_calls: t('反复调用工具，没有取得进展。', 'Repeated tool calls made no progress.'),
    repeated_reasoning_no_progress: t('反复推理，没有取得进展。', 'Repeated reasoning made no progress.'),
    single_turn_loop: t('本轮任务陷入了重复循环。', 'This turn got stuck in a loop.'),
  }[stop.reason];
  const index = stop.toolIndex;
  const content = index === undefined ? undefined : messages[index]?.content;
  const name = Array.isArray(content) && [...content].reverse().find(block => block.type === 'toolCall')?.name;
  const tool = name && /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(name) ? name : undefined;
  const blocker = stop.sideQuestionActive
    ? t('旁问正在回答，结束或取消后即可继续。', 'Wait for the side question to finish or cancel it to continue.')
    : blocked;
  useEffect(() => { setFailure(undefined); }, [blocker]);
  const notice = stop.unconfirmed
    ? t('尚未确认送达，请先检查会话。不会自动重发。', 'Delivery unconfirmed. Check the conversation. No automatic resend.')
    : blocker ?? failure;
  async function submit(type: 'resume_guard' | 'ignore_guard') {
    if (lock.current || (type === 'resume_guard' && (blocker || stop.unconfirmed))) return;
    lock.current = true;
    setPending(true);
    setFailure(undefined);
    try { await action(type); }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      // A side question can start before its runtime update reaches this window.
      // Its live status owns the notice, even if it finished before the IPC reply.
      if (message.endsWith('guard:side-question')) return;
      setFailure(message.endsWith('guard:remote')
        ? t('请先解除此会话的远程绑定。', 'Unbind Remote from this conversation first.')
        : message.endsWith('guard:busy') || message.includes('STARTUP_NOT_READY:')
          ? t('会话正在准备中，请稍后重试。', 'The conversation is getting ready. Try again shortly.')
        : /(?:Stop changed|Session selection changed|Workspace is changing)$/.test(message)
          ? t('会话状态已变化，请确认当前任务后重试。', 'The conversation changed. Check the current task before retrying.')
        : t('操作未完成，请检查会话连接后重试。', 'Action not completed. Check the connection before retrying.'));
    }
    finally { lock.current = false; setPending(false); }
  }
  const title = t('任务已自动停止', 'Task stopped automatically');
  return <div className="guard-host">
    <section className="recovery-strip" aria-label={title} aria-busy={pending}>
      <details ref={details} className="guard-main">
        <summary aria-expanded={expanded} onClick={event => {
          event.preventDefault();
          setExpanded(!expanded);
          if (!expanded && index !== undefined && tool) reveal(index);
        }}>
          <strong><CirclePause size={16} strokeWidth={1.8} aria-hidden="true"/>{title}</strong>
          <span className="guard-reason" role="status">{reason}</span>
          <span className="guard-toggle">{expanded ? t('收起详情', 'Hide details') : t('查看详情', 'Show details')}<DisclosureChevron/></span>
        </summary>
        <div ref={body} aria-hidden={!expanded} inert={!expanded}>
          <div className="guard-details">
            {tool && <div><Terminal size={14}/>{t('停止前最后调用的工具', 'Last tool before stopping')}<code>{tool}</code></div>}
            {t('已有改动未回退。继续时会先检查已有结果，再尝试其他路径。你也可以直接发送新指示。',
              'Existing changes were not rolled back. A new attempt will check existing results before trying another path. You can also send your own instructions.')}
          </div>
        </div>
      </details>
      <div className="guard-buttons">
        <button type="button" disabled={pending} onClick={() => void submit('ignore_guard')}>{t('忽略', 'Dismiss')}</button>
        <button type="button" className="guard-next" disabled={pending || !!blocker || stop.unconfirmed}
          onClick={() => void submit('resume_guard')}><Route size={14}/>{t('换个思路继续', 'Try a different approach')}</button>
      </div>
      {notice && <span className="guard-notice" role="status">{notice}</span>}
    </section>
  </div>;
}
