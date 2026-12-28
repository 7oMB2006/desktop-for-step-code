import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Preferences, Session } from '../src/contracts';
import { filterSessions, sessionMatcher, sessionSearchParts } from '../src/session-search';
import { initialRows, pageSize, sessionPage } from '../src/session-page';
import { normalizeSessionLabels } from '../src/session-labels';

const preferences: Preferences = {
  theme: 'light', language: 'zh', workspaces: ['D:\\Projects\\App', 'D:\\Projects\\Other'],
  workspaceNames: { 'd:/projects/app': '阶跃应用' }, archivedSessionIds: ['archived'],
};
const sessions: Session[] = [
  { id: 'named', name: '修复登录', firstMessage: 'Investigate TOKEN refresh', cwd: 'D:\\Projects\\App', path: 'a', modified: '', messageCount: 2 },
  { id: 'untitled', firstMessage: '修复搜索功能', cwd: 'D:\\Projects\\Other', path: 'b', modified: '', messageCount: 1 },
  { id: 'independent', name: 'ＡＰＩ notes', firstMessage: '独立研究', cwd: 'D:\\Projects\\App', independent: true, path: 'c', modified: '', messageCount: 1 },
  { id: 'archived', name: '修复登录', firstMessage: 'TOKEN', cwd: 'D:\\Projects\\App', path: 'd', modified: '', messageCount: 1 },
];
const ids = (query: string) => filterSessions(sessions, preferences, query).map(session => session.id);

test('remote project search matches normalized terms across host, directory and session', () => {
  const matches = sessionMatcher('ＭＡＣ 项目\\src 登录');
  assert.ok(matches(['mac-mini', '/home/项目/src', '检查登录']));
  assert.ok(!matches(['mac-mini', '/home/项目/src', '检查状态']));
});

test('local and SSH pagination skip already visible exceptions when revealing ten more rows', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: `${i}` }));
  const pinned = ({ id }: { id: string }) => ['5', '10', '17'].includes(id);
  const first = sessionPage(rows, initialRows, false, pinned);
  assert.equal(first.firstHidden, '6');
  assert.equal(first.items.length, initialRows + 3);
  const next = sessionPage(rows, first.nextLimit, false, pinned);
  assert.equal(next.items.length, first.items.length + pageSize);
  assert.equal(next.canCollapse, true);
  assert.deepEqual(sessionPage(rows, initialRows, true, pinned).items, rows);
});

