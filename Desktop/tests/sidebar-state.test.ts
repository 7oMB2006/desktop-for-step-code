import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';
import { SidebarTree, type SidebarPreferences } from '../src/SidebarTree';
import { sessionAge } from '../src/AppTooltip';
import { createActivityHintsReader, createSidebarActivityReader, updateSidebarSessionNames } from '../src/sidebar-state';
import type { RuntimeSummary, Session } from '../src/contracts';

const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id, cwd: 'D:\\Project', path: `${id}.jsonl`, firstMessage: `First ${id}`, name: id,
  modified: '2026-11-08T00:00:00.000Z', messageCount: 2, ...patch,
});
const runtime = (id: string, status: RuntimeSummary['status'], patch: Partial<RuntimeSummary> = {}): RuntimeSummary => ({
  sessionId: id, runtimeId: `runtime-${id}`, cwd: 'D:\\Project', status, ...patch,
});

test('runtime metrics and unchanged names retain the original session array and objects', () => {
  const sessions = [session('a'), session('b')];
  const next = updateSidebarSessionNames(sessions, [runtime('a', 'running', { name: 'a', backgroundCount: 2 })]);
  assert.equal(next, sessions);
  assert.equal(next[0], sessions[0]);
});
test('runtime names update only their row and preserve first-match and empty-value semantics', () => {
  const sessions = [session('a'), session('b')];
  const next = updateSidebarSessionNames(sessions, [runtime('a', 'running', { name: '', firstMessage: '' }),
    runtime('a', 'idle', { name: 'Must not win' })]);
  assert.notEqual(next, sessions);
  assert.notEqual(next[0], sessions[0]);
  assert.equal(next[0].name, '');
  assert.equal(next[0].firstMessage, sessions[0].firstMessage);
  assert.equal(next[1], sessions[1]);
  assert.equal(sessions[0].name, 'a');
});
test('only a live automatic title carries its animation source', () => {
  const automatic = runtime('a', 'idle', { name: 'Generated', automaticTitle: 'Generated' });
  const titled = updateSidebarSessionNames([session('a', { name: undefined })], [automatic]);
  assert.equal(titled[0].automaticTitle, 'Generated');
  assert.equal(updateSidebarSessionNames(titled, [automatic]), titled);
  assert.equal(updateSidebarSessionNames(titled, [runtime('a', 'idle', { name: 'Manual' })])[0].automaticTitle, undefined);
});
test('activity projections retain identity across irrelevant runtime metadata', () => {
  const read = createSidebarActivityReader();
  const saved = new Map([['a', 'running' as const]]);
  const before = read([runtime('a', 'running')], saved, []);
  assert.equal(read([runtime('a', 'running', { backgroundCount: 8, name: 'Changed' })], saved, []), before);
  assert.equal(before.get('a'), 'running');
});
test('unread completion clears independently and never masks waiting or failures', () => {
  const read = createSidebarActivityReader();
  const saved = new Map<string, RuntimeSummary['status']>();
  const runtimes = [runtime('a', 'completed'), runtime('b', 'waiting'), runtime('c', 'failed')];
  assert.deepEqual([...read(runtimes, saved, ['a', 'b', 'c', 'd'])],
    [['a', 'completed'], ['b', 'waiting'], ['c', 'failed'], ['d', 'completed']]);
  const cleared = read(runtimes, saved, []);
  assert.equal(cleared.has('a'), false);
  assert.equal(cleared.get('b'), 'waiting');
  assert.equal(cleared.get('c'), 'failed');
});
test('current runtime status wins over saved status and the first duplicate wins', () => {
  const read = createSidebarActivityReader();
  const saved = new Map<string, RuntimeSummary['status']>([['a', 'running'], ['b', 'interrupted']]);
  assert.deepEqual([...read([runtime('a', 'waiting'), runtime('a', 'idle')], saved, [])],
    [['a', 'waiting'], ['b', 'interrupted']]);
  assert.equal(read([], saved, []).get('a'), 'running');
});

