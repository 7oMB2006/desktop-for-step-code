import { sshId } from './ssh-workspace';

export type SessionLabel = { id: string; zh: string; en: string; emoji: string };
export type SessionLabelState = {
  custom: SessionLabel[];
  bySession: Record<string, string[]>;
  bySshSession?: Record<string, string[]>;
  recent: string[];
};
export type SshLabelTarget = { hostId: string; projectId: string; sessionId: string };
export const sshLabelKey = ({ hostId, projectId, sessionId }: SshLabelTarget) => JSON.stringify([hostId, projectId, sessionId]);
export function isSshLabelTarget(value: unknown): value is SshLabelTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { hostId, projectId, sessionId } = value as Partial<SshLabelTarget>;
  return typeof hostId === 'string' && sshId.test(hostId)
    && typeof projectId === 'string' && /^[a-f0-9]{32}$/.test(projectId)
    && validId(sessionId) && sessionId.length <= 128;
}
function validSshKey(key: string) {
  if (key.length > 1024) return false;
  try {
    const [hostId, projectId, sessionId] = JSON.parse(key);
    const target = { hostId, projectId, sessionId };
    return isSshLabelTarget(target) && sshLabelKey(target) === key;
  } catch { return false; }
}
export const sshLabelState = (state: SessionLabelState): SessionLabelState => ({
  custom: state.custom, recent: state.recent, bySession: state.bySshSession ?? {},
});
export type SessionLabelAction = { type: 'toggle'; id: string } | { type: 'create'; name: string; emoji: string };

export const QUICK_SESSION_LABELS = 5;
export const SESSION_LABEL_NAME_LIMIT = 32;
const CUSTOM_LIMIT = 100;
const SESSION_LIMIT = 10_000;
const own = <T>(record: Record<string, T>, key: string): T | undefined => Object.hasOwn(record, key) ? record[key] : undefined;

export const SESSION_LABEL_PRESETS: readonly SessionLabel[] = [
  { id: 'resume', zh: '待续', en: 'Resume later', emoji: '📝' },
  { id: 'validate', zh: '待验证', en: 'Needs verification', emoji: '🔍' },
  { id: 'decision', zh: '待决策', en: 'Needs decision', emoji: '⚖️' },
  { id: 'feedback', zh: '等反馈', en: 'Awaiting feedback', emoji: '📬' },
  { id: 'idea', zh: '灵感', en: 'Idea', emoji: '💡' },
  { id: 'reference', zh: '参考', en: 'Reference', emoji: '📚' },
];
export const SESSION_LABEL_STATUSES: readonly SessionLabel[] = [
  { id: 'status-red', zh: '红', en: 'Red', emoji: '🔴' },
  { id: 'status-yellow', zh: '黄', en: 'Yellow', emoji: '🟡' },
  { id: 'status-green', zh: '绿', en: 'Green', emoji: '🟢' },
];
const statusIds = new Set(SESSION_LABEL_STATUSES.map(label => label.id));
const defaultRecent = SESSION_LABEL_PRESETS.filter(label => label.id !== 'decision').map(label => label.id);
export const EMPTY_SESSION_LABELS: SessionLabelState = { custom: [], bySession: {}, recent: defaultRecent };

