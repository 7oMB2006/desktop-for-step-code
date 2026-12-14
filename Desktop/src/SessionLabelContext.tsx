import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Plus, Tag } from 'lucide-react';
import { DisclosureChevron } from './DisclosureChevron';
import { ScrollThumb } from './ConversationScrollThumb';
import {
  SESSION_LABEL_ICON_PAGES, SESSION_LABEL_NAME_LIMIT, SESSION_LABEL_PRESETS, SESSION_LABEL_STATUSES,
  sessionLabelIds, type SessionLabel, type SessionLabelAction, type SessionLabelState,
} from './session-labels';
import './session-labels.css';

const cubic = 'cubic-bezier(.215,.61,.355,1)';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const controls = 'button:not(:disabled), input:not(:disabled)';
type Side = 'left' | 'right' | 'above' | 'below';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

function LabelIcon({ emoji }: { emoji: string }) {
  return <span aria-hidden="true" className="session-label-emoji">{emoji || <Tag size={15}/>}</span>;
}

function LabelButton({ label, language, selected, quick, onClick }: {
  label: SessionLabel; language: 'zh' | 'en'; selected: boolean; quick?: boolean; onClick: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const previous = useRef(selected);
  const animations = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    if (previous.current === selected || !button.current) return;
    const from = Number(previous.current), to = Number(selected);
    previous.current = selected;
    const painted = (node: Element, prop: 'scale' | 'opacity', fallback: number) => {
      const active = animations.current.some(animation => animation.effect instanceof KeyframeEffect &&
        animation.effect.target === node && animation.playState === 'running');
      return active ? Number.parseFloat(getComputedStyle(node)[prop]) || 0 : fallback;
    };
    const [fill, emoji, , mark] = button.current.children;
    const fade = (node: Element, early: number) => {
      const start = painted(node, 'opacity', from);
      return [start, start + (to - start) * early, start + (to - start) * .9, to];
    };
    const layers = [
      [emoji, 'scale', [painted(emoji, 'scale', 1), .92, 1.025, 1]],
      [fill, 'opacity', fade(fill, .14)],
      [mark, 'opacity', fade(mark, .04)],
    ] as const;
    animations.current.forEach(animation => animation.cancel());
    if (reducedMotion()) return;
    const phases = [0, .24, .72, 1];
    animations.current = layers.map(([node, key, values]) => node.animate(phases.map((offset, i) => ({
      offset, [key]: values[i], easing: i === 0 ? 'cubic-bezier(.3,0,.7,1)' : cubic,
    })), { duration: 210, fill: 'backwards' }));
  }, [selected]);
  useLayoutEffect(() => () => animations.current.forEach(animation => animation.cancel()), []);
  const name = label[language];
  return <button ref={button} type="button" className={`session-label-choice${quick ? ' session-label-square' : ''}`}
    aria-pressed={selected} aria-label={name} data-label-id={label.id} data-tooltip={quick ? name : undefined} onClick={onClick}>
    <span className="session-label-fill" aria-hidden="true"/><LabelIcon emoji={label.emoji}/>
    <span className="session-label-name" hidden={quick}>{name}</span>
    <span className="session-label-check" aria-hidden="true">{!quick && <Check size={14}/>}</span>
  </button>;
}

