import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSettings, type SettingsCategory } from '../src/settings-search';

const categories: readonly SettingsCategory[] = [
  ['general', '通用', 'General'], ['appearance', '外观', 'Appearance'],
  ['mcp', 'MCP', 'MCP'], ['account', '账户', 'Account'],
  ['hooks', 'Hooks', 'Hooks'],
  ['about', '关于', 'About'],
];

test('worker storage search follows availability and only indexes the ledger label', () => {
  const available: SettingsCategory[] = [...categories, ['worker-storage', '派工存储', 'Worker storage']];
  assert.equal(searchSettings('设备存储', categories, 'zh').length, 0);
  assert.equal(searchSettings('设备存储', available, 'zh')[0]?.anchor, 'ledger');
  assert.equal(searchSettings('dispatch ledger', available, 'en')[0]?.category, 'worker-storage');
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
  assert.deepEqual(searchSettings('常驻 Runtime（Beta）', categories, 'zh', { runtimeExecution: false }), []);
  assert.equal(searchSettings('resident runtime', categories, 'zh', { runtimeExecution: true })[0]?.anchor, 'runtime-execution');
  assert.equal(searchSettings('常驻 Runtime（Beta）', categories, 'en', { runtimeExecution: true })[0]?.label, 'Resident runtime (Beta)');
  assert.equal(searchSettings('冷切', categories, 'en', { runtimeExecution: true })[0]?.category, 'general');
});

test('locates Hook rules, project import and activity across languages', () => {
  assert.equal(searchSettings('Hooks', categories, 'en')[0]?.category, 'hooks');
  assert.equal(searchSettings('工具进度', categories, 'en')[0]?.anchor, 'hook-rules');
  assert.equal(searchSettings('导入项目 Hooks', categories, 'en')[0]?.anchor, 'hook-import');
  assert.equal(searchSettings('Hook activity', categories, 'zh')[0]?.anchor, 'hook-runs');
});

test('matches categories without dumping every setting under that category', () => {
  assert.deepEqual(searchSettings('general', categories, 'zh').map(({ anchor, category }) => [anchor, category]), [['', 'general']]);
  assert.deepEqual(searchSettings('MCP', categories, 'zh').map(({ category }) => category), ['mcp']);
});

test('blank and unknown searches return no results', () => {
  assert.deepEqual(searchSettings('  ', categories, 'zh'), []);
  assert.deepEqual(searchSettings('unmatched-search-term', categories, 'zh'), []);
});
