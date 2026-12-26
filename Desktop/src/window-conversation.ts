import type { ComposerAttachment, Snapshot } from './contracts';
import type { ChatQuote } from './chat-quotes';
import type { ReadingPosition } from './session-reading';

export type ComposerOwner = { sessionId: string } | { draftId: string };
export type ComposerValue = { text: string; quotes: ChatQuote[]; attachments: ComposerAttachment[] };
export type ComposerSnapshot = { owner: ComposerOwner; revision: number; value: ComposerValue };
export type ComposerDelta = { owner: ComposerOwner; revision: number; baseRevision: number; value: Partial<ComposerValue> };
export type ComposerUpdate = ComposerSnapshot | ComposerDelta;
export type ComposerWrite = { owner: ComposerOwner; revision: number; value: Partial<ComposerValue> };
export type ComposerResult = { accepted: boolean; snapshot: ComposerUpdate };
export type ComposerReceipt = { owner: ComposerOwner; token: string; value: ComposerValue };
export type WindowPresentation = {
  position: ReadingPosition;
  disclosures: [string, { revision: string; expanded: boolean }][];
};
export type MiniChatState = { open: boolean; pinned: boolean };
export const emptyComposer = (): ComposerValue => ({ text: '', quotes: [], attachments: [] });
export const composerOwner = (value: Pick<Snapshot, 'draftId' | 'state'>): ComposerOwner | undefined =>
  value.draftId ? { draftId: value.draftId } : value.state?.sessionId ? { sessionId: value.state.sessionId } : undefined;
export const composerKey = (owner?: ComposerOwner) => owner
  ? 'sessionId' in owner ? `session:${owner.sessionId}` : `draft:${owner.draftId}` : '';

export function composerErrorText(error: unknown, language: 'zh' | 'en') {
  const message = String(error instanceof Error ? error.message : error);
  const admission = /\bRESIDENT_ADMISSION:(\w+)/.exec(message)?.[1];
  if (admission === 'unconfirmed') return language === 'zh'
    ? '无法确认常驻会话已安全关闭。未自动重试，请先核对会话状态。'
    : 'Resident session closure could not be confirmed. Check the conversation before retrying. No automatic retry was made.';
  if (admission) {
    const reasons = new Map([
      ['plugin', ['插件安装或托管声明', 'plugin installation or hosting declaration']],
      ['steppage', ['StepPage 初始化', 'StepPage setup']],
      ['oauth', ['MCP OAuth 授权', 'MCP OAuth authorization']],
      ['launcher', ['工具启动命令', 'tool launcher']],
      ['config', ['命令型配置', 'command-based configuration']],
      ['extension', ['外部扩展', 'external extension']],
      ['history', ['历史记录迁移或修复', 'history migration or repair']],
    ]);
    const [zh, en] = reasons.get(admission) ?? ['当前会话配置', 'session configuration'];
    return language === 'zh'
      ? `常驻模式无法打开会话：${zh}不兼容。消息未发送。请检查配置，或在设置中选择每会话独立 CLI 后重启应用。`
      : `Resident mode cannot open this conversation: incompatible ${en}. Message not sent. Check settings or select Per-session CLI and restart the app.`;
  }
  if (/\bSTARTUP_NOT_READY:/.test(message)) return language === 'zh'
    ? '消息未发送。请等待工具就绪后重试；如果连接失败，请重新连接此会话。'
    : 'Message not sent. Retry when tools are ready, or reconnect this conversation if the connection failed.';
  if (message.includes('COMPOSER_CONFLICT')) return language === 'zh'
    ? '另一窗口也修改了草稿，请先选择保留哪一份内容。' : 'Both windows edited this draft. Choose which version to keep.';
  if (language === 'en') return message;
  const translations: [string, string][] = [
    ['Composer changed', '草稿已在另一窗口更新，请核对后再发送。'],
    ['already been sent or cleared', '这份草稿已发送或清空，没有重复发送。'],
    ['Composer submission in progress', '草稿正在发送，请稍候。'],
    ['Resolve the pending paste', '请先在粘贴原文的窗口处理待恢复的内容，再发送。'],
    ['Draft attachments exceed', '待发送附件占用过大，请移除不再需要的附件。'],
    ['Draft cache is full', '草稿缓存已满，请保留待发内容后重启应用。'],
    ['draft submission has expired', '这份草稿的发送请求已失效，请核对当前内容。'],
    ['Composer synchronization unavailable', '草稿同步暂不可用，请保留当前内容后重试。'],
    ['This draft is being created', '正在准备首次发送，请稍候再修改项目或任务选项。'],
    ['This draft is already being created', '另一窗口正在准备这份草稿的首次发送，请稍候。'],
    ['Window reloaded', '窗口已重新载入，请核对当前内容后重试。'],
  ];
  return translations.find(([pattern]) => message.includes(pattern))?.[1] ?? message;
}

export interface WindowConversationBridge {
  readonly surface?: 'main' | 'mini' | 'plugin';
  miniChatOpen(): Promise<MiniChatState>;
  miniChatState(): Promise<MiniChatState>;
  miniChatPin(pinned: boolean): Promise<MiniChatState>;
  miniChatReturn(presentation: WindowPresentation): Promise<void>;
  miniChatMainAction(action: string, payload?: unknown): Promise<void>;
  windowPresentation(owner: ComposerOwner, value: WindowPresentation, revision: number): Promise<boolean>;
  composerRead(owner: ComposerOwner): Promise<ComposerSnapshot>;
  composerWrite(input: ComposerWrite): Promise<ComposerResult>;
  composerTake(owner: ComposerOwner, revision: number): Promise<{ snapshot: ComposerSnapshot; receipt: ComposerReceipt }>;
  composerRestore(receipt: ComposerReceipt): Promise<ComposerSnapshot>;
}
