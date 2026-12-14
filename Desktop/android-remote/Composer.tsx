import { useId, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { LoaderCircle, RefreshCw, ShieldAlert, Undo2 } from 'lucide-react';
import { ComposerActionIcon } from '../src/ComposerActionIcon';
import { ComposerContextBar } from '../src/ComposerContextBar';
import { ComposerInput } from '../src/ComposerInput';
import type { ModelIdentity } from '../src/model-favorites';
import type { Model, ModelSelection, PermissionPreset } from '../src/contracts';
import { fullAccessRiskCopy } from '../src/full-access-risk';
import { LaunchStatus } from '../src/LaunchStatus';
import { emptyLaunch, type LaunchMode } from '../src/launch-state';
import { ModelEffortPicker, ModelEffortPlaceholder } from '../src/ModelEffortPicker';
import { PermissionPicker } from '../src/PermissionPicker';
import { QuotePreview } from '../src/QuotePreview';
import { ScrollToBottomButton } from '../src/ScrollToBottomButton';
import type { ChatQuote } from '../src/chat-quotes';
import type { WebRemoteModelChoice, WebRemotePermissionChoice } from '../src/web-remote';
import { translate, type Language } from './transport';
import type { Draft } from './compose';

export type ModelChoices = {
  choices: Model[];
  current?: WebRemoteModelChoice;
  favorites?: ModelIdentity[];
  onFavorite?(model: Model, value: boolean): Promise<void>;
};

type Props = {
  root: RefObject<HTMLDivElement | null>;
  bounds: RefObject<HTMLElement | null>;
  language: Language;
  modelChoices?: ModelChoices;
  modelLoading: boolean;
  retryModels?(): void;
  resetModel?(): void;
  preview: boolean;
  draft: Draft;
  canSend: boolean;
  canAutoApprove: boolean;
  permissionPicker: boolean;
  permissionReady: boolean;
  proposal: boolean;
  policy?: PermissionPreset;
  planKnown: boolean;
  blocked: boolean;
  running: boolean;
  writing: boolean;
  sending: boolean;
  notice?: string;
  sourceVisit: boolean;
  context?: { queue?: ReactNode; changes: ReactNode };
  latest?: { away: boolean; run(): void };
  stop?: { disabled: boolean; run(): void };
  children?: ReactNode;
  update(data: Partial<Draft>): void;
  onPermission(preset: PermissionPreset): Promise<void>;
  confirmPermission?(choice: WebRemotePermissionChoice): void;
  onLaunch(mode: LaunchMode, value: boolean): Promise<void>;
  submit(lookup: boolean): void;
  reveal(quote: ChatQuote): void;
  returnToQuote(): void;
  annotate(id: string, annotation: string): void;
  remove(id: string): void;
  highlight(id: string | null): void;
};

export function AndroidComposer({ root, bounds, language, modelChoices, modelLoading, retryModels, resetModel, preview,
  draft, canSend, canAutoApprove, permissionPicker, permissionReady, proposal, policy, planKnown, blocked, running, writing, sending, notice, sourceVisit, stop,
  context, latest, children, update, onPermission, confirmPermission, onLaunch, submit, reveal, returnToQuote, annotate, remove, highlight }: Props) {
  const t = translate(language);
  const writable = !writing && !draft.receipt;
  const sendable = writable && !blocked && !!draft.text.trim();
  const permit = proposal ? draft.permission : policy;
  const existingRestriction = permissionPicker ? t('会话权限暂不可切换', 'Chat permissions cannot be changed right now')
    : t('使用此会话在 Desktop 的权限', 'Uses this chat’s Desktop permissions');
  const restrictions = !proposal && !permissionReady
    ? { ask: existingRestriction, 'approve-for-me': existingRestriction, 'full-access': existingRestriction }
    : {
      ...(!canAutoApprove ? { 'approve-for-me': t('需在 Desktop 授权此设备', 'Requires a Desktop device grant') } : {}),
      ...(!permissionPicker ? { 'full-access': t('仅可在 Desktop 中启用', 'Can only be enabled on Desktop') } : {}),
    };
  const requested = draft.model?.model ?? modelChoices?.current;
  const model = modelChoices?.choices.find(choice => choice.id === requested?.id && choice.provider === requested.provider)
    ?? draft.model?.model;
  const levels = model?.thinkingLevels ?? [];
  const requestedLevel = draft.model ? draft.model.thinkingLevel : modelChoices?.current?.thinkingLevel;
  const level = requestedLevel && levels.includes(requestedLevel) ? requestedLevel : undefined;
  const selectModel = (selection: ModelSelection) => update({ model: selection, notice: undefined });
  const launchEnabled = writable && !running && (proposal || planKnown);
  const armed = { ...emptyLaunch(), plan: Boolean(draft.launch.planArmed || draft.launch.plan),
    goalArmed: draft.launch.goalArmed, ultracode: Boolean(draft.launch.ultracodeArmed), reviewArmed: draft.launch.reviewArmed };
  const checkReceipt = Boolean(draft.receipt) && !writing;
  const feedback = checkReceipt ? t('发送未确认，查回执不会重发。', 'Send unconfirmed. Checking does not resend.')
    : !sending ? draft.notice || notice : undefined;
  const canResetModel = resetModel && !running && writable;
  const sendingIndicator = sending && !stop;

  if (!canSend && !stop && !children && !latest) return null;
  const jump = latest?.away && <ScrollToBottomButton language={language} onClick={latest.run}/>;
  return <div ref={root} className="android-preview-compose composer-wrap">
    {children}
    {canSend && (feedback || canResetModel) && <div className="web-send-feedback">
      {feedback && <p className="web-reader-status" role="status">{feedback}</p>}
      {checkReceipt && <button type="button" onClick={() => submit(true)}>
        <RefreshCw size={14} aria-hidden="true"/>{t('查回执', 'Check receipt')}
      </button>}
      {canResetModel && <button type="button" onClick={resetModel}>
        {t('沿用本机模型', 'Use Desktop model')}
      </button>}
    </div>}
    {(latest || canSend && !proposal) && <ComposerContextBar queued={Boolean(context?.queue)}>
        {canSend && <QuotePreview quotes={draft.quotes} language={language} active={writable} anchorBounds={bounds} hideSingleCount
          clear={() => update({ quotes: [], notice: undefined })} annotate={annotate} remove={remove} reveal={reveal} onHighlight={highlight}/>
        }
        {context?.queue}
        {context?.changes && <div className="composer-context-center">{context.changes}</div>}
        {sourceVisit ? <div className="android-context-returns">
          <button type="button" className="jump-to-bottom" aria-label={t('返回引用', 'Back to quote')}
            data-tooltip={t('返回引用', 'Back to quote')} onClick={returnToQuote}><Undo2 size={15} aria-hidden="true"/></button>
          {jump}
        </div> : jump}
    </ComposerContextBar>}
    {canSend && (
      <div className="composer">
        <ComposerInput value={draft.text} disabled={!writable} label={t('消息', 'Message')}
          placeholder={proposal ? t('发送第一条消息', 'Send the first message') : t('给 Step Code 发消息', 'Message Step Code')}
          language={language} plainText onChange={text => update({ text, notice: undefined })} onPaste={() => {}}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229
              || matchMedia('(pointer: coarse)').matches) return;
            event.preventDefault();
            if (!event.repeat && !stop && sendable) submit(false);
          }}/>
        <div className="composer-tools">
          <PermissionPicker preset={permit} language={language} supported disabled={!writable}
            presetRestrictions={restrictions} onSelect={onPermission}
            launch={draft.launch} launchSupported={{ plan: launchEnabled, goal: launchEnabled, ultracode: launchEnabled, review: launchEnabled }}
            onLaunch={onLaunch}/>
          <LaunchStatus state={armed} language={language} disabled={!launchEnabled} onMode={onLaunch} onAction={async () => {}}/>
          {modelChoices
            ? <ModelEffortPicker model={model} models={modelChoices.choices} favoriteModels={modelChoices.favorites}
              onFavorite={modelChoices.onFavorite} level={level ?? (preview ? levels[0] : undefined)} levels={levels} language={language}
              disabled={!writable} pending={!proposal && !!draft.model}
              onModel={async value => {
                const levels = value.thinkingLevels;
                selectModel({ model: value, thinkingLevel: level && levels?.includes(level) ? level : levels?.[0] });
              }}
              onEffort={async thinkingLevel => { if (model) selectModel({ model, thinkingLevel }); }}/>
            : modelLoading ? <ModelEffortPlaceholder language={language}/>
            : retryModels ? <div className="model-effort">
              <button type="button" className="model-effort-trigger" disabled={!writable}
                aria-label={t('重试加载模型', 'Reload models')} data-tooltip={t('重试加载模型', 'Reload models')} onClick={retryModels}>
                <RefreshCw size={13} aria-hidden="true"/>
                <span className="model-effort-name">{t('模型列表不可用', 'Models unavailable')}</span>
              </button>
            </div> : <div className="model-effort">
              <span className="model-effort-trigger android-model-host" title={t('模型与思考强度由 Desktop 设置', 'Model and thinking level are set in Desktop')}>
                <span className="model-effort-name">{t('沿用桌面模型', 'Desktop model')}</span>
              </span>
            </div>}
          <button type="button" className="composer-action-button"
            aria-label={stop ? t('停止当前轮', 'Stop current turn')
              : sendingIndicator ? t('正在确认发送', 'Confirming send') : t('发送消息', 'Send message')}
            aria-busy={sendingIndicator || undefined}
            disabled={stop ? stop.disabled : !sendable}
            onClick={() => stop ? stop.run() : submit(false)}>
            {sendingIndicator ? <LoaderCircle className="android-send-spinner" size={20} aria-hidden="true"/>
              : <ComposerActionIcon stop={Boolean(stop)}/>}
          </button>
        </div>
      </div>
    )}
    {confirmPermission && <FullAccessDialog language={language} decide={confirmPermission}/>}
  </div>;
}

function FullAccessDialog({ language, decide }: { language: Language; decide(choice: WebRemotePermissionChoice): void }) {
  const dialog = useRef<HTMLDialogElement>(null), cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  const { title, message, labels } = fullAccessRiskCopy(language);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    cancel.current?.focus();
    return () => { if (modal.open) modal.close(); };
  }, []);
  return <dialog ref={dialog} className="small-dialog android-preview-risk" aria-labelledby={id} aria-describedby={`${id}-description`}
    onCancel={event => { event.preventDefault(); decide('cancel'); }}>
    <h2 id={id}>{title}</h2>
    <p id={`${id}-description`} className="full-access-risk-message"><ShieldAlert size={20} aria-hidden="true"/>{message}</p>
    {(['session', 'remember', 'cancel'] as const).map((choice, index) => <button key={choice} type="button" className="option"
      ref={choice === 'cancel' ? cancel : undefined} data-cancel-risk={choice === 'cancel' ? '' : undefined}
      autoFocus={choice === 'cancel'} onClick={() => decide(choice)}>{labels[index]}</button>)}
  </dialog>;
}
