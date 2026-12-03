import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Zap } from 'lucide-react';
import { AppTooltip } from '../../src/AppTooltip';
import { HooksSettings } from '../../src/HooksSettings';
import { PluginRuntimeHooks } from '../../src/PluginRuntimeHooks';
import { PluginWorkspace } from '../../src/PluginWorkspace';
import { applyTheme } from '../../src/theme';
import type { HookRuntimeBridge, HookRuntimeGrantView, HookRuntimeResourceView, HookRuntimeScope } from '../../src/hook-runtime-contract';
import type { HookSettings } from '../../src/hooks-contract';
import type { PluginDesktopEntry } from '../../src/plugin-desktop';
import '../../src/style.css';
import '../../src/layout.css';
import '../../src/theme.css';
import '../../src/appearance.css';
import '../../src/settings-dialog.css';

const params = new URLSearchParams(location.search);
const zh = params.get('lang') === 'zh';
const language = zh ? 'zh' : 'en';
document.documentElement.lang = zh ? 'zh-CN' : 'en';
applyTheme(params.get('theme') === 'dark' ? 'dark' : 'light', false);
const projects = [
  { ref: 'alpha', label: zh ? '示例项目' : 'Alpha project', trusted: true },
  { ref: 'beta', label: zh ? '第二项目' : 'Beta project', trusted: true },
  { ref: 'denied', label: zh ? '未授权工作区' : 'Restricted workspace', trusted: false },
];
const automate: HookRuntimeScope = {
  id: 'review-edits', on: 'tool.finished', origins: ['local', 'subagent'], match: { category: 'edit' },
  fields: ['tool.name'], amend: [], actions: [
    { id: 'verify', kind: 'command.runRecipe', fields: [] },
    { id: 'send', kind: 'http.postProfile', fields: ['result'] },
    { id: 'publish', kind: 'panel.publish', fields: ['result'] },
  ],
};
const guard: HookRuntimeScope = { id: 'guard-writes', on: 'tool.beforeExecute', origins: ['local', 'subagent'],
  match: { category: 'write' }, fields: ['tool.projectPath'], amend: ['tool.projectPath'], actions: [] };
const packageRef = 'fixture-verified-package';
let grants: HookRuntimeGrantView[] = [
  { key: 'guard-required', name: 'Write protection', projectRef: 'alpha', revision: 'old-grant-uuid', source: 'plugin',
    available: false, protection: true, scope: guard },
  { key: 'guard-offline', name: 'Offline protection', projectRef: 'offline', revision: 'retired-grant-uuid', source: 'plugin',
    available: false, protection: true, scope: { ...guard, id: 'offline-guard' } },
  { key: 'beta-observation', name: 'Quality Checks', projectRef: 'beta', revision: 'beta-grant-uuid', source: 'plugin',
    available: true, protection: false, scope: automate, bindings: { verify: 'recipe-beta', send: 'http-beta' } },
];
let resources: HookRuntimeResourceView[] = [
  { id: 'recipe-alpha', name: 'Alpha tests', kind: 'command.runRecipe', projectRef: 'alpha', revision: 'recipe-r1',
    detail: 'C:/Isolated Hook paths/project-tests.exe', args: ['--verify', 'reports with spaces'] },
  { id: 'http-alpha', name: 'Alpha callback', kind: 'http.postProfile', projectRef: 'alpha', revision: 'http-r1',
    detail: 'https://events.example.com/checks', fields: ['result'] },
  { id: 'http-alpha-wrong', name: 'Incompatible profile', kind: 'http.postProfile', projectRef: 'alpha', revision: 'http-r2',
    detail: 'https://events.example.com/other', fields: ['other'] },
  { id: 'recipe-beta', name: 'Beta tests', kind: 'command.runRecipe', projectRef: 'beta', revision: 'recipe-r2',
    detail: 'C:/Other projects/project-tests.exe' },
  { id: 'http-beta', name: 'Beta callback', kind: 'http.postProfile', projectRef: 'beta', revision: 'http-r3',
    detail: 'https://events.example.com/beta', fields: ['result'] },
  { id: 'http-offline', name: 'Offline callback', kind: 'http.postProfile', projectRef: 'offline', revision: 'http-r4',
    detail: 'https://events.example.com/offline', fields: ['result'] },
];
const calls: { type: string; input: unknown }[] = [];
const controls = { calls, cancelNext: '', failNext: undefined as { type: string; code: string } | undefined,
  grantKeys: () => grants.map(row => row.key) };
Object.assign(window, { hookRuntimeFixture: controls });
const legacy: HookSettings = { projects, rules: [], actions: [], history: [] };
const allSettings = () => structuredClone({ supported: true, projects, grants, resources, history: [] });
const handlers = () => [automate, guard].map(scope => ({ scope, revision: `${scope.id}-declaration-hash` }));
function checkFailure(type: string) {
  if (controls.failNext?.type !== type) return;
  const { code } = controls.failNext;
  controls.failNext = undefined;
  throw new Error(`Error invoking remote method 'desktop': Error: hooks:${code}`);
}
function checkCall(type: string, input: unknown) {
  calls.push({ type, input });
  if (controls.cancelNext === type) {
    controls.cancelNext = '';
    throw new Error('hooks:cancelled');
  }
  checkFailure(type);
}
let scriptScope: HookRuntimeScope;
let scriptArgs: string[];
const scriptView = () => ({ path: 'C:/Isolated Hook paths/check.cjs', interpreter: 'C:/Staged runtime/node.exe',
  sha256: 'ab'.repeat(32), args: scriptArgs });
