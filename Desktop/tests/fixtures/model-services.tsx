import type { DesktopBridge, Preferences, RuntimeEvent, Snapshot } from '../../src/contracts';
import type { PluginPermissionRequest, PluginPermissionSnapshot } from '../../src/plugin-permissions';
import { pluginCardsCatalog } from './plugin-cards-preview-data';
import { changeFavoriteModel, type ModelFavoriteChange } from '../../src/model-favorites';
import { defaultModelPolicy, purposeTarget, type ModelServicesSettings, type ModelServicesSave } from '../../src/model-services';

const project = 'D:\\Preview\\隔离体验';
const history = ['帮我整理一下今天的开发计划'];
const session = { id: 'routing-demo', name: '模型服务 · 隔离体验', cwd: project, path: 'demo.jsonl',
  firstMessage: history[0], modified: new Date().toISOString(), messageCount: 2 };
const model = { provider: 'step', id: 'step-3.5-flash-2603', name: 'Step 3.5 Flash' };
const exampleProviders = [
  { source: 'deepseek', providerBrand: 'deepseek' as const, providerName: 'DeepSeek', destination: 'https://api.deepseek.com',
    models: ['deepseek-chat', 'deepseek-reasoner'] },
  { source: 'google', providerBrand: 'gemini' as const, providerName: 'Google Gemini', destination: 'https://generativelanguage.googleapis.com',
    models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'] },
  { source: 'bailian', providerBrand: 'bailian' as const, providerName: '阿里云百炼', destination: 'https://dashscope.aliyuncs.com',
    models: ['qwen-turbo', 'qwen-plus', 'qwen-max'] },
  { source: 'openrouter', providerName: 'OpenRouter', destination: 'https://openrouter.ai',
    models: ['anthropic/claude-sonnet-4', 'google/gemini-2.5-flash', 'openai/gpt-4.1-mini'] },
];
let settings: ModelServicesSettings = {
  revision: 1, hasJevKey: false,
  resources: [
    { ref: 'flash', provider: 'step', source: 'plan', providerName: 'Step Plan', providerBrand: 'stepfun', billing: 'plan',
      model: model.id, name: model.name, destination: 'https://api.stepfun.com', pluginModels: ['step-5', 'stepaudio-2.5-tts', 'stepaudio-2.5-asr'] },
    { ref: 'luna', decisionsRef: 'decisions:luna', provider: 'desktop-custom-openai', source: 'openai',
      providerName: 'OpenAI', providerBrand: 'openai', billing: 'custom', model: 'gpt-6-luna',
      name: 'GPT-6 Luna', destination: 'https://api.openai.com' },
    ...exampleProviders.flatMap(({ models, ...provider }) => models.map(name => ({
      ...provider, ref: `${provider.source}:${name}`, provider: `desktop-custom-${provider.source}`,
      billing: 'custom' as const, model: name, name }))),
    ...['Qwen3 8B', 'Gemma 3 4B', 'Qwen3 4B'].map(name => ({
      ref: name, decisionsRef: `decisions:${name}`, provider: 'desktop-custom-local', source: 'local', providerName: '本地模型', billing: 'custom' as const,
      model: name, name, destination: 'http://127.0.0.1:8080' })),
  ],
  policy: { ...defaultModelPolicy(), auxiliaryPool: { members: ['flash', 'Qwen3 8B', 'luna'], default: 'flash' },
    decisionPool: { members: ['luna'], default: 'luna' },
    next: 'inherit', title: 'inherit', history: true,
    share: ['plan', 'deepseek:deepseek-chat', 'google:gemini-2.5-flash', 'google:gemini-2.5-flash-lite', 'bailian'] },
};
const flags = () => ({ revision: settings.revision, next: !!purposeTarget(settings.policy, 'next'),
  draft: settings.policy.history || !!purposeTarget(settings.policy, 'completion') });
const snapshot: Snapshot = {
  preferences: { theme: 'light', language: 'zh', workspace: project, workspaces: [project], favoriteModels: [model] },
  status: 'connected', runtimeId: 'preview', permissionPreset: 'ask', suggestions: flags(),
  state: { sessionId: session.id, sessionName: session.name, isStreaming: false, model },
  models: [model], sessions: [session], messages: [{ role: 'user', content: history[0] },
    {role:'assistant', content:'今天有三件事：调整输入建议、梳理模型路由设置、验证插件授权。', stopReason:'stop'}],
};
const listeners = new Set<(event: RuntimeEvent) => void>();
const emit = (event: RuntimeEvent) => listeners.forEach(listener => listener(event));
const noop = () => {};
const preview = pluginCardsCatalog();
const permissions = new Map<string, PluginPermissionSnapshot>();
for (const plugin of preview.plugins) {
  const audio = plugin.id === 'dfsc-stepaudio';
  if (!plugin.package || !audio && plugin.id !== 'bilibili-video-research') continue;
  const capabilities = audio ? ['model.tts', 'account.voices'] as const : ['model.text', 'model.image', 'model.asr'] as const;
  plugin.package.frontends = [{ id: 'preview', title: plugin.name, surfaces: ['sidebar'], entry: 'index.html',
    host: { version: 1, permissions: [...capabilities] } }];
  permissions.set(plugin.package.ref, { revision: '1', shared: true, storage: false, channel: 'plan', region: 'cn',
    usage: { day: new Date().toISOString().slice(0, 10), used: { requests: audio ? 20 : 6 }, limits: audio ? { requests: 100 } : {} },
    rows: capabilities.map((capability, i) => ({ id: String(i), caller: 'frontend', entry: 'preview', capability,
      shared: true, decision: 'allow', model: audio ? i === 0 ? 'stepaudio-2.5-tts' : '' : i === 2 ? 'stepaudio-2.5-asr' : 'step-5' })) });
}
const catalog = async () => structuredClone(preview);
window.desktop = {
  platform: 'win32', snapshot: async () => structuredClone(snapshot),
  onEvent(callback: (event: RuntimeEvent) => void) { listeners.add(callback); return () => listeners.delete(callback); },
  preferences: async ({modelFavorite, ...patch}: Partial<Preferences> & {modelFavorite?: ModelFavoriteChange}) => {
    if (modelFavorite) patch.favoriteModels = changeFavoriteModel(snapshot.preferences.favoriteModels, modelFavorite);
    snapshot.preferences = { ...snapshot.preferences, ...patch };
    return structuredClone(snapshot.preferences);
  },
  async modelServicesSettings() { return settings; },
  async pluginPermissions(input: PluginPermissionRequest) {
    const state = permissions.get(input.ref)!;
    if (input.action === 'budget') state.usage.limits = input.limits;
    if (input.action === 'change') state.rows.find(row => row.id === input.id)!.decision = input.decision === 'reset' ? undefined : input.decision;
    if (input.action === 'revoke') state.rows.forEach(row => { row.decision = undefined; });
    const share = settings.policy.share;
    state.shared = share.some(key => key === 'plan' || key.startsWith('plan:'));
    for (const row of state.rows) row.shared = state.shared && (!row.model || share.includes('plan') || share.includes(`plan:${row.model}`));
    return structuredClone(state);
  },
  pluginRepositoryInfo: async () => ({ status: 'unknown' }),
  onPluginFrontendsChanged: () => noop,
  async saveModelServices(input: ModelServicesSave) {
    settings = { ...settings, policy: input.policy, revision: settings.revision + 1,
      hasJevKey: input.jevKey === undefined ? settings.hasJevKey : Boolean(input.jevKey) };
    snapshot.suggestions = flags();
    emit({ type: 'desktop_suggestions', flags: snapshot.suggestions });
    return settings;
  },
  async cancelPromptSuggestion() {},
  async dismissReplyPrediction() {},
  async promptSuggestion(_owner: string, prefix: string) {
    if (!prefix) return history.length % 2 ? '先帮我把任务按优先级排一下' : '再帮我估算一下每项任务的时间';
    if (prefix.trim().length < 2) return;
    const match = settings.policy.history && history.find(text => text.startsWith(prefix) && text !== prefix);
    if (match) return match.slice(prefix.length);
    if (purposeTarget(settings.policy, 'completion') && !prefix.endsWith('例子')) return '，再给我一个具体的例子';
  },
  async command(type: string, args: { message: string }) {
    if (type !== 'prompt') return type === 'get_available_thinking_levels' ? { levels: [] } : { commands: [] };
    history.push(args.message);
    snapshot.messages.push({ role: 'user', content: args.message });
    emit({ type: 'agent_start' });
    setTimeout(() => {
      snapshot.messages.push({ role: 'assistant', content: '先调整输入建议，再检查路由设置。最后用独立插件验证授权。', stopReason: 'stop' });
      snapshot.suggestionRound = history.length;
      emit({ type: 'agent_end' });
    }, 500);
    return {};
  },
  systemTheme: async () => ({ systemDark: false }),
  windowControl: async () => ({ focused: true, maximized: false, fullscreen: false }),
  updateState: async () => ({ status: 'idle', currentVersion: '1.0.5', channel: 'preview' }),
  onUpdateEvent: () => noop, browserList: async () => ({ revision: 0, tabs: [] }), browserLayout: async () => {},
  onBrowserEvent: () => noop, terminalList: async () => [], onTerminalEvent: () => noop,
  summary: async () => ({ sessionId: session.id, tasks: [], mcp: [], skillCount: 0 }),
  settings: async () => ({ account: { loggedIn: false, validity: 'missing' }, profiles: [], mcp: {}, skills: [], providers: [] }),
  capabilityCatalog: catalog, pluginDesktopCatalog: catalog, artifactFiles: async () => [],
  turnUndo: async () => ({ state: 'unavailable' }),
  repositoryDiff: async () => ({ state: 'not-git', bases: [], files: [], added: 0, removed: 0, truncated: false }),
} as unknown as DesktopBridge;
await import('../../src/main');
const ready = () => {
  if (!listeners.size || !document.querySelector('.composer-input') || !document.body.innerText.includes(history[0]))
    return requestAnimationFrame(ready);
  snapshot.suggestionRound = history.length;
  emit({ type: 'agent_end' });
  if (location.hash !== '#chat') emit({ type: 'desktop_main_action', action: 'settings', payload: 'model-routing' });
};
requestAnimationFrame(ready);