export const SESSION_LABEL_ICON_PAGES = [
  { zh: '常用', en: 'Common', icons: [
    ['⭐', '星标', 'Star'], ['📌', '图钉', 'Pin'], ['✅', '完成', 'Done'], ['🔥', '火焰', 'Fire'], ['✨', '闪光', 'Sparkles'],
    ['💡', '灯泡', 'Light bulb'], ['📝', '笔记', 'Notes'], ['🔍', '放大镜', 'Magnifier'], ['👀', '眼睛', 'Eyes'], ['🎯', '靶心', 'Target'],
    ['⚠️', '警告', 'Warning'], ['❓', '问号', 'Question'], ['⏳', '沙漏', 'Hourglass'], ['🚀', '火箭', 'Rocket'], ['🎉', '庆祝', 'Celebrate'],
  ] },
  { zh: '工作', en: 'Work', icons: [
    ['📚', '书籍', 'Books'], ['📁', '文件夹', 'Folder'], ['📋', '剪贴板', 'Clipboard'], ['📎', '回形针', 'Paperclip'], ['🔗', '链接', 'Link'],
    ['🧪', '试管', 'Test tube'], ['🐛', '虫子', 'Bug'], ['🛠️', '工具', 'Tools'], ['⚙️', '齿轮', 'Gear'], ['💻', '电脑', 'Computer'],
    ['🎨', '调色板', 'Palette'], ['📊', '图表', 'Chart'], ['📅', '日历', 'Calendar'], ['📦', '包裹', 'Package'], ['📬', '邮箱', 'Mailbox'],
  ] },
  { zh: '标记', en: 'Marks', icons: [
    ['🚩', '旗帜', 'Flag'], ['🔖', '书签', 'Bookmark'], ['📍', '位置', 'Location'], ['❗', '感叹号', 'Exclamation'], ['❌', '叉号', 'Cross'],
    ['🔔', '铃铛', 'Bell'], ['⏰', '闹钟', 'Alarm'], ['🔒', '锁', 'Lock'], ['🔑', '钥匙', 'Key'], ['🔄', '循环', 'Cycle'],
    ['⏸️', '暂停', 'Pause'], ['⚖️', '天平', 'Scales'], ['💎', '钻石', 'Gem'], ['🏆', '奖杯', 'Trophy'], ['🏁', '终点旗', 'Finish flag'],
  ] },
  { zh: '表情', en: 'Reactions', icons: [
    ['👍', '点赞', 'Thumbs up'], ['❤️', '爱心', 'Heart'], ['🙌', '举手庆祝', 'Hands up'], ['👏', '鼓掌', 'Applause'], ['🙏', '合十', 'Folded hands'],
    ['😊', '微笑', 'Smile'], ['😂', '笑哭', 'Tears of joy'], ['🤔', '思考', 'Thinking'], ['🧐', '仔细观察', 'Monocle'], ['😅', '尴尬笑', 'Nervous smile'],
    ['😎', '墨镜笑脸', 'Sunglasses'], ['🤩', '星星眼', 'Star eyes'], ['😴', '睡眠', 'Sleeping'], ['💪', '加油', 'Strong'], ['🤝', '握手', 'Handshake'],
  ] },
] as const;
const icons = new Set<string>(['', ...SESSION_LABEL_ICON_PAGES.flatMap(page => page.icons.map(([emoji]) => emoji))]);
const validName = (name: unknown): name is string =>
  typeof name === 'string' && name.length > 0 && name.length <= SESSION_LABEL_NAME_LIMIT && !/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(name);
const nameKey = (name: string) => name.trim().normalize('NFKC').toLowerCase();
const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[\p{Cc}]/u.test(id);
const customId = /^custom-[a-z0-9-]{1,64}$/;