const bridge: HookRuntimeBridge = {
  async hookRuntimeSettings() { return allSettings(); },
  async hookRuntimePluginSettings(ref) {
    if (ref !== packageRef) throw new Error('hooks:stale');
    const value = allSettings();
    return { ...value, grants: value.grants.filter(row => row.source === 'plugin'),
      resources: value.resources.filter(row => value.projects.some(project => project.ref === row.projectRef && project.trusted)),
      handlers: handlers() };
  },
  async hookRuntimeAuthorize(input) {
    checkCall('authorize', input);
    const scope = handlers().find(row => row.scope.id === input.handlerId && row.revision === input.revision)?.scope;
    if (!scope || input.ref !== packageRef) throw new Error('hooks:stale');
    const row: HookRuntimeGrantView = { key: `${input.projectRef}/${input.handlerId}`, projectRef: input.projectRef,
      name: 'Quality Checks', revision: 'new-grant-uuid', source: 'plugin', scope, protection: input.protection, available: true, bindings: input.bindings };
    grants = [...grants.filter(grant => grant.projectRef !== row.projectRef || grant.scope.id !== scope.id), row];
    return allSettings();
  },
  async hookRuntimeDisable(key, revision) {
    checkCall('disable', { key, revision });
    grants = grants.filter(row => row.key !== key || row.revision !== revision);
    return allSettings();
  },
  async hookLocalChoose(input) {
    calls.push({ type: 'choose', input });
    if (controls.cancelNext === 'choose') { controls.cancelNext = ''; return null; }
    checkFailure('choose');
    scriptScope = input.scope;
    scriptArgs = input.args;
    return { ticket: 'selected-cjs-ticket', scope: scriptScope, script: scriptView() };
  },
  async hookLocalAuthorize(input) {
    checkCall('local', input);
    if (input.ticket !== 'selected-cjs-ticket') throw new Error('hooks:stale');
    grants = [...grants, { key: 'local-check', name: 'check.cjs', revision: 'local-grant-uuid', scope: scriptScope,
      projectRef: input.projectRef, source: 'local', available: true, protection: input.protection, script: scriptView() }];
    return allSettings();
  },
  async hookRuntimeAddResource(input) {
    checkCall('resource', input);
    resources = [...resources, { id: 'new-resource', name: input.name, revision: 'new-resource-uuid', kind: input.kind,
      projectRef: input.projectRef, detail: input.kind === 'http.postProfile' ? input.url : 'C:/Isolated Hook paths/recipe.exe',
      ...(input.kind === 'http.postProfile' && { fields: input.fields }) }];
    return allSettings();
  },
  async hookRuntimeRemoveResource(id, revision) {
    checkCall('remove-resource', { id, revision });
    resources = resources.filter(row => row.id !== id || row.revision !== revision);
    return allSettings();
  },
  async hookRuntimePanel(ref, projectRef) {
    const allowed = ref === packageRef && grants.some(row => row.projectRef === projectRef && row.available && row.scope === automate);
    if (!allowed) throw new Error('hooks:not-authorized');
    return [{ id: `panel-${projectRef}`, handlerId: 'review-edits', actionId: 'publish', at: Date.now(),
      fields: { result: `result-for-${projectRef}`, needs_review: false } }];
  },
};
const workspace: PluginDesktopEntry = {
  id: 'quality-checks',
  plugin: { id: 'quality-checks', name: 'Quality Checks', warnings: [], mcpServers: [], package: {
    ref: packageRef, provenance: 'recorded', documentation: {}, tutorials: [], links: [], warnings: [],
    hooksRuntimeAvailable: true, hooksRuntimePanelAvailable: true,
  } },
  desktop: { title: 'Quality Checks', surface: 'main-view', symbol: 'wrench',
    pages: [{ id: 'start', title: 'Guide', document: 'README.md' }] },
};
const legacyBridge = {
  hookSettings: async () => legacy, hookSaveUser: async () => legacy, hookSetEnabled: async () => legacy,
  hookPreviewProject: async (projectRef: string) => ({ projectRef, revision: 'preview-revision', rules: [] }),
  hookImportProject: async () => legacy,
};
const workspaceBridge = { ...bridge, pluginDocument: async ({ path }: { path: string }) => ({
  path, text: 'Verified quality checks.', images: {}, links: {},
}) };

function Fixture() {
  const [screen, setScreen] = useState<'settings' | 'plugin' | 'workspace'>('settings');
  return <div className="modal-backdrop settings-backdrop">
    <section className="settings-dialog" aria-label={zh ? 'Hooks 设置' : 'Hook settings'}>
      <header><h2>Hooks</h2></header>
      <div className="settings-layout">
        <nav aria-label="Fixture view">
          {(['settings', 'plugin', 'workspace'] as const).map(id => <button key={id} type="button" aria-label={id}
            onClick={() => setScreen(id)} className={screen === id ? 'selected' : undefined}><Zap size={15}/><span>{id}</span></button>)}
        </nav>
        <div className="settings-content" key={screen}>
          {screen === 'settings' && <HooksSettings bridge={{ ...legacyBridge, ...bridge }} language={language}/>}
          {screen === 'plugin' && <PluginRuntimeHooks bridge={bridge} language={language} busy={false} packageRef={packageRef}/>}
          {screen === 'workspace' && <PluginWorkspace entry={workspace} bridge={workspaceBridge} language={language}/>}
        </div>
      </div>
    </section>
    <AppTooltip/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
