import type { TurnFile } from '../../src/turn-changes';
import type { PermissionPreset } from '../../src/contracts';
import type { Connection, Operation, Operations, RemoteTransport, Send, Session, Target } from '../../android-remote/transport';
import { emptyUsageOverview } from '../../src/usage-overview';
import type { WebRemoteActivityStatus, WebRemoteCatalog, WebRemoteDecision, WebRemoteInspector, WebRemoteMessage,
  WebRemotePermissionChoice, WebRemotePermissionResult, WebRemoteSendReceipt } from '../../src/web-remote';
import type { RemoteScheduleHost, RemoteScheduleTask } from '../../src/web-remote-project-tools';

export const params = new URLSearchParams(location.search);
export const language = params.get('lang') === 'en' ? 'en' : 'zh';
export const t = (zh: string, en: string) => language === 'zh' ? zh : en;

export type Project = WebRemoteCatalog['projects'][number];

export const projects: Project[] = [
  { id: 'independent', name: '', independent: true, canCreate: true },
  { id: 'desktop', name: t('桌面工作台', 'Desktop workspace'), canCreate: true },
  { id: 'guide', name: t('使用手册', 'User guide'), canCreate: true },
];

export const sampleSessions: Session[] = [
  { id: 'reading-position', projectId: 'desktop', name: t('保留会话阅读位置', 'Restore reading position') },
  { id: 'mobile-keyboard', projectId: 'desktop', name: t('移动端输入栏验收', 'Check the mobile composer') },
  { id: 'remote-setup', projectId: 'guide', name: t('更新远程连接指南', 'Update the remote connection guide') },
  { id: 'conversation-media', projectId: 'desktop', name: t('会话恢复验收报告', 'Chat restoration report') },
  { id: 'independent-notes', projectId: 'independent', name: t('整理周末阅读笔记', 'Organize weekend reading notes') },
];

export const emptyInspector: WebRemoteInspector = {
  tasks: { tasks: [], history: [], truncated: false, outcome: 'unknown' },
  changes: { files: [], incomplete: false, added: 0, removed: 0 },
};

function edit(path: string, line: number, before: string, after: string[]): TurnFile {
  return { path, added: after.length, removed: 1, edits: [{
    id: path, added: after.length, removed: 1,
    rows: [
      { kind: 'hunk', text: `@@ -${line},1 +${line},${after.length} @@` },
      { kind: 'remove', oldLine: line, text: before },
      ...after.map((text, index) => ({ kind: 'add' as const, newLine: line + index, text })),
    ],
  }] };
}

const readingChanges = [
  edit('src/session-view.ts', 42, 'scrollToLatest();', [
    'const position = readingPositions.get(sessionId);',
    'restoreReadingPosition(position);',
  ]),
  edit('tests/session-view.test.ts', 18, 'expect(chat.scrollTop).toBe(0);', [
    'await chat.switchTo(previousSession);',
    'expect(chat.scrollTop).toBe(savedOffset);',
  ]),
];