export function allSessionLabels(state: SessionLabelState): SessionLabel[] {
  return [...SESSION_LABEL_PRESETS, ...state.custom, ...SESSION_LABEL_STATUSES];
}
export function sessionLabelIds(state: SessionLabelState | undefined, sessionId: string): readonly string[] | undefined {
  return state ? own(state.bySession, sessionId) : undefined;
}
export function visibleSessionLabel(ids: readonly string[] | undefined, labels: ReadonlyMap<string, SessionLabel>) {
  if (!ids?.length) return undefined;
  return labels.get(ids.find(id => statusIds.has(id)) ?? ids[0]);
}
function knownNames(state: SessionLabelState) {
  return new Set(allSessionLabels(state).flatMap(label => [nameKey(label.zh), nameKey(label.en)]));
}
function knownIds(value: unknown, allowed: ReadonlySet<string>): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && allowed.has(id)))] : [];
}
export function normalizeSessionLabels(value: unknown): SessionLabelState {
  if (!value || typeof value !== 'object') return EMPTY_SESSION_LABELS;
  const { custom: rawCustom, recent, bySession, bySshSession } = value as Partial<SessionLabelState>;
  const state: SessionLabelState = { custom: [], bySession: Object.create(null), recent: [] };
  const names = knownNames(state);
  const customIds = new Set<string>();
  if (Array.isArray(rawCustom)) for (const label of rawCustom.slice(0, CUSTOM_LIMIT)) {
    if (!label || typeof label.id !== 'string' || !customId.test(label.id) || customIds.has(label.id) ||
      typeof label.zh !== 'string' || !validName(label.zh.trim()) || !icons.has(label.emoji)) continue;
    const name = label.zh.trim(), key = nameKey(name);
    if (names.has(key)) continue;
    state.custom.push({ id: label.id, zh: name, en: name, emoji: label.emoji });
    customIds.add(label.id);
    names.add(key);
  }
  const allowed = new Set(allSessionLabels(state).map(label => label.id));
  state.recent = [...new Set([...knownIds(recent, allowed), ...defaultRecent])].slice(0, QUICK_SESSION_LABELS);
  function assignments(raw: unknown, valid: (id: string) => boolean) {
    const result: Record<string, string[]> = Object.create(null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
    for (const [sessionId, labels] of Object.entries(raw).slice(0, SESSION_LIMIT)) {
      if (!valid(sessionId)) continue;
      const ids = knownIds(labels, allowed);
      const status = ids.find(id => statusIds.has(id));
      const usable = ids.filter(id => !statusIds.has(id) || id === status);
      if (usable.length) result[sessionId] = usable;
    }
    return result;
  }
  state.bySession = assignments(bySession, validId);
  if (bySshSession) state.bySshSession = assignments(bySshSession, validSshKey);
  return state;
}

export function changeSessionLabel(state: SessionLabelState, target: string | SshLabelTarget, input: unknown, newId: () => string) {
  if (!(validId(target) || isSshLabelTarget(target)) || !input || typeof input !== 'object') throw new Error('session-label:invalid');
  const field = typeof target === 'string' ? 'bySession' : 'bySshSession';
  const sessionId = typeof target === 'string' ? target : sshLabelKey(target);
  const assignments = state[field] ?? {};
  const action = input as Partial<SessionLabelAction>;
  let id: string;
  let custom = state.custom;
  if (action.type === 'create') {
    const name = typeof action.name === 'string' ? action.name.trim() : '';
    if (!validName(name) || typeof action.emoji !== 'string' || !icons.has(action.emoji)) throw new Error('session-label:name');
    if (knownNames(state).has(nameKey(name))) throw new Error('session-label:duplicate');
    if (custom.length >= CUSTOM_LIMIT) throw new Error('session-label:limit');
    id = `custom-${newId()}`;
    custom = [...custom, { id, zh: name, en: name, emoji: action.emoji }];
  } else {
    if (action.type !== 'toggle' || !allSessionLabels(state).some(label => label.id === action.id)) throw new Error('session-label:invalid');
    id = action.id!;
  }
  const previous = own(assignments, sessionId) ?? [];
  if (!previous.length && Object.keys(assignments).length >= SESSION_LIMIT) throw new Error('session-label:limit');
  const selected = !previous.includes(id);
  const ids = selected ? [...previous.filter(item => !statusIds.has(id) || !statusIds.has(item)), id] : previous.filter(item => item !== id);
  const bySession = { ...assignments, [sessionId]: ids };
  if (!ids.length) delete bySession[sessionId];
  const recent = selected ? [id, ...state.recent.filter(item => item !== id)].slice(0, QUICK_SESSION_LABELS) : state.recent;
  return { id, state: { ...state, custom, [field]: bySession, recent } };
}

export function forgetSessionLabels(state: SessionLabelState | undefined, sessionId: string) {
  if (!state || !sessionLabelIds(state, sessionId)) return state;
  const bySession = { ...state.bySession };
  delete bySession[sessionId];
  return { ...state, bySession };
}
