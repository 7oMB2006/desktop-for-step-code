import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Check, CircleHelp, ClipboardList, ShieldCheck, Square, X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { WebRemoteControls, WebRemoteDecision } from '../src/web-remote';
import { DisclosureChevron } from '../src/DisclosureChevron';

const noLinks = { a: ({ children }: { children?: ReactNode }) => <span>{children}</span>, img: () => null };
export const decisionKinds = {
  permission: { zh: '权限审批', en: 'Approve action', Icon: ShieldCheck },
  'question-permission': { zh: '允许提问', en: 'Allow question', Icon: ShieldCheck },
  question: { zh: '回答问题', en: 'Answer question', Icon: CircleHelp },
  plan: { zh: '审阅计划', en: 'Review plan', Icon: ClipboardList },
  'plan-feedback': { zh: '计划修改意见', en: 'Plan feedback', Icon: ClipboardList },
} as const;
type Language = 'zh' | 'en';
type Stop = { disabled: boolean; run(): void };

function Decision({ item, busy, act, language }: {
  item: WebRemoteDecision; busy: boolean; act(option: number, form?: object): void; language: Language;
}) {
  const [fields, setFields] = useState<Record<string, string>>({});
  const prefix = useId();
  const zh = language === 'zh';
  const valid = item.form?.every((field, index) => !field.options.length || fields[`q${index}`] === 'custom'
    ? Boolean(fields[`c${index}`]?.trim()) : Boolean(fields[`q${index}`]));
  const set = (name: string, value: string) => setFields(old => ({ ...old, [name]: value }));
  function submit(option: number) {
    if (item.form && option === 0) {
      if (!valid) return;
      act(option, Object.fromEntries(Object.entries(fields).filter(([key]) =>
        !key.startsWith('c') || !item.form?.[Number(key.slice(1))]?.options.length || fields[`q${key.slice(1)}`] === 'custom')));
    } else act(option);
  }
  const label = (name: string, index: number) => item.form
    ? (index === 0 ? zh ? '提交' : 'Submit' : zh ? '取消请求' : 'Cancel request')
    : (zh ? name.split(' / ').at(-1) : name.split(' / ')[0]) ?? name;
  return <div className="web-decision-body">
    <div className="web-decision-reading" tabIndex={0} aria-label={item.title}>
    {item.kind === 'plan'
      ? <div className="web-message-text"><Markdown skipHtml remarkPlugins={[remarkGfm]} components={noLinks}>{item.text}</Markdown></div>
      : !item.form && <div className="web-decision-text">{item.text}</div>}
    {item.form?.map((field, i) => <fieldset key={i} disabled={busy}>
      <legend>{field.text}</legend>
      {field.options.map((option, index) => <label className="web-decision-option" key={index}>
        <input type="radio" name={`${prefix}-${i}`} checked={fields[`q${i}`] === String(index)}
          onChange={() => set(`q${i}`, String(index))}/><span>{option}</span></label>)}
      {!!field.options.length && field.custom && <label className="web-decision-option">
        <input type="radio" name={`${prefix}-${i}`} checked={fields[`q${i}`] === 'custom'}
          onChange={() => set(`q${i}`, 'custom')}/><span>{zh ? '自定义回答' : 'Custom answer'}</span></label>}
      {field.custom && (!field.options.length || fields[`q${i}`] === 'custom') &&
        <textarea aria-label={`${zh ? '回答' : 'Answer'} ${i + 1}`} rows={2} maxLength={1000} value={fields[`c${i}`] ?? ''}
          onChange={event => set(`c${i}`, event.target.value)}/>}
    </fieldset>)}
    </div>
    <div className="web-decision-actions">{item.options.map((option, index) => <button key={option}
      type="button" className={index === 0 ? 'primary' : undefined} disabled={busy || !!item.form && index === 0 && !valid}
      onClick={() => submit(index)}>{index === 0 ? <Check size={16}/> : index === 1 && item.kind !== 'plan' ? <X size={16}/> : null}
      {label(option, index)}</button>)}</div>
  </div>;
}