const actions = { navigate() {}, context() {}, toggle() {}, moveSession() {}, moveWorkspace() {}, create() {}, createIndependent() {}, openProject() {} };
const preferences: SidebarPreferences = { language: 'en', workspace: 'D:\\Project', workspaces: ['D:\\Project', 'D:\\Other'] };
function render(sessions: Session[], patch: Partial<Parameters<typeof SidebarTree>[0]> = {}) {
  const markup = renderToStaticMarkup(createElement(SidebarTree, {
    sessions, preferences, platform: 'win32', activities: new Map(), disclosure: new Map(), query: '', highlightQuery: '',
    available: true, loading: false, navigating: false, drag: null, actions, ...patch,
  }));
  return parseHTML(`<html><body>${markup}</body></html>`).document;
}
test('the session tooltip explains guard stops, background delivery and approval without adding a dot tooltip', () => {
  const hints = createActivityHintsReader();
  const guardStop = { id: 's', reason: 'repeated_tool_calls' as const };
  const live = runtime('a', 'running', { guardStop, backgroundCount: 1,
    background: { status: 'known', lanes: [{ id: 'lane_12345678', status: 'settling' }] } });
  const detail = hints([live], true);
  assert.equal(hints([{ ...live, name: 'renamed' }], true), detail);
  assert.match(detail.get('a')!, /反复调用工具.*1 个后台任务正在收尾/);
  const row = render([session('a')], { activities: new Map([['a', 'running']]), activityHints: detail,
    preferences: { ...preferences, language: 'zh' } }).querySelector('.session-row > button')!;
  assert.equal(row.getAttribute('data-session-activity'), detail.get('a'));
  assert.equal(row.querySelector('.session-activity')?.getAttribute('aria-label'), detail.get('a'));
  assert.equal(row.querySelector('.session-activity[data-tooltip]'), null);
  assert.equal(hints([runtime('a', 'waiting', { guardStop }), live], true).size, 0);
  assert.match(hints([runtime('a', 'interrupted', { guardStop })], false).get('a')!, /repeated tool calls/);
  assert.equal(hints([], true).size, 0);
  const labels = (['waiting', 'interrupted', 'failed', 'idle'] as const).map(status =>
    render([session('a')], { activities: new Map([['a', status]]) }).querySelector('.session-row > button')?.getAttribute('data-session-activity'));
  assert.equal(new Set(labels).size, 4);
  assert.equal(labels[3], null);
});
test('session age uses completed units and never shows an invalid or negative duration', () => {
  const now = Date.parse('2026-12-20T01:00:00Z');
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();
  assert.equal(sessionAge('invalid', true, now), '');
  assert.equal(sessionAge(ago(-2), false, now), 'Just now');
  assert.equal(sessionAge(ago(59), true, now), '刚刚');
  assert.equal(sessionAge(ago(60), false, now), '1 minute ago');
  assert.equal(sessionAge(ago(3599), true, now), '59 分钟前');
  assert.equal(sessionAge(ago(3600 * 18), true, now), '18 小时前');
  assert.equal(sessionAge(ago(86400 * 2), false, now), '2 days ago');
});
test('session metadata stays off the visible row, including search and independent results', () => {
  const a = session('a');
  const row = render([a]).querySelector('.session-row > button')!;
  assert.equal(row.textContent, 'a');
  assert.equal(row.getAttribute('data-session-modified'), a.modified);
  assert.equal(row.getAttribute('data-session-project'), 'Project');
  assert.equal(row.getAttribute('data-session-count'), '2');
  const search = render([a], { query: 'First' }).querySelector('.session-row > button')!;
  assert.equal(search.getAttribute('data-session-preview'), a.firstMessage);
  assert.equal(search.getAttribute('data-session-project'), a.cwd);
  assert.equal(search.querySelector('[title]'), null);
  assert.equal(render([session('b', { independent: true })]).querySelector('.session-row > button')
    ?.getAttribute('data-session-project'), 'Independent session');
});
test('tree retains ordered, independent, archived and explicitly hidden session boundaries', () => {
  const sessions = [session('a'), session('b', { independent: true }), session('c', { cwd: 'D:\\Missing' }),
    session('hidden', { cwd: 'D:\\Missing', independent: false }), session('archived')];
  const document = render(sessions, { preferences: { ...preferences, archivedSessionIds: ['archived'], sessionOrder: ['c', 'b', 'a'] } });
  assert.deepEqual([...document.querySelectorAll('.session-row')].map(row => row.getAttribute('data-reorder-id')), ['c', 'b', 'a']);
  assert.equal(document.querySelectorAll('[data-reorder-kind="workspace"]').length, 2);
  assert.equal(document.querySelector('.workspace-heading.current .workspace-toggle')?.getAttribute('aria-label'), 'Project');
});
test('sidebar limits each group separately and keeps active exceptions in order outside filters', () => {
  const sessions = Array.from({ length: 12 }, (_, i) => session(String(i)));
  const independent = sessions.map(item => session(`ind-${item.id}`, { independent: true }));
  const prefs = { ...preferences, sessionOrder: sessions.map(item => item.id), pinnedWorkspaces: ['d:/project'] };
  const document = render([...sessions, ...independent], { preferences: prefs, selected: '10',
    activities: new Map([['7', 'waiting'], ['8', 'running']]) });
  assert.deepEqual([...document.querySelectorAll('.pinned-projects .session-row')].map(row => row.getAttribute('data-reorder-id')),
    ['0', '1', '2', '3', '4', '7', '8', '10']);
  assert.equal(document.querySelectorAll('.independent-group .session-row').length, 5);
  assert.equal(document.querySelectorAll('.session-page').length, 2);
  assert.equal(render(sessions.slice(0, 5)).querySelector('.session-page'), null);
  const search = render(sessions, { query: 'First' });
  assert.equal(search.querySelectorAll('.session-row').length, 12);
  assert.equal(search.querySelector('.session-page'), null);
  const filtered = render(sessions, { labelFilter: 'resume', preferences: { ...prefs, sessionLabels: {
    bySession: Object.fromEntries(sessions.map(item => [item.id, ['resume']])), custom: [], recent: [],
  } } });
  assert.equal(filtered.querySelectorAll('.session-row').length, 12);
  assert.equal(filtered.querySelector('.session-page'), null);
});
test('only an unfiltered empty independent group offers to open a draft', () => {
  const project = session('a');
  const independent = session('b', { independent: true });
  const heading = '.independent-group .workspace-toggle';
  const empty = render([project]).querySelector(heading)!;
  assert.equal(empty.querySelector('small')?.textContent, '0');
  assert.equal(empty.getAttribute('aria-description'), 'New independent session');
  assert.equal(empty.hasAttribute('aria-expanded'), false);
  assert.equal(empty.hasAttribute('disabled'), false);
  assert.equal(render([project], { loading: true }).querySelector(heading)?.hasAttribute('disabled'), true);
  assert.equal(render([project], { available: false }).querySelector(heading)?.hasAttribute('disabled'), true);

  const populated = render([project, independent]).querySelector(heading)!;
  assert.equal(populated.getAttribute('aria-expanded'), 'true');
  assert.equal(populated.hasAttribute('aria-description'), false);
  assert.equal(render([project, independent], { query: 'First a' }).querySelector(heading), null);
  assert.equal(render([project, independent], { labelFilter: 'resume', preferences: {
    ...preferences, sessionLabels: { bySession: { a: ['resume'] }, custom: [], recent: [] },
  } }).querySelector(heading), null);
});
test('search keeps source previews, optional highlighting and forced-open groups', () => {
  const document = render([session('a'), session('b', { name: 'Other' })], {
    preferences: { ...preferences, collapsedWorkspaces: ['d:/project'] }, query: 'First a', highlightQuery: 'First a',
  });
  assert.equal(document.querySelectorAll('.session-row').length, 1);
  assert.ok(document.querySelector('.session-search-match'));
  assert.equal(document.querySelector('[data-reorder-id="d:/project"] .workspace-toggle')?.getAttribute('aria-expanded'), 'true');
  assert.equal(document.querySelector('.session-row button')?.hasAttribute('aria-keyshortcuts'), false);
  assert.equal(document.querySelector('.session-search-preview')?.textContent, 'First a');
});
test('optimistic disclosure overrides saved state without deleting mounted session rows', () => {
  const document = render([session('a')], {
    preferences: { ...preferences, collapsedWorkspaces: ['d:/project'] }, disclosure: new Map([['d:/project', { open: true }]]),
  });
  const group = document.querySelector('[data-reorder-id="d:/project"]')!;
  assert.equal(group.querySelector('.workspace-toggle')?.getAttribute('aria-expanded'), 'true');
  assert.equal(group.querySelector('.workspace-disclosure')?.hasAttribute('inert'), false);
  assert.equal(group.querySelectorAll('.session-row').length, 1);
});
test('loading navigation keeps selectable rows but disables their mutation menus', () => {
  const document = render([session('a')], { loading: true, navigating: true, selected: 'a', slow: 'a',
    activities: new Map([['a', 'waiting']]) });
  const row = document.querySelector('.session-row')!;
  assert.equal(row.querySelector('button')?.hasAttribute('disabled'), false);
  assert.equal(row.querySelector('button')?.getAttribute('aria-current'), 'page');
  assert.equal(row.querySelector('.icon-button')?.hasAttribute('disabled'), true);
  assert.equal(row.getAttribute('data-reorder-locked'), 'true');
  assert.ok(row.querySelector('.session-navigation-spinner'));
});
test('pinned groups, drop markers and language changes retain the original DOM vocabulary', () => {
  const document = render([session('a')], { preferences: { ...preferences, language: 'zh', pinnedWorkspaces: ['d:/project'] },
    drag: { id: 'a', target: 'd:/project', after: true, workspaceTarget: 'D:\\Other' } });
  assert.ok(document.querySelector('.pinned-projects [data-reorder-id="d:/project"].drop-after'));
  assert.ok(document.querySelector('[data-reorder-id="a"].session-dragging'));
  assert.ok(document.querySelector('[data-reorder-id="d:/other"].session-drop-target'));
  assert.equal(document.querySelector('nav')?.getAttribute('aria-label'), '工作区与会话');
});