export const examples: Readonly<Record<string, { question: string; reply: string[]; inspector: WebRemoteInspector }>> = {
  'reading-position': {
    question: t('切换会话再回来时，能保留我原先读到的位置吗？', 'Can we keep my reading position when I switch chats?'),
    reply: [
      t('我看了会话切换这块。现在切回一段较长的对话，会直接滚到最新回复。', 'I checked chat switching. Returning to a long chat currently scrolls to the latest reply.'),
      t('可以保存最后可见的消息和偏移量。回到会话时先找原消息；如果它不存在，再回到最近的位置。', 'We can save the last visible message and its offset. On return, restore that message first, with the nearest position as a fallback.'),
    ],
    inspector: {
      tasks: {
        plan: t('切回会话时恢复阅读位置', 'Restore reading position on return'),
        tasks: [
          { id: 'reproduce', subject: t('复现切换后跳到底部', 'Reproduce the jump to the latest reply'), status: 'completed',
            description: t('在两段较长的会话间来回切换，记下跳转前后的消息。', 'Switch between two long chats and record the messages before and after the jump.') },
          { id: 'restore', subject: t('保存并恢复消息锚点', 'Save and restore the message anchor'), status: 'in_progress',
            description: t('按会话保存可见消息和偏移量；找不到原消息时恢复最近的位置。', 'Store the visible message and offset per chat. Fall back to the nearest position if the message is missing.') },
          { id: 'regression', subject: t('验证长会话和流式回复', 'Verify long chats and streamed replies'), status: 'pending',
            description: t('阅读旧消息时不抢滚动；停在底部时继续跟随新回复。', 'Do not move readers viewing older messages. Follow new replies when already at the bottom.') },
        ],
        history: [], truncated: false, outcome: 'running',
        agents: [{ kind: 'subagent', counts: { running: 1, completed: 1 } },
          { kind: 'workflow', counts: { queued: 1, running: 1, completed: 2 } }],
      },
      changes: {
        files: readingChanges, incomplete: false,
        added: readingChanges.reduce((total, file) => total + file.added, 0),
        removed: readingChanges.reduce((total, file) => total + file.removed, 0),
      },
    },
  },
  'mobile-keyboard': {
    question: t('安卓键盘弹起后，发送按钮还在可见范围里吗？', 'Is Send still visible when the Android keyboard opens?'),
    reply: [t('窄屏和横屏都检查过了。输入栏跟随可见视口，拼音选词不会提前提交。', 'Narrow and landscape layouts are checked. The composer follows the visible viewport, and selecting a Pinyin candidate does not send.')],
    inspector: {
      ...emptyInspector,
      tasks: { history: [], truncated: false, outcome: 'completed', tasks: [{
        id: 'check-keyboard', subject: t('检查键盘和输入法', 'Check the keyboard and IME'), status: 'completed',
        description: t('复查键盘弹出后的发送按钮和中文选词。', 'Verify Send with the keyboard open and during Chinese IME composition.'),
      }] },
    },
  },
  'remote-setup': {
    question: t('配对说明能不能把电脑和手机上的操作分开写？', 'Can the guide separate the computer and phone pairing steps?'),
    reply: [t('可以。电脑负责开启 Remote 和确认设备，手机只负责扫码发起配对。', 'Yes. Enable Remote and approve the device on the computer; scan the QR code on the phone to request pairing.')],
    inspector: emptyInspector,
  },
  'conversation-media': {
    question: t('把验证流程、数据和交付文件整理到一起。', 'Put the workflow, results and deliverables together.'),
    reply: [t('已经整理好。下面是验证流程、图片和交付文件。', 'The workflow, images and deliverables are ready.')],
    inspector: emptyInspector,
  },
  'independent-notes': {
    question: t('帮我把周末阅读笔记整理成三个要点。', 'Help me organize my weekend reading notes into three points.'),
    reply: [t('先按「核心观点、例子、待追问」分三组，每组保留一句自己的理解。',
      'Group the notes into main ideas, examples and open questions. Keep one sentence in your own words for each group.')],
    inspector: emptyInspector,
  },
};

const format = (lines: string[]) => lines.join('\n\n');
const historyIntro = t('我先确认当前状态和验证范围。', 'First, I will check the current behavior and what needs verification.');
const tools = [{ kind: 'read', state: 'done' }, { kind: 'search', state: 'done' }] as const;

const media = {
  raster: { id: 'P'.repeat(43), name: 'wordmark-dark.png', reference: './wordmark-dark.png' },
  vector: { id: 'S'.repeat(43), name: 'storage.svg', reference: './storage.svg' },
  attached: { id: 'A'.repeat(43), name: 'DFSC.png' },
  report: { id: 'M'.repeat(43), name: 'reading-report.md' },
  table: { id: 'T'.repeat(43), name: 'reading-checks.csv' },
};
const iconAsset = new URL('../../build/icon.png', import.meta.url).href;
const svgSample = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 331 88" width="331" height="88">
  <rect width="331" height="88" rx="5" fill="#eff4f0"/>
  <path d="M89 44h32m90 0h32" fill="none" stroke="#538164" stroke-width="2"/>
  <g fill="#fff" stroke="#538164"><rect x="13" y="22" width="76" height="44" rx="5"/>
  <rect x="121" y="22" width="90" height="44" rx="5"/><rect x="243" y="22" width="76" height="44" rx="5"/></g>
  <g text-anchor="middle" font-family="sans-serif" font-size="11" fill="#234232">
  <text x="51" y="48">Session</text><text x="166" y="48">Saved anchor</text><text x="281" y="48">Restore</text></g></svg>`;
const mediaProse = format([
  `### ${t('会话恢复验证', 'Chat restoration checks')}`,
  t('返回会话时恢复**阅读锚点**。流式新增不会把旧消息推走，回到尾部后才会继续跟随。', 'Restore the **reading anchor** on return. Streaming does not move someone reading history until they return to the bottom.'),
  t('| 场景 | 结果 |\n| --- | --- |\n| 切换后返回 | 恢复位置 |\n| 流式新增 | 保留当前阅读位置 |',
    '| Scenario | Result |\n| --- | --- |\n| Switch back | Anchor restored |\n| Streaming update | Reader stays in place |'),
  `\`\`\`mermaid\nflowchart LR\n A["${t('读取会话', 'Open chat')}"] --> B{"${t('已有锚点？', 'Saved anchor?')}"}\n B -->|${t('有', 'Yes')}| C["${t('恢复位置', 'Restore position')}"]\n B -->|${t('无', 'No')}| D["${t('显示最新', 'Show latest')}"]\n\`\`\``,
  `![${t('DFSC 字标', 'DFSC wordmark')}](${media.raster.reference})`,
  `![${t('阅读锚点的数据关系', 'Saved anchor data flow')}](${media.vector.reference})`,
  t('完整记录见 [验收报告](./reading-report.md)，也附了 [验证数据](./reading-checks.csv)。',
    'See the [acceptance report](./reading-report.md) and [check data](./reading-checks.csv).'),
]);
const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));

