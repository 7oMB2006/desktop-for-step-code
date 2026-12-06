import { useEffect, useRef, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { ComposerInput } from '../src/ComposerInput';
import { ComposerActionIcon } from '../src/ComposerActionIcon';
import type { WebRemoteSendReceipt, WebRemoteSendStatus } from '../src/web-remote';

const notes: Record<WebRemoteSendStatus, string> = {
  pending: '本机正在接收，尚未确认。',
  accepted: '本机已接收。',
  'not-ready': '未发送。请在本机打开此会话，确认它空闲且权限为 Ask。',
  'model-unavailable': '本机模型不可用，消息未发送。',
  cancelled: '已取消，消息未发送。',
  unknown: '发送结果未确认。请查回执或到本机核对，不要重复发送。',
};

export type ComposerMemory = { draft: string; receipt?: string; note?: string };

export function SendComposer({ target, token, blocked, stop, accepted, unauthorized, memory }: {
  target: { sessionId: string } | { projectId: string }; token: string; blocked?: string;
  stop?: { disabled: boolean; run(): void };
  accepted(session?: WebRemoteSendReceipt['session']): void; unauthorized(): void; memory: ComposerMemory;
}) {
  const [draft, updateDraft] = useState(memory.draft);
  const [note, updateNote] = useState(memory.receipt ? notes.unknown : memory.note ?? '');
  const [inFlight, setInFlight] = useState(false);
  const [receipt, updateReceipt] = useState(memory.receipt);
  const setDraft = (value: string) => { memory.draft = value; updateDraft(value); };
  const setNote = (value: string) => { memory.note = value; updateNote(value); };
  const setReceipt = (value: string | undefined) => { memory.receipt = value; updateReceipt(value); };
  const active = useRef<AbortController | null>(null);
  const newSession = 'projectId' in target;
  const base = newSession ? `project/${target.projectId}` : `transcript/${target.sessionId}`;
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);

  async function submit(lookup: boolean) {
    if (active.current || (!lookup && (blocked || receipt || !draft.trim()))) return;
    if (!lookup && (new TextEncoder().encode(draft).length > 4096 || /^(?:\/|!|ultracode:)/iu.test(draft.trimStart()))) {
      setNote('仅支持普通文本，最多 4096 字节。'); return;
    }
    const id = lookup ? receipt : crypto.randomUUID();
    if (!id) return;
    const controller = new AbortController();
    active.current = controller; setInFlight(true); setReceipt(id); setNote(notes.pending);
    try {
      const response = await fetch(`/api/${base}/${lookup ? 'send-status' : 'send'}`, {
        method: 'POST', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-DFSC-CSRF': token },
        body: JSON.stringify(lookup ? { id } : { id, message: draft }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(newSession && !lookup ? 25000 : 10000)]),
      });
      if (active.current !== controller) return;
      if (response.status === 401) { unauthorized(); return; }
      const result = await response.json();
      if (active.current !== controller) return;
      if (!response.ok) {
        if (!lookup && ['invalid-input', 'not-found', 'not-ready', 'limit', 'forbidden', 'rate-limit'].includes(result.error)) {
          setReceipt(undefined);
          setNote(result.error === 'invalid-input' ? '仅支持普通文本，最多 4096 字节。'
            : result.error === 'limit' || result.error === 'rate-limit' ? '发送已达限额，未发送。'
              : notes['not-ready']);
          return;
        }
        setNote(notes.unknown); return;
      }
      const { status, session } = result as WebRemoteSendReceipt;
      if (status === 'accepted') { setDraft(''); setReceipt(undefined); accepted(session); }
      if (status === 'not-ready' || status === 'model-unavailable' || status === 'cancelled') setReceipt(undefined);
      setNote(status === 'not-ready' && newSession ? '未创建会话。本机尚未准备好，请在 Desktop 检查运行环境。'
        : Object.hasOwn(notes, status) ? notes[status] : notes.unknown);
    } catch { if (active.current === controller) setNote(notes.unknown); }
    finally { if (active.current === controller) { active.current = null; setInFlight(false); } }
  }

  return <form className="web-send" onSubmit={event => { event.preventDefault(); void submit(false); }}>
    <div className="composer">
      <ComposerInput value={draft} label="消息" placeholder={newSession ? '发送第一条消息' : '给 Step Code 发消息'}
        language="zh" plainText disabled={!!receipt} onChange={value => { setDraft(value); setNote(''); }}
        onPaste={() => {}} onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229
            || matchMedia('(pointer: coarse)').matches) return;
          event.preventDefault();
          if (!event.repeat && !stop) void submit(false);
        }}/>
      <div className="composer-tools">
        <span className="web-composer-permission"><ShieldCheck size={14}/>{blocked && !stop ? blocked : 'Ask'}</span>
        <div className="spacer"/>
        {stop
          ? <button type="button" className="composer-action-button" aria-label="停止当前轮" title="停止当前轮"
              onClick={stop.run} disabled={stop.disabled}><ComposerActionIcon stop/></button>
          : <button type="submit" className="composer-action-button" aria-label="发送消息" title="发送消息"
              disabled={!!blocked || inFlight || !!receipt || !draft.trim()}><ComposerActionIcon stop={false}/></button>}
      </div>
    </div>
    {(note || receipt) && <div className="web-send-feedback">
      <p className="web-reader-status" role="status">{note}</p>
      {receipt && !inFlight && <button type="button" onClick={() => void submit(true)}><RefreshCw size={14}/>查回执</button>}
    </div>}
  </form>;
}
