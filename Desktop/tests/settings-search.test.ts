import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSettings, type SettingsCategory } from '../src/settings-search';

const categories: readonly SettingsCategory[] = [
  ['browser', '内置浏览器', 'Built-in browser'],
  ['device-storage', '设备存储', 'Device storage'],
  ['general', '通用', 'General'], ['appearance', '外观', 'Appearance'],
  ['mcp', 'MCP', 'MCP'], ['account', '账户', 'Account'],
  ['hooks', 'Hooks', 'Hooks'],
  ['about', '关于', 'About'],
];

test('worker storage search follows availability and only indexes the ledger label', () => {
  const options = { workerLedger: true };
  assert.deepEqual(searchSettings('设备存储', categories, 'zh').map(hit => hit.category), ['device-storage']);
  assert.deepEqual(searchSettings('派工账本', categories, 'zh'), []);
  assert.deepEqual(searchSettings('派工存储', categories, 'zh', options).map(hit => hit.anchor), ['ledger']);
  assert.equal(searchSettings('dispatch ledger', categories, 'en', options)[0]?.category, 'device-storage');
});

test('remote device aliases only lead to SSH in windows with the SSH bridge', () => {
  const desktop: SettingsCategory[] = [...categories, ['ssh', 'SSH 连接', 'SSH connections']];
  for (const query of ['管理设备', '远端模型服务', 'remote host', 'ssh project']) {
    assert.equal(searchSettings(query, desktop, 'zh')[0]?.category, 'ssh');
    assert.equal(searchSettings(query, categories, 'en').some(result => result.category === 'ssh'), false);
  }
});

test('only v030 surfaces deferred tool search and guard settings', () => {
  for (const [query, anchor] of [['渐进式披露', 'tool-search'], ['repeat guard', 'repeat-guards']]) {
    assert.equal(searchSettings(query, categories, 'zh', { runtimeV030: true })[0]?.anchor, anchor);
    assert.deepEqual(searchSettings(query, categories, 'zh'), []);
  }
});

test('experimental memory search leads to the opt-in switch only where memory is available', () => {
  const desktop: SettingsCategory[] = [...categories, ['memory', '记忆', 'Memory']];
  assert.equal(searchSettings('实验性', desktop, 'zh')[0]?.anchor, 'memory-policy');
  assert.equal(searchSettings('日常约定', desktop, 'zh')[0]?.anchor, 'memory-policy');
  assert.equal(searchSettings('learn from conversation', desktop, 'en')[0]?.anchor, 'memory-policy');
  assert.equal(searchSettings('experimental memory', desktop, 'en')[0]?.anchor, 'memory-policy');
  assert.equal(searchSettings('跨会话记忆', desktop, 'zh')[0]?.label, '跨会话记忆（实验性）');
  assert.deepEqual(searchSettings('experimental', categories, 'en'), []);
});

test('finds settings across languages and ranks exact labels ahead of aliases', () => {
  assert.equal(searchSettings('声音', categories, 'zh')[0]?.anchor, 'completionSound');
  assert.equal(searchSettings('ＧＥＮＥＲＡＬ  SOUND', categories, 'zh')[0]?.label, '完成提示音');
  assert.equal(searchSettings('外观 字号', categories, 'zh')[0]?.anchor, 'typography');
  assert.equal(searchSettings('用量统计', categories, 'zh')[0]?.anchor, 'usage');
  assert.equal(searchSettings('标题', categories, 'zh')[0]?.anchor, 'auto-session-title');
  assert.equal(searchSettings('session title', categories, 'en')[0]?.anchor, 'auto-session-title');
});

test('finds About, update controls and build information in either language', () => {
  assert.equal(searchSettings('About', categories, 'zh')[0]?.category, 'about');
  assert.equal(searchSettings('版本更新', categories, 'en')[0]?.anchor, 'app-updates');
  assert.equal(searchSettings('下载更新', categories, 'zh')[0]?.anchor, 'app-updates');
  assert.equal(searchSettings('Step Code', categories, 'zh').find(result => result.category === 'about')?.anchor, 'build-info');
});

test('only indexes resident runtime when this window has the setting', () => {
  assert.deepEqual(searchSettings('resident runtime', categories, 'en'), []);
  assert.deepEqual(searchSettings('常驻 Runtime', categories, 'zh', { runtimeExecution: false }), []);
  assert.equal(searchSettings('resident runtime', categories, 'zh', { runtimeExecution: true })[0]?.anchor, 'runtime-execution');
  assert.equal(searchSettings('常驻 Runtime', categories, 'en', { runtimeExecution: true })[0]?.label, 'Resident runtime');
  assert.equal(searchSettings('冷切', categories, 'en', { runtimeExecution: true })[0]?.category, 'general');
});

test('locates Hook rules, project import and activity across languages', () => {
  assert.equal(searchSettings('Hooks', categories, 'en')[0]?.category, 'hooks');
  assert.equal(searchSettings('工具进度', categories, 'en')[0]?.anchor, 'hook-rules');
  assert.equal(searchSettings('导入项目 Hooks', categories, 'en')[0]?.anchor, 'hook-import');
  assert.equal(searchSettings('Hook activity', categories, 'zh')[0]?.anchor, 'hook-runs');
});

test('finds the standalone Device storage entry without a duplicate General option', () => {
  for (const query of ['设备存储', '存储', '本机数据', '缓存', '清理', '缓存清理', '清理缓存', 'Device storage', 'storage', 'cache', 'cleanup']) {
    const results = searchSettings(query, categories, 'zh');
    assert.equal(results[0]?.category, 'device-storage', query);
    assert.equal(results[0]?.anchor, '', query);
    assert.equal(results.filter(result => result.label === '设备存储').length, 1, query);
  }
  const englishCategories = categories.map(([id, zh, en]) => [id, en, zh] as const);
  assert.equal(searchSettings('设备存储', englishCategories, 'en')[0]?.label, 'Device storage');
  assert.deepEqual(searchSettings('storage', categories, 'zh').map(({ category, anchor }) => [category, anchor]),
    [['device-storage', ''], ['browser', 'browser-profiles']]);
});

test('matches categories without dumping every setting under that category', () => {
  assert.deepEqual(searchSettings('general', categories, 'zh').map(({ anchor, category }) => [anchor, category]), [['', 'general']]);
  assert.deepEqual(searchSettings('MCP', categories, 'zh').map(({ category }) => category), ['mcp']);
});

test('blank and unknown searches return no results', () => {
  assert.deepEqual(searchSettings('  ', categories, 'zh'), []);
  assert.deepEqual(searchSettings('unmatched-search-term', categories, 'zh'), []);
});
