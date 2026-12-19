import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { preview } from 'vite';
import { webRemoteCsp } from '../electron/web-remote-csp.ts';

const project = { id: 'phone-preview', name: 'Desktop for Step Code', canCreate: true };
const referenceProject = { id: 'phone-reference', name: '发布文档', canCreate: true };
const projects = [project, referenceProject];
const sample = 'workbench';
const done = { id: 'structure', subject: '核对手机与桌面布局', description: '统一输入栏和会话目录的行为。', status: 'completed' };
const next = { id: 'via', subject: '在 Via 验证键盘与重连', description: '读旧消息时保持当前位置，键盘打开后也能发送。', status: 'pending' };
const changes = { added: 2, removed: 1, incomplete: false, files: [
  { path: 'Desktop/web-remote/style.css', added: 2, removed: 1, edits: [{ id: '0', added: 2, removed: 1, rows: [
    { kind: 'hunk', text: '@@ -81,3 +81,4 @@' },
    { kind: 'context', oldLine: 81, newLine: 81, text: '.web-reader-dock {' },
    { kind: 'remove', oldLine: 82, text: '  padding-bottom: 10px;' },
    { kind: 'add', newLine: 82, text: '  padding-bottom: max(10px, env(safe-area-inset-bottom));' },
    { kind: 'add', newLine: 83, text: '  min-width: 0;' },
    { kind: 'context', oldLine: 83, newLine: 84, text: '}' },
  ] }] },
] };
const scenarios = [
  { id: sample, name: '手机端联调', prompt: '把这轮浏览器访问的布局和回归结果整理一下。',
    process: [
      { type: 'text', text: '我先核对了共享聊天框和正文，再检查窄屏下两侧面板。' },
      { type: 'tools', items: [{ kind: 'read', state: 'done' }, { kind: 'edit', state: 'done' }, { kind: 'command', state: 'done' }] },
      { type: 'text', text: '### 布局核对\n\n- 正文独立滚动，输入框固定在底部。\n- 窄屏的目录和摘要从两侧打开。\n- 断线后恢复会话位置，不重发消息。\n\n```css\n.web-reader-dock { min-width: 0; }\n```\n\n可先核对两端布局，随后再做 Via 真机验收。' },
    ], overview: true },
  { id: 'permission', name: '权限审批', prompt: '检查手机端的回归测试。', reply: '开始检查前，我需要你确认这次操作。',
    decision: { id: 'review-operation', kind: 'permission', title: '批准执行命令',
      text: '此命令会运行浏览器访问的界面回归。\n\npnpm test -- --test-name-pattern=web-remote',
      options: ['Allow once / 允许一次', 'Deny / 拒绝'] } },
  { id: 'question', name: '回答问题', prompt: '把远程接手的验收范围定一下。', reply: '我先确认一下这次的验收范围。',
    decision: { id: 'scope-question', kind: 'question', title: '回答问题', text: '', options: ['Submit', 'Cancel'],
      form: [{ text: '这一轮先验证哪些设备？', options: ['只验手机', '手机和电脑一起验'], custom: true }] } },
  { id: 'plan', name: '审阅计划', prompt: '先写出联调计划，再实施。', reply: '计划整理好了，等你审阅后再继续。',
    decision: { id: 'review-plan', kind: 'plan', title: '审阅计划',
      text: '批准后将退出规划并开始实施。\n\n### 联调计划\n\n1. 在 Desktop 打开项目中的会话。\n2. 验证手机与电脑操作同一请求时只结算一次。\n3. 检查断线不会重发。',
      options: ['Approve plan / 批准计划', 'Request refinements / 要求修改', 'Keep planning / 继续规划'] } },
  { id: 'stop', name: '停止当前轮', prompt: '整理一次较长的测试报告。', reply: '正在检查界面、连接、回执和运行状态。', stop: 'preview-turn' },
  { id: 'notes', name: '发布说明', projectId: referenceProject.id, prompt: '整理这次更新的说明。',
    reply: '### 本次更新\n\n- 移动端会话抽屉与搜索\n- 各会话独立保留草稿与阅读位置\n- 回到前台后重新验证连接' },
];
const context = [
  ['user', '这轮只调整浏览器访问，不改日用配置。'],
  ['assistant', '当前验收会在隔离配置里进行。桌面和手机会看到同一个会话。'],
  ['user', '手机在读旧消息的时候，新的回复不要把我拉到底。'],
  ['assistant', '可以。正文独立滚动；需要跟上进度时，点输入栏上方的向下箭头。'],
  ['user', '设备断开的时候，已经开始的任务不要跟着停。'],
  ['assistant', '断开设备不会中断任务。需要停止时，明确选择当前轮次。'],
];
const makeMessages = entries => entries.map(([role, text], i) => ({ position: i + 1, role, text, truncated: false }));