test('empty and whitespace queries retain catalog order but exclude archived sessions', () => {
  assert.deepEqual(ids(''), ['named', 'untitled', 'independent']);
  assert.deepEqual(ids(' \n　'), ids(''));
  assert.deepEqual(preferences.archivedSessionIds, ['archived']);
});
test('label filters intersect keyword search and never show archived sessions', () => {
  const prefs = { ...preferences, sessionLabels: normalizeSessionLabels({
    bySession: { named: ['resume', 'status-red'], independent: ['resume'], archived: ['resume', 'status-red'] },
  }) };
  const matching = (query: string, label: string) => filterSessions(sessions, prefs, query, 'win32', label).map(session => session.id);
  assert.deepEqual(matching('', 'resume'), ['named', 'independent']);
  assert.deepEqual(matching('token', 'status-red'), ['named']);
  assert.deepEqual(matching('API', 'status-red'), []);
  assert.deepEqual(matching('', ''), ids(''));
});
test('matches titles, first prompts and renamed project labels without case sensitivity', () => {
  assert.deepEqual(ids('登录'), ['named']);
  assert.deepEqual(ids('token'), ['named']);
  assert.deepEqual(ids('搜索'), ['untitled']);
  assert.deepEqual(ids('阶跃应用'), ['named']);
  assert.deepEqual(ids('独立会话'), ['independent']);
});
test('empty conversations match their displayed fallback title in either language', () => {
  const empty = { ...sessions[0], name: '', firstMessage: '' };
  assert.equal(filterSessions([empty], preferences, '新会话').length, 1);
  assert.equal(filterSessions([empty], { ...preferences, language: 'en' }, 'new session').length, 1);
  assert.equal(filterSessions([empty], preferences, 'TOKEN').length, 0);
});
test('multiple words can match separate fields and never use regex semantics', () => {
  assert.deepEqual(ids('  TOKEN   阶跃 '), ['named']);
  assert.deepEqual(ids('token missing'), []);
  assert.deepEqual(ids('.*'), []);
  assert.deepEqual(ids('['), []);
});
test('normalizes Windows slash styles and compatibility characters', () => {
  assert.deepEqual(ids('d:/projects/other'), ['untitled']);
  assert.deepEqual(ids('D:\\PROJECTS\\OTHER'), ['untitled']);
  assert.deepEqual(ids('API'), ['independent']);
});
test('workspace redirects and actual working directories are both searchable', () => {
  const redirected = { ...sessions[0], cwd: 'D:\\Old', workspacePath: 'D:\\Projects\\Other' };
  assert.equal(filterSessions([redirected], preferences, 'other').length, 1);
  assert.equal(filterSessions([redirected], preferences, 'D:/old').length, 1);
});
test('macOS project identity stays case sensitive and orphaned sessions remain searchable', () => {
  const prefs = { ...preferences, workspaces: ['/Work/App'], workspaceNames: { '/Work/App': 'Mac project' } };
  assert.equal(filterSessions([{ ...sessions[0], cwd: '/Work/App' }], prefs, 'Mac project', 'darwin').length, 1);
  assert.equal(filterSessions([{ ...sessions[0], cwd: '/work/app' }], prefs, '独立会话', 'darwin').length, 1);
});
test('large catalogs preserve object identity, order and source data', () => {
  const many = Array.from({ length: 10000 }, (_, index) => ({
    ...sessions[0], id: `session-${index}`, name: `Conversation ${index}`, firstMessage: `prompt-${index}`,
  }));
  const results = filterSessions(many, preferences, 'prompt-9999');
  assert.equal(results.length, 1);
  assert.equal(results[0], many[9999]);
  assert.equal(many.length, 10000);
  assert.equal(many[0].name, 'Conversation 0');
});

test('search highlights preserve text and merge overlapping literal matches', () => {
  assert.deepEqual(sessionSearchParts('banana', 'ana'), [
    { text: 'b', match: false }, { text: 'anana', match: true },
  ]);
  assert.deepEqual(sessionSearchParts('a.*b', '.*'), [
    { text: 'a', match: false }, { text: '.*', match: true }, { text: 'b', match: false },
  ]);
  assert.deepEqual(sessionSearchParts('unchanged', '  '), [{ text: 'unchanged', match: false }]);
});

test('highlight normalization matches full-width letters, Windows paths and case', () => {
  const text = 'ＡＰＩ D:\\Projects\\Stellar';
  const parts = sessionSearchParts(text, 'api d:/projects');
  assert.equal(parts.map(part => part.text).join(''), text);
  assert.deepEqual(parts.filter(part => part.match).map(part => part.text), ['ＡＰＩ', 'D:\\Projects']);
});

test('normalization expansions and combining characters never split original graphemes', () => {
  for (const [text, query, expected] of [
    ['xﬃy', 'fi', 'ﬃ'], ['cafe\u0301', 'É', 'e\u0301'],
    ['İstanbul', 'i', 'İ'], ['ΟΣ', 'ς', 'Σ'], ['x👩‍💻y', '💻', '👩‍💻'],
  ]) {
    const parts = sessionSearchParts(text, query);
    assert.equal(parts.map(part => part.text).join(''), text);
    assert.equal(parts.filter(part => part.match).map(part => part.text).join(''), expected);
  }
});

test('queries matched in another field leave the displayed text unmarked', () => {
  assert.deepEqual(sessionSearchParts('修复登录', 'Projects'), [{ text: '修复登录', match: false }]);
});
