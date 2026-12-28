import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SubagentDefinitionsSettings } from '../../src/SubagentDefinitionsSettings';
import { Bot, Route } from 'lucide-react';
import { ModelRoutingSettings } from '../../src/ModelRoutingSettings';
import { defaultModelPolicy, type ModelServicesSettings } from '../../src/model-services';
import { applyTheme } from '../../src/theme';
import type { DesktopBridge } from '../../src/contracts';
import type { SubagentDefinition } from '../../src/subagent-definitions';
import '../../src/style.css';
import '../../src/layout.css';
import '../../src/appearance.css';
import '../../src/settings-dialog.css';
import '../../src/skills-settings.css';

const dark = new URLSearchParams(location.search).get('theme') !== 'light';
const language = new URLSearchParams(location.search).get('language') === 'en' ? 'en' : 'zh';
applyTheme(dark ? 'original-dark' : 'original-light', false);
const roles: SubagentDefinition[] = [
  { id: 'review', source: 'builtin', description: '检查代码更改', prompt: 'Review the changes.', tools: ['read_file'], model: null },
  { id: 'custom:auditor', source: 'personal', slug: 'auditor', displayName: '审查专家',
    description: '检查项目', prompt: 'Inspect the project.', tools: ['read_file'], model: null, profile: 'read', revision: 'fixture' },
  { id: 'plugin:agent-team:review', source: 'plugin', pluginId: 'agent-team', displayName: '代码审查员',
    displayNameSource: 'compatibility', aliases: ['审查专家', '代码检查'], aliasesSource: 'compatibility',
    description: '检查代码与测试', prompt: '只检查指定的差异。', tools: ['read_file', 'search_files'], model: null },
  { id: 'plugin:agent-team:plan', source: 'plugin', pluginId: 'agent-team', displayName: '方案设计师',
    displayNameSource: 'author', aliases: ['代码审查员'], aliasesSource: 'author',
    description: '规划方案', prompt: 'Plan the changes.', tools: ['read_file'], model: null },
  { id: 'plugin:agent-team:refactor', source: 'plugin', pluginId: 'agent-team', displayName: '重构专家',
    displayNameSource: 'compatibility', aliases: [], aliasesSource: 'author',
    description: '改进结构', prompt: 'Improve the structure.', tools: ['read_file'], model: null },
];
type FixtureBridge = Pick<DesktopBridge, 'subagentDefinitions' | 'saveSubagentDefinition' | 'removeSubagentDefinition' |
  'copyText' | 'subagentRoleSettings' | 'saveSubagentRole' | 'revokePluginSubagentRole'>;

const preview = new URLSearchParams(location.search).has('personal');
const params = new URLSearchParams(location.search);
const adding = params.has('add');
const decision = { anchor: 'routing-decision' };
const noop = () => {};
let routing: ModelServicesSettings = {
  revision: 1, hasJevKey: true,
  resources: [
    ['step', 'Step', 'flash', 'Step Flash'], ['step', 'Step', 'step-5', 'step-5'],
    ['openai', 'OpenAI', 'gpt-6.1-terra', 'gpt-6.1-terra'], ['openai', 'OpenAI', 'gpt-6.2-sol', 'gpt-6.2-sol'],
    ['step', 'Step', 'step-mini', 'Step Mini'],
    ['local', 'local', 'review', 'Review Pro'], ['local', 'local', 'review-lite', 'Review Lite'],
  ].map(([provider, providerName, model, name]) => ({ ref: model, source: provider, provider, providerName, model, name,
    billing: provider === 'step' ? 'plan' : 'custom', destination: 'preview.invalid' })),
  policy: { ...defaultModelPolicy(), title: 'legacy', next: 'inherit', decision: 'inherit',
    auxiliaryPool: { members: ['flash', 'review', 'gpt-6.1-terra'], default: 'flash' },
    decisionPool: { members: adding ? ['review'] : ['review', 'gpt-6.1-terra', 'flash', 'jev'], default: 'review' } },
};
const routingBridge: Pick<DesktopBridge, 'modelServicesSettings' | 'saveModelServices'> = {
  modelServicesSettings: async () => routing,
  saveModelServices: async ({ policy }) => (routing = { ...routing, policy, revision: routing.revision + 1 }),
};
const key = 'dfsc-role-preview-v1';
const samples: SubagentDefinition[] = ['general', 'explore', 'review', 'planner'].map(id => ({
  source: 'builtin', id, description: '内置子代理', model: null, tools: null, prompt: `You are the ${id} agent.`,
}));
samples.push({ source: 'personal', id: 'custom:ping-agent', slug: 'ping-agent', displayName: '服务巡检员',
  description: '检查服务连通性，定位异常并整理巡检报告。', prompt: '只读取健康状态和日志。按影响范围列出异常、证据和建议，不修改线上状态。',
  revision: 'example', model: 'step/flash', profile: 'selected', tools: ['read_file', 'search_files', 'monitor__ping'],
  policy: { enabled: true, color: 'green', effort: 'medium', servers: { monitor__ping: 'monitor' }, inject: true } });
const list = (): SubagentDefinition[] => JSON.parse(localStorage.getItem(key) ?? 'null') ?? samples;
const store = (items: SubagentDefinition[]) => localStorage.setItem(key, JSON.stringify(items));
const roleTools = Object.entries({ monitor: ['ping', 'health', 'logs', 'restart'], docs: ['search', 'get_page'], git: ['list_issues', 'create_issue'] })
  .flatMap(([server, names]) => names.map(name => ({ name: `${server}__${name}`, server })));