export function SessionLabelContext({ x, y, id, language, state, onAction, close, children }: {
  x: number; y: number; id: string; language: 'zh' | 'en'; state: SessionLabelState;
  onAction: (action: SessionLabelAction) => Promise<string>; close: (restoreFocus: boolean) => void; children: ReactNode;
}) {
  const t = (zh: string, en: string) => language === 'zh' ? zh : en;
  const root = useRef<HTMLDivElement>(null), primary = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null), nameInput = useRef<HTMLInputElement>(null), add = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const labelListId = useId();
  const labelList = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [side, setSide] = useState<Side>('right');
  const [quick] = useState(() => [...state.recent]);
  const [page, setPage] = useState(0);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState('');
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const submitting = useRef(false);
  const heightMotion = useRef<Animation | null>(null);
  const outgoingHeight = useRef<number | undefined>(undefined);
  const createdLabel = useRef('');
  const iconPage = SESSION_LABEL_ICON_PAGES[page];
  const selected = sessionLabelIds(state, id);
  const normal = [...SESSION_LABEL_PRESETS, ...state.custom];
  const all = [...normal, ...SESSION_LABEL_STATUSES];
  const switchPage = (next: boolean) => {
    if (panel.current) outgoingHeight.current = panel.current.getBoundingClientRect().height;
    setError('');
    setEditing(next);
  };
  const showEditor = () => { setName(''); setEmoji(''); setPage(0); switchPage(true); };
  const dismissPanel = () => { setExpanded(false); more.current?.focus({ preventScroll: true }); setError(''); };
  const errorMessage = (cause: unknown) => {
    const message = String(cause);
    return message.includes('session-label:duplicate') ? t('已有同名标签', 'A label with this name already exists')
      : message.includes('session-label:name') ? t('请输入有效的标签名称', 'Enter a valid label name')
      : message.includes('session-label:limit') ? t('已达到标签数量上限', 'Label limit reached')
      : message.includes('session-label:unavailable') ? t('此会话暂时无法打标', 'This session is unavailable for labeling')
      : t('无法保存标签，请重试', 'Could not save label. Try again.');
  };
  const toggle = async (label: SessionLabel) => {
    setError('');
    try { await onAction({ type: 'toggle', id: label.id }); }
    catch (cause) { setError(errorMessage(cause)); }
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    if (!name.trim()) { setError(t('请输入标签名称', 'Enter a label name')); nameInput.current?.focus(); return; }
    submitting.current = true;
    setCreating(true);
    setError('');
    try {
      createdLabel.current = await onAction({ type: 'create', name, emoji });
      switchPage(false);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { submitting.current = false; setCreating(false); }
  };
  useLayoutEffect(() => {
    primary.current?.querySelector<HTMLElement>(controls)?.focus({ preventScroll: true });
    return () => heightMotion.current?.cancel();
  }, []);
  useLayoutEffect(() => {
    const shell = root.current, main = primary.current, sub = panel.current;
    if (!shell || !main || !sub) return;
    const place = () => {
      const margin = 8, top = 42, gap = 6;
      const mainWidth = main.offsetWidth, mainHeight = main.offsetHeight, width = sub.offsetWidth, height = sub.offsetHeight;
      const left = clamp(x, margin, innerWidth - mainWidth - margin);
      let yPos = clamp(y, top, innerHeight - mainHeight - margin);
      let next: Side = 'right';
      let subX = mainWidth + gap;
      let subY = clamp(yPos, top, innerHeight - height - margin);
      if (expanded && left + mainWidth + gap + width + margin > innerWidth) {
        if (left - gap - width >= margin) { next = 'left'; subX = -width - gap; }
        else {
          subX = clamp(left, margin, innerWidth - width - margin) - left;
          next = yPos - top > innerHeight - yPos - mainHeight ? 'above' : 'below';
          if (next === 'above') {
            yPos = clamp(yPos, top + gap + height, innerHeight - mainHeight - margin);
            subY = yPos - gap - height;
          } else {
            yPos = clamp(yPos, top, innerHeight - mainHeight - gap - height - margin);
            subY = yPos + mainHeight + gap;
          }
        }
      }
      if (next === 'above' || next === 'below') {
        sub.style.setProperty('--label-panel-height', `${Math.max(60, innerHeight - top - mainHeight - margin - gap)}px`);
      } else sub.style.removeProperty('--label-panel-height');
      shell.style.left = `${left}px`;
      shell.style.top = `${yPos}px`;
      sub.style.left = `${subX}px`;
      sub.style.top = `${Math.max(top, subY) - yPos}px`;
      setSide(next);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(main); observer.observe(sub);
    return () => observer.disconnect();
  }, [x, y, expanded]);
  useLayoutEffect(() => {
    if (!expanded) return;
    const element = panel.current;
    if (!element) return;
    const height = outgoingHeight.current;
    outgoingHeight.current = undefined;
    const retarget = height !== undefined;
    if (retarget) {
      heightMotion.current?.cancel();
      if (!reducedMotion()) heightMotion.current = element.animate([{ height: `${height}px` }, { height: `${element.offsetHeight}px` }],
        { duration: 200, easing: cubic });
    }
    const created = createdLabel.current && element.querySelector<HTMLButtonElement>(`[data-label-id="${createdLabel.current}"]`);
    createdLabel.current = '';
    const target = editing ? nameInput.current : retarget ? created || add.current : element.querySelector<HTMLElement>(controls);
    target?.focus({ preventScroll: !retarget || editing });
  }, [expanded, editing]);

  const choice = (label: SessionLabel, isQuick?: boolean) => <LabelButton key={label.id} {...{ label, language }}
    quick={isQuick} selected={selected?.includes(label.id) ?? false} onClick={() => { void toggle(label); }}/>;
  return <div ref={root} className="session-label-context" onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (expanded && editing) { if (!submitting.current) switchPage(false); }
        else if (expanded) dismissPanel();
        else close(true);
      } else if (event.target === more.current && event.key === (side === 'left' ? 'ArrowLeft' : 'ArrowRight')) {
        event.preventDefault();
        if (!expanded) { setEditing(false); outgoingHeight.current = undefined; setError(''); setExpanded(true); }
      } else if (!editing && expanded && event.target instanceof Node && panel.current?.contains(event.target) &&
        event.key === (side === 'left' ? 'ArrowRight' : 'ArrowLeft')) {
        event.preventDefault(); dismissPanel();
      } else if (event.key === 'Tab') {
        const nodes = [...event.currentTarget.querySelectorAll<HTMLElement>(`${controls}, [role=scrollbar][tabindex="0"]`)].filter(node => !node.closest('[inert]'));
        if (event.shiftKey && document.activeElement === nodes[0] || !event.shiftKey && document.activeElement === nodes.at(-1)) {
          event.preventDefault(); close(true);
        }
      } else if (!editing && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        const surface = event.target instanceof Node && panel.current?.contains(event.target) ? panel.current : primary.current;
        const nodes = [...(surface?.querySelectorAll<HTMLElement>(controls) ?? [])].filter(node => !node.closest('[inert]'));
        if (!nodes.length) return;
        const index = nodes.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        nodes[event.key === 'Home' ? 0 : event.key === 'End' ? nodes.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + nodes.length) % nodes.length].focus();
      }
    }}>
    <div ref={primary} role="group" aria-label={t('会话操作', 'Session actions')} className="sidebar-context session-label-primary">
      <div className="session-label-quick" role="group" aria-label={t('最近使用的标签', 'Recently used labels')}>
        {quick.map(label => all.find(item => item.id === label)).filter((label): label is SessionLabel => Boolean(label)).map(label => choice(label, true))}
        <button type="button" ref={more} className="session-label-square session-label-more"
          aria-label={t('更多标签', 'More labels')} data-tooltip={t('更多标签', 'More labels')}
          aria-expanded={expanded} aria-controls={panelId} data-side={side} onClick={() => {
            if (expanded) dismissPanel();
            else { setEditing(false); outgoingHeight.current = undefined; setError(''); setExpanded(true); }
          }}><DisclosureChevron/></button>
      </div>
      <div role="menu" aria-label={t('会话命令', 'Session commands')}>{children}</div>
      {error && !expanded && <p className="session-label-error" role="alert">{error}</p>}
    </div>
    <div ref={panel} id={panelId} className="sidebar-context session-label-panel" role="region"
      aria-label={t('全部标签', 'All labels')} aria-hidden={!expanded} inert={!expanded} data-open={expanded} data-side={side}>
      <div className="session-label-page" data-page="list" data-current={!editing} inert={editing} aria-hidden={editing}>
        <div className="session-label-panel-heading">{t('全部标签', 'All labels')}</div>
        <div className="session-label-scroll">
          <div ref={labelList} id={labelListId} className="session-label-list">
            <div className="session-label-list-content">
              {normal.map(label => choice(label))}
              <div className="context-separator" aria-hidden="true"/>
              <div className="session-label-panel-heading">{t('手动状态', 'Manual status')}</div>
              {SESSION_LABEL_STATUSES.map(label => choice(label))}
            </div>
          </div>
          <ScrollThumb scrollRef={labelList} scrollId={labelListId} language={language}
            label={t('滚动标签列表', 'Scroll labels')} messageCount={all.length} contentSelector=".session-label-list-content"
            className="session-label-scroll-track" compact/>
        </div>
        {error && expanded && !editing && <p className="session-label-error" role="alert">{error}</p>}
        <div className="context-separator" aria-hidden="true"/>
        <button ref={add} type="button" className="session-label-add" onClick={showEditor}><Plus size={15}/>{t('新建标签…', 'New label…')}</button>
      </div>
      <form className="session-label-page session-label-editor" data-page="editor" data-current={editing}
        inert={!editing} aria-hidden={!editing} onSubmit={event => { void create(event); }}>
        <label>{t('标签名称', 'Label name')}<input ref={nameInput} maxLength={SESSION_LABEL_NAME_LIMIT}
          value={name} onChange={event => { setName(event.target.value); setError(''); }}/></label>
        <div className="session-label-icon-heading"><span>{t('图标', 'Icon')}</span>
          {emoji ? <LabelIcon emoji={emoji}/> : <span>{t('未选图标', 'No icon selected')}</span>}</div>
        <div className="session-label-icon-grid" role="group" aria-label={t('标签图标', 'Label icons')}>
          {iconPage.icons.map(([icon, zh, en]) => <button type="button" key={icon} className="session-label-square"
            aria-label={t(zh, en)} data-tooltip={t(zh, en)} aria-pressed={emoji === icon}
            onClick={() => setEmoji(previous => previous === icon ? '' : icon)}><LabelIcon emoji={icon}/></button>)}
        </div>
        <div className="session-label-page-nav">
          <button type="button" className="session-label-square" aria-label={t('上一页图标', 'Previous icons')} data-tooltip={t('上一页图标', 'Previous icons')}
            aria-disabled={page === 0} onClick={() => setPage(value => Math.max(0, value - 1))}><DisclosureChevron/></button>
          <output>{iconPage[language]} {page + 1} / {SESSION_LABEL_ICON_PAGES.length}</output>
          <button type="button" className="session-label-square" aria-label={t('下一页图标', 'Next icons')} data-tooltip={t('下一页图标', 'Next icons')}
            aria-disabled={page === SESSION_LABEL_ICON_PAGES.length - 1}
            onClick={() => setPage(value => Math.min(SESSION_LABEL_ICON_PAGES.length - 1, value + 1))}><DisclosureChevron/></button>
        </div>
        {error && editing && <p className="session-label-error" role="alert">{error}</p>}
        <div className="session-label-editor-actions">
          <button type="button" disabled={creating} onClick={() => switchPage(false)}>{t('取消', 'Cancel')}</button>
          <button type="submit" aria-disabled={creating}>{t('创建', 'Create')}</button>
        </div>
      </form>
    </div>
  </div>;
}