function previewUsage(projectId: string) {
  const value = emptyUsageOverview();
  value.scannedAt = Date.now();
  const recent = projectId === 'desktop' ? 210 : 70;
  value.days.forEach((day, index) => {
    const since = value.days.length - 1 - index;
    if (since >= recent || index % 7 < 2 || (index * 13) % 19 > 9) return;
    day.official = ((index * 37) % 101 + 1) * 3800;
    day.custom = index % 3 === 0 ? 48000 : 0;
    day.officialChats = index % 3 + 1;
    day.customChats = Number(day.custom > 0);
    day.chats = day.officialChats + day.customChats;
    value.chats.all += day.chats;
    value.chats.official += day.officialChats;
    value.chats.custom += day.customChats;
  });
  return value;
}

export function createPreview() {
  const requested = params.get('stage');
  const sendScenario = params.get('send');
  const base: Connection = { generation: 1, language, phase: 'ready', host: '192.168.1.20',
    workbench: true, projectTools: true, canSend: requested !== 'read-only', canControl: requested !== 'read-only',
    canAutoApprove: true, permissionPicker: requested !== 'read-only' && params.get('host') !== 'legacy',
    canSchedule: requested !== 'read-only' && requested !== 'schedule-read-only' };
  let state: Connection = requested === 'pair' ? { ...base, phase: 'pair', host: undefined }
    : requested === 'pending' ? { ...base, phase: 'pending' } : requested === 'offline' ? { ...base, phase: 'offline' } : base;
  let selected = sampleSessions[0].id;
  let catalog = [...sampleSessions];
  let unknown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const notify = new Set<(next: Connection) => void>();
  const publish = (patch: Partial<Connection>) => {
    state = { ...state, ...patch };
    notify.forEach(callback => callback(state));
  };
  const page = new Map<string, WebRemoteMessage[]>(catalog.map(session => {
    const item = examples[session.id];
    const messages: WebRemoteMessage[] = [
      { position: 0, role: 'user', text: item.question, truncated: false, timestamp: Date.UTC(2026, 11, 5, 5, 8) },
      { position: 1, role: 'assistant', text: format(item.reply), truncated: false, timestamp: Date.UTC(2026, 11, 5, 5, 10),
        parts: [{ type: 'text', text: historyIntro }, { type: 'tools', items: tools.map(value => ({ ...value })) },
          { type: 'text', text: format(item.reply) }] },
    ];
    if (session.id === 'reading-position') messages.push({
      position: 2, role: 'user', text: t('那把验证点也写下来吧。', 'Write down the checks too.'),
      truncated: false, timestamp: Date.UTC(2026, 11, 5, 5, 11),
    }, {
      position: 3, role: 'assistant', truncated: false, timestamp: Date.UTC(2026, 11, 5, 5, 12),
      text: t('**回归重点**\n\n- 切回会话后停在原来的消息。\n- 阅读旧消息时，新回复不抢滚动。\n- 回到底部后继续跟随新内容。\n\n```ts\nconst anchor = readingPositions.get(sessionId);\nrestoreReadingPosition(anchor);\n```',
        '**Regression checks**\n\n- Restoring a chat keeps the previous message in view.\n- New responses do not move an older reader.\n- Returning to the bottom follows new content.\n\n```ts\nconst anchor = readingPositions.get(sessionId);\nrestoreReadingPosition(anchor);\n```'),
    });
    if (session.id === 'conversation-media') {
      messages[0].images = [media.attached];
      messages[1] = { ...messages[1], parts: undefined, text: mediaProse, images: [media.raster, media.vector], outputs: [
        { file: media.report, label: t('验收报告', 'Acceptance report'), kind: 'document' },
        { file: media.table, label: t('验证数据', 'Check data'), kind: 'spreadsheet' },
        { label: t('本地测试网页', 'Local test page'), kind: 'website', desktopOnly: true },
      ] };
    }
    return [session.id, messages];
  }));
  const status = new Map<string, WebRemoteActivityStatus>();
  const isRunning = (id: string) => {
    const activity = status.get(id);
    return activity === 'running' || activity === 'waiting';
  };
  const plan = new Map<string, boolean>();
  const permissions = new Map<string, PermissionPreset>();
  const acknowledged = new Set<string>();
  let rememberFullAccess = false;
  const decision = new Map<string, WebRemoteDecision>();
  const stop = new Map<string, string>();
  const runTimers = new Map<string, ReturnType<typeof setTimeout>[]>();
  const receipts = new Map<string, { target: string; result: WebRemoteSendReceipt }>();
  const permissionEdits = new Map<string, { sessionId: string; result: WebRemotePermissionResult }>();
  const pendingConsent = new Map<string, { target: string; token: string; finish(choice: WebRemotePermissionChoice): void }>();
  const scheduler: RemoteScheduleHost = { id: 'desktop-preview-host', name: sampleSessions[0].name,
    trusted: true, busy: false, model: 'step-5-preview', permission: 'ask' };
  const now = Date.now();
  const defaultTask = { cron: '0 9 * * 1-5', recurring: true, durable: true, createdAt: now - 5 * 86400000,
    nextFireAt: now + 86400000, online: true, hostId: scheduler.id, hostName: scheduler.name,
    hostSession: sampleSessions[0], revision: 'preview-revision' };
  const schedules = new Map<string, RemoteScheduleTask[]>([
    ['desktop', [
      { ...defaultTask, id: 'check-regressions', prompt: t('汇总最近的回归测试结果', 'Summarize recent regression results'),
        associatedSession: sampleSessions[1], history: [{ id: 'history-regressions', state: 'completed', updatedAt: now - 86400000,
          session: sampleSessions[1] }] },
      { ...defaultTask, id: 'check-changes', prompt: t('检查待整理的会话记录', 'Check chats that need organizing'),
        cron: '30 16 * * 5', desktopPausedAt: now - 2 * 86400000, history: [] },
    ]],
    ['guide', [{ ...defaultTask, id: 'check-guide', prompt: t('检查远程连接说明', 'Check the remote connection guide'),
      online: false, hostId: undefined, hostName: undefined, hostSession: undefined, revision: undefined,
      associatedSession: sampleSessions[2], history: [] }]],
  ]);
  const scheduleRequests = new Set<string>();
  const receiptTarget = (target: Target) => 'projectId' in target ? `new:${target.projectId}` : target.sessionId;
  const permissionOf = (id: string): PermissionPreset => permissions.get(id) ?? 'ask';
  const requestConsent = (target: string, id: string, decide: (choice: WebRemotePermissionChoice) => void) => {
    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.slice(0, 43), remainingMs = 120_000;
    const finish = (choice: WebRemotePermissionChoice) => {
      clearTimeout(expire);
      pendingConsent.delete(id);
      if (choice === 'remember') rememberFullAccess = true;
      decide(choice);
    };
    const expire = setTimeout(() => finish('cancel'), remainingMs);
    pendingConsent.set(id, { target, token, finish });
    return { token, remainingMs };
  };
  const livePage = (sessionId: string) => {
    const messages = page.get(sessionId);
    if (!messages) throw new Error('status-404');
    return { messages: structuredClone(messages) };
  };
  const finish = (id: string) => {
    for (const handle of runTimers.get(id) ?? []) clearTimeout(handle);
    runTimers.delete(id); decision.delete(id); stop.delete(id); status.delete(id);
  };
  const buildDecision = (kind: 'permission' | 'question' | 'plan'): WebRemoteDecision => {
    const id = crypto.randomUUID();
    if (kind === 'question') return { id, kind: 'question-permission',
      title: t('允许助手提问', 'Allow the assistant to ask'), text: t('助手需要你确认一个实现选择。', 'The assistant needs one implementation choice.'),
      options: ['Allow / 允许提问', 'Decline / 拒绝'] };
    if (kind === 'plan') return { id, kind, title: t('验证阅读位置', 'Verify reading position'),
      text: t('1. 记录当前可见的消息。\n2. 切换会话并恢复位置。\n3. 验证流式回复不会抢滚动。',
        '1. Record the visible message.\n2. Switch chats and restore the position.\n3. Check that streaming does not move the reader.'),
      options: ['Approve / 批准计划', 'Request changes / 要求修改', 'Reject / 拒绝'] };
    return { id, kind, title: t('修改测试文件', 'Update a test file'),
      text: t('在当前项目中补充阅读位置的回归测试。', 'Add a reading-position regression test in this project.'),
      options: ['Allow once / 仅本次允许', 'Decline / 拒绝'] };
  };
  const dispatchSend = ({ target, id, message, options }: Send): WebRemoteSendReceipt => {
    const created = 'projectId' in target ? {
      id: crypto.randomUUID(), projectId: target.projectId, name: Array.from(message.replace(/\s+/gu, ' ')).slice(0, 40).join(''),
    } : undefined;
    const sessionId = 'sessionId' in target ? target.sessionId : created!.id;
    if (created) {
      catalog = [created, ...catalog]; page.set(sessionId, []); permissions.set(sessionId, options.permission);
      if (options.permission === 'full-access') acknowledged.add(sessionId);
    }
    const messages = page.get(sessionId);
    if (!messages) throw new Error('status-404');
    const result: WebRemoteSendReceipt = { status: 'accepted', ...(created ? { session: created } : {}) };
    receipts.set(id, { target: receiptTarget(target), result });
    const position = (messages.at(-1)?.position ?? -1) + 1;
    messages.push({ position, text: message, quotes: options.quotes, role: 'user', truncated: false, timestamp: Date.now() });
    plan.set(sessionId, options.mode === 'plan'); status.set(sessionId, 'running'); stop.set(sessionId, crypto.randomUUID());
    const prose = t('收到，我先检查会话恢复。', 'Got it. I will check chat restoration first.');
    const reply: WebRemoteMessage = { position: position + 1, text: prose, role: 'assistant', truncated: false,
      parts: [{ type: 'text', text: prose }, { type: 'tools', items: [{ kind: 'read', state: 'running' }] }] };
    runTimers.set(sessionId, [
      setTimeout(() => { messages.push(reply); }, 750),
      setTimeout(() => {
        const tail = t('验证时会分别检查切换会话和回到底部。', 'The checks cover switching chats and returning to the latest message.');
        reply.text += `\n\n${tail}`;
        reply.parts = [{ type: 'text', text: prose }, { type: 'tools', items: [{ kind: 'read', state: 'done' }] }, { type: 'text', text: tail }];
        reply.timestamp = Date.now();
        finish(sessionId);
      }, 5100),
    ]);
    return result;
  };
  const handlers: { [K in Operation]: (input: Operations[K][0]) => Operations[K][1] | Promise<Operations[K][1]> } = {
    scan: () => {
      publish({ phase: 'scanning', notice: undefined });
      timer = setTimeout(() => {
        publish({ phase: 'pending', host: base.host });
        timer = setTimeout(() => publish({ phase: 'ready' }), 2600);
      }, 1200);
      return null;
    },
    cancel: () => { clearTimeout(timer); publish({ phase: 'pair', host: undefined }); return null; },
    retry: () => { publish({ phase: 'ready', notice: undefined }); return null; },
    disconnect: () => {
      clearTimeout(timer);
      publish({ phase: 'pair', host: undefined, notice: undefined, generation: state.generation + 1 });
      return null;
    },
    catalog: () => ({ projects: state.canSend ? projects : projects.map(({ canCreate: _canCreate, ...project }) => project),
      sessions: catalog, truncated: false }),
    activity: () => ({ sessions: [...status].map(([id, value]) => ({ id, status: value })) }),
    models: () => ({ models: [] }),
    transcript: ({ sessionId }) => { selected = sessionId; return livePage(sessionId); },
    image: async ({ sessionId, id }) => {
      if (sessionId !== 'conversation-media') throw new Error('status-404');
      if (id === media.vector.id) return { mime: 'image/svg+xml', data: encode(new TextEncoder().encode(svgSample)) };
      if (id !== media.raster.id && id !== media.attached.id) throw new Error('status-404');
      const response = await fetch(id === media.raster.id ? '/wordmark-dark.png' : iconAsset);
      if (!response.ok) throw new Error('status-404');
      return { mime: 'image/png', data: encode(new Uint8Array(await response.arrayBuffer())) };
    },
    saveOutput: ({ sessionId, id, name }) => {
      if (sessionId !== 'conversation-media' || ![media.report.id, media.table.id].includes(id)) throw new Error('status-404');
      const content = id === media.report.id ? mediaProse : 'case,result\nrestore,pass\nstreaming,pass\n';
      const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }));
      const link = document.createElement('a');
      link.href = url; link.download = name; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return { status: 'saved' };
    },
    live: ({ sessionId }) => {
      selected = sessionId;
      const running = isRunning(sessionId);
      const request = decision.get(sessionId);
      return { ready: !running, running, plan: plan.get(sessionId) ?? false, permission: permissionOf(sessionId),
        ...(state.permissionPicker ? { permissionReady: true } : {}),
        transcript: livePage(sessionId), ...(state.canControl ? { controls: {
          decisions: request ? [request] : [], localOnly: false, stop: stop.get(sessionId),
        } } : {}) };
    },
    tasks: ({ sessionId }) => examples[sessionId]?.inspector.tasks ?? emptyInspector.tasks,
    changes: ({ sessionId }) => examples[sessionId]?.inspector.changes ?? emptyInspector.changes,
    usage: ({ projectId }) => {
      if (!schedules.has(projectId)) throw new Error('status-404');
      return previewUsage(projectId);
    },
    schedules: ({ projectId }) => {
      const tasks = schedules.get(projectId);
      if (!tasks) throw new Error('status-404');
      return structuredClone({
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, tasks, history: tasks.flatMap(task => task.history), issues: [],
        hosts: projectId === 'desktop' ? [{ ...scheduler, busy: isRunning(sampleSessions[0].id),
          writable: state.canSchedule ? true as const : undefined }] : [],
      });
    },
    scheduleWrite: ({ projectId, change }) => {
      const tasks = schedules.get(projectId);
      if (!state.canSchedule || !tasks || projectId !== 'desktop' || isRunning(sampleSessions[0].id) ||
        scheduleRequests.has(change.requestId)) throw new Error('status-409');
      scheduleRequests.add(change.requestId);
      if (change.kind === 'create') {
        if (change.host !== scheduler.id) throw new Error('status-409');
        tasks.unshift({ ...defaultTask, id: crypto.randomUUID(), revision: crypto.randomUUID(), cron: change.cron,
          prompt: change.prompt, recurring: change.recurring, durable: change.durable, createdAt: Date.now(), history: [] });
      } else {
        const index = tasks.findIndex(task => task.id === change.task && task.online && task.revision === change.revision);
        if (index < 0) throw new Error('status-409');
        if (change.kind === 'delete') tasks.splice(index, 1);
        else tasks[index] = { ...tasks[index], revision: crypto.randomUUID(), cron: change.cron ?? tasks[index].cron,
          prompt: change.prompt ?? tasks[index].prompt, desktopPausedAt: change.paused === undefined ? tasks[index].desktopPausedAt
            : change.paused ? Date.now() : undefined };
      }
      return null;
    },
    send: async (send) => {
      const { target, id, options } = send;
      const key = receiptTarget(target);
      const seen = receipts.get(id);
      if (seen) return seen.target === key ? seen.result : { status: 'unknown' };
      if (sendScenario === 'slow') await new Promise(resolve => setTimeout(resolve, 2000));
      if (sendScenario === 'reject' || !state.canSend || 'sessionId' in target && isRunning(target.sessionId)) return { status: 'not-ready' };
      if (options.permission === 'full-access' && !state.permissionPicker) throw new Error('status-403');
      if ('sessionId' in target && options.permission !== permissionOf(target.sessionId)) return { status: 'not-ready' };
      if ('projectId' in target && options.permission === 'full-access' && !rememberFullAccess) {
        const confirmation = requestConsent(key, id, choice => {
          if (choice === 'cancel') receipts.set(id, { target: key, result: { status: 'cancelled' } });
          else dispatchSend(send);
        });
        const result: WebRemoteSendReceipt = { status: 'pending', confirmation };
        receipts.set(id, { target: key, result });
        return result;
      }
      const result = dispatchSend(send);
      if (unknown) { unknown = false; throw new Error('unavailable'); }
      return result;
    },
    receipt: ({ target, id }) => {
      const seen = receipts.get(id);
      return seen?.target === receiptTarget(target) ? seen.result : { status: 'unknown' };
    },
    permission: ({ sessionId, edit: { id, expected, preset } }) => {
      if (!state.permissionPicker || !page.has(sessionId)) throw new Error('status-403');
      if (permissionOf(sessionId) !== expected) return { status: 'not-ready' };
      if (preset !== 'full-access' || rememberFullAccess || acknowledged.has(sessionId)) {
        permissions.set(sessionId, preset);
        return { status: 'applied' };
      }
      const confirmation = requestConsent(sessionId, id, choice => {
        if (choice !== 'cancel') {
          permissions.set(sessionId, preset);
          acknowledged.add(sessionId);
        }
        permissionEdits.set(id, { sessionId, result: { status: choice === 'cancel' ? 'cancelled' : 'applied' } });
      });
      const result: WebRemotePermissionResult = { status: 'pending', confirmation };
      permissionEdits.set(id, { sessionId, result });
      return result;
    },
    permissionStatus: ({ sessionId, edit: { id } }) => {
      const edit = permissionEdits.get(id);
      if (!edit || edit.sessionId !== sessionId) throw new Error('status-404');
      return edit.result;
    },
    permissionAnswer: ({ target, answer: { id, choice, token } }) => {
      const consent = pendingConsent.get(id);
      if (!consent || consent.target !== receiptTarget(target) || (token === undefined ? choice !== 'cancel' : consent.token !== token))
        throw new Error('status-409');
      consent.finish(choice);
      return null;
    },
    decision: ({ sessionId, id, option }) => {
      const item = decision.get(sessionId);
      if (item?.id !== id) throw new Error('status-409');
      if (item.kind === 'question-permission' && option === 0) {
        decision.set(sessionId, { id: crypto.randomUUID(), kind: 'question', title: t('恢复位置', 'Restore position'),
          text: '', options: ['Submit', 'Cancel'], form: [{
            text: t('找不到原消息时，应该回哪里？', 'Where should the chat go when the original message is missing?'),
            options: [t('最近可读位置', 'Nearest readable position'), t('最新回复', 'Latest reply')], custom: true,
          }] });
      } else if (item.kind === 'plan' && option === 1) {
        decision.set(sessionId, { id: crypto.randomUUID(), kind: 'plan-feedback', title: t('计划修改意见', 'Plan feedback'),
          text: '', options: ['Submit', 'Cancel'], form: [{ text: t('希望怎么调整？', 'What should change?'), options: [], custom: true }] });
      } else finish(sessionId);
      return null;
    },
    stop: ({ sessionId, id }) => {
      if (stop.get(sessionId) !== id) throw new Error('status-409');
      const previous = page.get(sessionId)?.at(-1);
      if (previous?.role === 'assistant') {
        previous.parts = previous.parts?.map(part => part.type === 'tools'
          ? { ...part, items: part.items.map(item => item.state === 'running' ? { ...item, state: 'unknown' } : item) } : part);
      }
      finish(sessionId); status.set(sessionId, 'interrupted'); return null;
    },
  };
  const transport: RemoteTransport = {
    async request(action, input) {
      if (state.phase !== 'ready' && !['scan', 'cancel', 'retry', 'disconnect'].includes(action)) throw new Error('unavailable');
      return handlers[action](input);
    },
    subscribe(callback) { notify.add(callback); callback(state); return () => { notify.delete(callback); }; },
  };
  return {
    transport,
    takeover(kind: 'permission' | 'question' | 'plan' | 'unknown') {
      if (kind === 'unknown') { unknown = true; return; }
      if (state.phase !== 'ready' || !state.canControl || !page.has(selected)) return;
      finish(selected);
      decision.set(selected, buildDecision(kind)); status.set(selected, 'waiting'); stop.set(selected, crypto.randomUUID());
    },
    offline() { if (state.phase === 'ready') publish({ phase: 'offline', notice: t('与 Desktop 的连接已断开。', 'The connection to Desktop was lost.') }); },
  };
}