const personal: FixtureBridge = {
  subagentDefinitions: async () => ({ available: true, nameMappingAvailable: true, policyAvailable: true,
    project: 'D:\\Projects\\Demo', roleTools, roles: list() }),
  saveSubagentDefinition: async input => {
    const id = `custom:${input.slug}`;
    const previous = list().find(role => role.id === id);
    if ((previous?.source === 'personal' ? previous.revision : null) !== input.revision) throw new Error('subagent:conflict');
    const saved = { ...input, id, revision: crypto.randomUUID(), source: 'personal' as const, tools: input.tools ?? [] };
    store([...list().filter(role => role.id !== id), saved]);
    return saved;
  },
  removeSubagentDefinition: async input => { store(list().filter(role => role.id !== `custom:${input.slug}`)); return null; },
  subagentRoleSettings: async () => ({ available: false, values: {} }), saveSubagentRole: async () => ({}),
  copyText: text => navigator.clipboard.writeText(text), revokePluginSubagentRole: async () => {},
};
function Fixture() {
  const [showRouting, setShowRouting] = useState(preview && params.has('routing'));
  const [favorites, setFavorites] = useState<{ provider: string; id: string }[]>([
    { provider: 'openai', id: 'gpt-6.1-terra' }, { provider: 'openai', id: 'gpt-6.2-sol' }, { provider: 'step', id: 'step-5' },
  ]);
  const favorite: NonNullable<React.ComponentProps<typeof ModelRoutingSettings>['onFavorite']> = async ({ provider, id }, add) =>
    setFavorites(items => add ? [...items, { provider, id }] : items.filter(item => item.provider !== provider || item.id !== id));
  const [session, setSession] = useState<{ runtimeId: string; sessionId: string; name: string } | undefined>(
    { runtimeId: 'runtime-a', sessionId: 'session-a', name: '测试会话 A' });
  const [authority, setAuthority] = useState(true);
  const [revokeMode, setRevokeMode] = useState<'normal' | 'late-success' | 'late-failure'>('normal');
  const [calls, setCalls] = useState<string[][]>([]);
  const bridge = useMemo<FixtureBridge>(() => ({
    subagentDefinitions: async () => ({ available: true, nameMappingAvailable: true, pluginAuthorityAvailable: authority, roles }),
    saveSubagentDefinition: async input => ({ ...input, source: 'personal', id: `custom:${input.slug}`,
      tools: ['read_file'], revision: 'fixture' }),
    removeSubagentDefinition: async () => null,
    copyText: async () => {},
    subagentRoleSettings: async () => ({ available: false, values: {} }),
    saveSubagentRole: async () => ({}),
    revokePluginSubagentRole: async (...args) => {
      setCalls(previous => [...previous, args]);
      if (revokeMode !== 'normal') {
        setSession({ runtimeId: 'runtime-b', sessionId: 'session-b', name: '测试会话 B' });
        await new Promise(resolve => setTimeout(resolve, 100));
        if (revokeMode === 'late-failure') throw new Error('fixture failure');
      }
    },
  }), [authority, revokeMode]);
  return <div className="modal-backdrop settings-backdrop">
    <section className="settings-dialog" aria-label="设置预览">
      <header><h2>设置</h2></header>
      <div className="settings-layout">
        {preview ? <nav>
          <button className={showRouting ? 'selected' : ''} aria-label="模型路由" onClick={() => setShowRouting(true)}><Route size={16}/>模型路由</button>
          <button className={!showRouting ? 'selected' : ''} aria-label="子代理" onClick={() => setShowRouting(false)}><Bot size={16}/>子代理</button>
        </nav> : <nav aria-label="测试控制">
          <button className="selected">子代理</button>
          <button onClick={() => setSession({ runtimeId: 'runtime-b', sessionId: 'session-b', name: '测试会话 B' })}>切换会话</button>
          <button onClick={() => setSession(undefined)}>停用会话</button>
          <button onClick={() => setAuthority(false)}>停用授权能力</button>
          <button onClick={() => setRevokeMode('late-success')}>切换后返回成功</button>
          <button onClick={() => setRevokeMode('late-failure')}>切换后返回失败</button>
          <output aria-label="调用记录">{JSON.stringify(calls)}</output>
        </nav>}
        <div className={showRouting ? 'settings-content' : 'settings-content is-subagents'}>
          {showRouting ? <ModelRoutingSettings bridge={routingBridge} language={language} location={decision}
            favoriteModels={favorites} onFavorite={favorite} onReady={noop} onProviders={noop}/> :
          <SubagentDefinitionsSettings bridge={preview ? personal : bridge} language={language} favoriteModels={favorites}
            onFavorite={favorite} models={preview ? [
            { provider: 'step', id: 'flash', name: 'Step Flash', contextWindow: 128000, input: ['text'], reasoning: true, thinkingLevels: ['low', 'medium', 'high'] },
            { provider: 'local', id: 'review', name: 'Review Pro', contextWindow: 256000, input: ['text', 'image'], reasoning: true, thinkingLevels: ['medium', 'high', 'max'] },
          ] : []} currentSession={preview && session ? { ...session, model: {
            provider: 'local', id: 'review', name: 'Review Pro', contextWindow: 256000, input: ['text'], reasoning: true,
          } } : session}/>}
        </div>
      </div>
    </section>
  </div>;
}

createRoot(document.querySelector('#root')!).render(<Fixture/>);