export async function previewWebRemote({ port = 5215, outDir = process.env.DESKTOP_WEB_REMOTE_DIST ?? 'dist/web-remote' } = {}) {
  const states = new Map(), receipts = new Map();
  const reset = () => {
    states.clear(); receipts.clear();
    for (const row of scenarios) {
      const reply = row.process?.filter(part => part.type === 'text').map(part => part.text).join('\n\n') ?? row.reply;
      const messages = makeMessages([...context, ['user', row.prompt], ['assistant', reply]]);
      if (row.process) messages.at(-1).parts = row.process;
      states.set(row.id, { session: { id: row.id, name: row.name, projectId: row.projectId ?? project.id },
        decisions: row.decision ? [row.decision] : [], stop: row.stop, messages, overview: row.overview });
    }
  };
  const append = (state, role, text, parts) => state.messages.push({ position: state.messages.length + 1, role, text,
    truncated: false, ...(parts ? { parts } : {}) });
  const begin = (state, message) => {
    append(state, 'user', message);
    append(state, 'assistant', '已收到消息，开始核对本轮记录。', [
      { type: 'text', text: '已收到消息，开始核对本轮记录。' },
      { type: 'tools', items: [{ kind: 'read', state: 'running' }] },
    ]);
    state.stop = randomUUID();
    state.finishAt = Date.now() + 5500;
    state.overview = true;
  };
  reset();
  return preview({
    preview: { host: '127.0.0.1', port, strictPort: false, headers: { 'Content-Security-Policy': webRemoteCsp } },
    build: { outDir: resolve(outDir) },
    plugins: [{ name: 'web-remote-workbench-preview', configurePreviewServer(server) {
      server.middlewares.use(async (req, res, middlewareNext) => {
        if (!req.url?.startsWith('/api/')) return middlewareNext();
        const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
        for (const state of states.values()) if (state.finishAt && state.finishAt <= Date.now()) {
          state.stop = undefined; state.finishAt = undefined;
          const last = state.messages.at(-1);
          last.parts[1].items[0].state = 'done';
          const result = '核对完成。可在右侧查看任务清单与本轮变更。';
          last.parts.push({ type: 'text', text: result }); last.text += `\n\n${result}`;
        }
        if (req.url === '/api/bootstrap') return reply(200, { phase: 'ready', csrf: 'preview', canSend: true, canControl: true, preview: true, sample });
        if (req.url === '/api/catalog') return reply(200, { projects, truncated: false,
          sessions: [...states.values()].map(state => state.session) });
        if (req.url === '/api/activity') return reply(200, { sessions: [...states].flatMap(([id, item]) =>
          item.decisions.length ? [{ id, status: 'waiting' }] : item.stop ? [{ id, status: 'running' }] : []) });
        if (req.url === '/api/disconnect') { reset(); return reply(200, { phase: 'pair' }); }
        const [, , area, id, action] = req.url.split('/');
        const state = area === 'transcript' ? states.get(id) : undefined;
        const project = area === 'project' ? projects.find(p => p.id === id) : undefined;
        if (!state && !project) return reply(404, { error: 'not-found' });
        if (req.method === 'GET' && state) {
          const sendReady = !state.stop && !state.decisions.length;
          if (action === 'controls') return reply(200, { decisions: state.decisions, localOnly: false, stop: state.stop });
          if (action === 'tasks') return reply(200, { plan: state.overview ? '移动端联调' : undefined,
            tasks: state.overview ? [done, next] : [], history: state.overview ? [{ id: 'network', title: '连接验证',
              tasks: [{ id: 'pair', subject: '核对配对和项目范围', description: '', status: 'completed' }] }] : [],
            truncated: false, outcome: sendReady ? 'completed' : 'running' });
          if (action === 'changes') return reply(200, state.overview ? changes : { added: 0, removed: 0, incomplete: false, files: [] });
          if (action === 'live') return reply(200, { messages: state.messages, sendReady });
          if (!action) return reply(200, { messages: state.messages });
          return reply(404, { error: 'not-found' });
        }
        const chunks = []; let length = 0;
        for await (const chunk of req) { length += chunk.length; if (length > 48000) return reply(413, {}); chunks.push(chunk); }
        let data;
        try { data = JSON.parse(Buffer.concat(chunks).toString()); } catch { return reply(400, { error: 'invalid-input' }); }
        if (action === 'send' || action === 'send-status') {
          const key = JSON.stringify([area, id, data.id]), previous = receipts.get(key);
          if (action === 'send-status') return previous ? reply(200, previous) : reply(404, { error: 'receipt-not-found' });
          if (previous) return reply(200, previous);
          if (typeof data.message !== 'string' || !data.message.trim()) return reply(400, { error: 'invalid-input' });
          if (state?.stop || state?.decisions.length) return reply(200, { status: 'not-ready' });
          const session = project ? { id: randomUUID(), projectId: project.id, name: '新会话' } : undefined;
          const target = session ? { session, messages: [], decisions: [] } : state;
          if (session) states.set(session.id, target);
          begin(target, data.message);
          const receipt = { status: 'accepted', ...(session ? { session } : {}) };
          receipts.set(key, receipt);
          return reply(200, receipt);
        }
        if (state && action === 'interrupt' && state.stop && data.id === state.stop) {
          state.stop = undefined; state.finishAt = undefined;
          append(state, 'assistant', '当前轮已停止。'); return reply(200, { status: 'stopped' });
        }
        if (state && action === 'decision' && data.id === state.decisions[0]?.id) {
          state.decisions = id === 'plan' && data.option === 1 ? [{
            id: 'plan-feedback', kind: 'plan-feedback', title: '计划修改意见', text: '', options: ['Submit', 'Cancel'],
            form: [{ text: '计划需要怎么改？', options: [], custom: true }],
          }] : [];
          append(state, 'assistant', '已收到你的决定。'); return reply(200, { status: 'submitted' });
        }
        return reply(409, { error: 'stale' });
      });
    } }],
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const server = await previewWebRemote();
  console.log(`Loopback UI preview: ${server.resolvedUrls.local[0]}`);
}
