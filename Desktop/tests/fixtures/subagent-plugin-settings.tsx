import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SubagentDefinitionsSettings } from '../../src/SubagentDefinitionsSettings';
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

function Fixture() {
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
        <nav aria-label="测试控制">
          <button className="selected">子代理</button>
          <button onClick={() => setSession({ runtimeId: 'runtime-b', sessionId: 'session-b', name: '测试会话 B' })}>切换会话</button>
          <button onClick={() => setSession(undefined)}>停用会话</button>
          <button onClick={() => setAuthority(false)}>停用授权能力</button>
          <button onClick={() => setRevokeMode('late-success')}>切换后返回成功</button>
          <button onClick={() => setRevokeMode('late-failure')}>切换后返回失败</button>
          <output aria-label="调用记录">{JSON.stringify(calls)}</output>
        </nav>
        <div className="settings-content is-subagents">
          <SubagentDefinitionsSettings bridge={bridge} language={language} models={[]} currentSession={session}/>
        </div>
      </div>
    </section>
  </div>;
}

createRoot(document.querySelector('#root')!).render(<Fixture/>);