export function useTakeover(sessionId: string | undefined, token: string | undefined, unauthorized: () => void) {
  const [controls, setControls] = useState<WebRemoteControls>();
  const [open, setOpen] = useState<string>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const refresh = useRef<() => void>(() => {});
  const lifetime = useRef<AbortController>(null);
  const flight = useRef(false);
  const ignored = useRef(new Set<string>());
  const onUnauthorized = useRef(unauthorized);
  onUnauthorized.current = unauthorized;
  useEffect(() => {
    if (!sessionId || !token) return;
    let timer: ReturnType<typeof setTimeout>, running = false;
    const controller = new AbortController();
    lifetime.current = controller;
    const poll = async () => {
      if (controller.signal.aborted || running) return;
      clearTimeout(timer);
      running = true;
      try {
        const response = await fetch(`/api/transcript/${sessionId}/controls`, { cache: 'no-store', redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]) });
        if (controller.signal.aborted) return;
        if (response.status === 401) { onUnauthorized.current(); return; }
        if (!response.ok) throw new Error('unavailable');
        const value: WebRemoteControls = await response.json();
        if (controller.signal.aborted) return;
        const active = new Set([...value.decisions.map(item => item.id), value.stop]);
        for (const id of ignored.current) if (!active.has(id)) ignored.current.delete(id);
        setControls(value); setUnavailable(false);
        setOpen(previous => value.decisions.some(item => item.id === previous) ? previous : undefined);
      } catch {
        if (!controller.signal.aborted) setUnavailable(true);
      } finally {
        running = false;
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 3000);
      }
    };
    refresh.current = () => void poll();
    void poll();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [sessionId, token]);

  async function act(action: 'decision' | 'interrupt', id: string, option?: number, form?: object) {
    const controller = lifetime.current;
    if (!sessionId || !token || !controller || controller.signal.aborted || flight.current || unavailable || ignored.current.has(id)) return;
    flight.current = true; setBusy(true); setNotice(action === 'interrupt' ? '正在停止…' : '正在提交…');
    try {
      const response = await fetch(`/api/transcript/${sessionId}/${action}`, {
        method: 'POST', cache: 'no-store', redirect: 'error', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-DFSC-CSRF': token },
        body: JSON.stringify({ id, option, form }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status === 401) { onUnauthorized.current(); return; }
      if (response.status === 409) { ignored.current.add(id); setNotice('请求已变化或已处理，请查看最新状态。'); return; }
      if (!response.ok) throw new Error('unknown');
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (result.status !== (action === 'interrupt' ? 'stopped' : 'submitted')) throw new Error('unknown');
      ignored.current.add(id);
      setNotice(action === 'interrupt' ? '已停止当前轮。' : '已提交到本机。');
    } catch {
      if (!controller.signal.aborted) {
        ignored.current.add(id);
        setNotice('结果未确认，请在本机核对。');
      }
    } finally {
      flight.current = false;
      if (!controller.signal.aborted) { setBusy(false); refresh.current(); }
    }
  }
  const decisions = controls?.decisions.filter(item => !ignored.current.has(item.id)) ?? [];
  const stop = controls?.stop && !ignored.current.has(controls.stop) ? controls.stop : undefined;
  return { decisions, stop: stop ? { disabled: busy || unavailable, run: () => void act('interrupt', stop) } : undefined,
    localOnly: controls?.localOnly, notice, busy, unavailable, open, setOpen, act };
}

export type TakeoverState = {
  decisions: WebRemoteDecision[];
  stop?: Stop;
  localOnly?: boolean;
  notice?: string;
  busy: boolean;
  unavailable?: boolean;
  open?: string;
  setOpen(id?: string): void;
  act(action: 'decision' | 'interrupt', id: string, option?: number, form?: object): void;
};

function DecisionDisclosure({ item, language, expanded, busy, toggle, act }: {
  item: WebRemoteDecision; language: Language; expanded: boolean; busy: boolean; toggle(): void; act(option: number, form?: object): void;
}) {
  const id = useId();
  const { Icon } = decisionKinds[item.kind];
  return <div className="web-decision">
    <button type="button" className="web-decision-trigger" aria-expanded={expanded} data-decision-id={item.id}
      aria-controls={id} onClick={toggle}><Icon size={17}/><span>{decisionKinds[item.kind][language]}</span><DisclosureChevron/></button>
    <div id={id} className={`web-decision-details tool-group-disclosure${expanded ? ' is-expanded' : ''}`}
      inert={!expanded} aria-hidden={!expanded}>
      <div><Decision item={item} busy={busy} act={act} language={language}/></div>
    </div>
  </div>;
}

export function Takeover({ state, stopInComposer, language = 'zh' }: {
  state: TakeoverState; stopInComposer: boolean; language?: Language;
}) {
  const { decisions, stop: stopAction, localOnly, notice, busy, unavailable, open, setOpen, act } = state;
  const stop = stopInComposer ? undefined : stopAction;
  const zh = language === 'zh';
  if (!decisions.length && !stop && !localOnly && !notice && !unavailable) return null;
  return <section className="web-takeover" aria-label={zh ? '任务接手' : 'Task takeover'}>
    {(decisions.length > 0 || stop || localOnly) && <div className="web-takeover-heading">
      <strong>{decisions.length ? `${zh ? '待处理' : 'Needs attention'} · ${decisions.length}` : localOnly
        ? (zh ? '请在本机处理' : 'Review on Desktop') : (zh ? '当前轮次' : 'Current turn')}</strong>
      {stop && <button type="button" disabled={stop.disabled} onClick={stop.run}>
        <Square size={14}/>{zh ? '停止当前轮' : 'Stop current turn'}</button>}
    </div>}
    {decisions.map(item => <DecisionDisclosure key={item.id} item={item} language={language} busy={busy || !!unavailable}
      expanded={open === item.id} toggle={() => setOpen(open === item.id ? undefined : item.id)}
      act={(option, form) => act('decision', item.id, option, form)}/>)}
    {!!decisions.length && localOnly && <p className="web-reader-status">{zh ? '其他请求请在本机处理。' : 'Review other requests on Desktop.'}</p>}
    {(notice || unavailable) && <p className="web-reader-status" role="status">{unavailable
      ? (zh ? '接手状态暂不可用。' : 'Takeover unavailable.') : notice}</p>}
  </section>;
}
