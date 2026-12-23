import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CapabilityCatalog, PluginPackage } from '../src/capabilities';
import { moveRightRailItem, normalizeRightRailLayout, rightRailBuiltins, rightRailPluginEntries, rightRailPluginKey,
  resetBuiltins, toggleRightRailItem, validateRightRailLayout, visibleRightRailItems, workerRailItem } from '../src/right-rail-preferences';

const first = '12345678-1234-1234-1234-123456789abc';
const replacement = '98765432-1234-1234-1234-123456789abc';
const workbench = rightRailPluginKey(first, 'workbench');

test('resetting takeover tools does not unpin or reorder unrelated plugins', () => {
  const layout = normalizeRightRailLayout({ order: ['file', workbench, 'browser', 'git'], hidden: ['context', 'git'] });
  const reset = resetBuiltins(layout);
  assert.deepEqual(reset.hidden, ['git']);
  assert.deepEqual(reset.order.slice(3, 5), ['git', 'collaboration']);
  assert.equal(reset.order[1], workbench);
  assert.deepEqual(visibleRightRailItems(reset, new Map()).filter(workerRailItem), rightRailBuiltins.filter(workerRailItem));
});

test('right rail keeps existing defaults and never selects discovered plugin entries by default', () => {
  assert.deepEqual(normalizeRightRailLayout(), { order: rightRailBuiltins, hidden: [] });
  assert.deepEqual(normalizeRightRailLayout({ order: ['browser', workbench, 'browser', '/wrong'], hidden: ['summary', 'summary', workbench] }),
    { order: ['browser', workbench, ...rightRailBuiltins.filter(id => id !== 'browser')], hidden: ['summary'] });
  assert.deepEqual(normalizeRightRailLayout({ order: '/wrong', hidden: true }), normalizeRightRailLayout());
});

test('existing layouts gain Git after Changes without overriding a saved Git position or visibility', () => {
  const old = ['browser', 'review', workbench, 'context'];
  const upgraded = normalizeRightRailLayout({ order: old, hidden: ['review'] });
  assert.deepEqual(upgraded.order.slice(0, 6), ['browser', 'review', 'git', 'collaboration', workbench, 'context']);
  const moved = moveRightRailItem(upgraded, 'git', upgraded.order, 'browser', false);
  const hidden = toggleRightRailItem(moved, 'git');
  assert.equal(hidden.order[0], 'git');
  assert.deepEqual(validateRightRailLayout(hidden), hidden);
  assert.ok(!visibleRightRailItems(hidden, new Map()).includes('git'));
});

test('collaboration follows saved Git on upgrade and can then move and hide independently', () => {
  const layout = normalizeRightRailLayout({ order: ['git', workbench, 'review'], hidden: ['git'] });
  assert.deepEqual(layout.order.slice(0, 3), ['git', 'collaboration', workbench]);
  const moved = moveRightRailItem(layout, 'collaboration', layout.order, 'review', true);
  const hidden = toggleRightRailItem(moved, 'collaboration');
  assert.deepEqual(hidden.order.slice(0, 4), ['git', workbench, 'review', 'collaboration']);
  assert.deepEqual(validateRightRailLayout(hidden), hidden);
  assert.ok(!visibleRightRailItems(hidden, new Map()).includes('collaboration'));
});

test('right rail patch rejects invalid ids, non-boolean intent encoded as fields, and oversized arrays', () => {
  for (const value of [null, [], {}, { order: ['browser'], hidden: [], open: true },
    { order: ['127.0.0.1:8000'], hidden: [] }, { order: Array(1), hidden: [] },
    { order: [workbench], hidden: [workbench] }, { order: Array(4097).fill('browser'), hidden: [] }])
    assert.throws(() => validateRightRailLayout(value), /Invalid right rail layout/);
  const valid = { order: [workbench, 'summary'], hidden: ['browser'] };
  assert.deepEqual(validateRightRailLayout(valid), normalizeRightRailLayout(valid));
});

test('hiding, unpinning and resetting retain distinct intent', () => {
  const defaultLayout = normalizeRightRailLayout();
  let layout = toggleRightRailItem(defaultLayout, 'context');
  layout = toggleRightRailItem(layout, workbench);
  assert.ok(layout.order.includes(workbench));
  assert.deepEqual(layout.hidden, ['context']);
  assert.deepEqual(toggleRightRailItem(layout, 'context').hidden, []);
  assert.ok(!toggleRightRailItem(layout, workbench).order.includes(workbench));
  assert.ok(!defaultLayout.order.includes(workbench));
});

test('dropping after or before a distant target moves once and preserves relative order', () => {
  const layout = toggleRightRailItem(normalizeRightRailLayout(), workbench);
  const original = [...layout.order];
  const moved = moveRightRailItem(layout, 'summary', layout.order, 'file', true);
  assert.deepEqual(moved.order, ['context', 'btw', 'review', 'git', 'collaboration', 'terminal', 'browser', 'file', 'summary', 'subagent', 'turns', workbench]);
  assert.deepEqual(moveRightRailItem(moved, 'summary', moved.order, 'context', false), layout);
  assert.deepEqual(layout.order, original);
});

test('moving a pin preserves hidden built-in and unavailable plugin slots', () => {
  const unavailable = rightRailPluginKey(replacement, 'unavailable');
  const layout = normalizeRightRailLayout({
    order: ['summary', 'context', 'btw', unavailable, 'review', workbench, 'terminal', 'browser', 'file', 'subagent', 'turns'],
    hidden: ['context', 'terminal'],
  });
  const visible = ['summary', 'btw', 'review', 'git', 'collaboration', workbench, 'browser', 'file', 'subagent', 'turns'];
  const moved = moveRightRailItem(layout, workbench, visible, 'summary', false);
  assert.deepEqual(moved.order, [workbench, 'context', 'summary', unavailable, 'btw', 'review', 'git', 'collaboration', 'terminal', 'browser', 'file', 'subagent', 'turns']);
  assert.equal(moved.hidden, layout.hidden);
  assert.equal(moveRightRailItem(layout, unavailable, visible, 'summary', false), layout);
  assert.equal(moveRightRailItem(layout, workbench, visible, unavailable, true), layout);
});

test('a cancelled, unchanged, hidden or stale drop leaves the original layout object', () => {
  const layout = toggleRightRailItem(normalizeRightRailLayout(), 'context');
  const stale = [...layout.order, workbench];
  assert.equal(moveRightRailItem(layout, 'summary', stale, 'summary', true), layout);
  assert.equal(moveRightRailItem(layout, 'summary', stale, 'btw', false), layout);
  assert.equal(moveRightRailItem(layout, 'btw', stale, 'summary', true), layout);
  assert.equal(moveRightRailItem(layout, 'context', stale, 'btw', true), layout);
  assert.equal(moveRightRailItem(layout, 'btw', stale, 'context', true), layout);
  assert.equal(moveRightRailItem(layout, workbench, stale, 'btw', true), layout);
  assert.equal(moveRightRailItem(layout, 'btw', stale, workbench, true), layout);
});

test('right rail resolves only recorded sidebar declarations, preserving pins on update but not reinstall', () => {
  const icon = { kind: 'png', dataUrl: 'data:image/png;base64,cGx1Z2lu' } as const;
  const catalog = (patch: Partial<PluginPackage> = {}): CapabilityCatalog => ({
    available: [], marketplaces: [], mcp: [], skills: [], warnings: [],
    plugins: [{ id: 'workbench-plugin', name: 'Text Tools', mcpServers: [], warnings: [], icon, package: {
      ref: 'old-ref', installationId: first, provenance: 'recorded', documentation: {}, tutorials: [], links: [], warnings: [],
      frontends: [{ id: 'workbench', title: 'Text Workbench', entry: 'main.html', surfaces: ['sidebar', 'window'] },
        { id: 'other', title: 'Other', entry: 'other.html', surfaces: ['window'] }],
      ...patch,
    } }],
  });
  assert.deepEqual(rightRailPluginEntries(catalog()), [{
    id: workbench, title: 'Text Workbench', ref: 'old-ref', entry: 'workbench', pluginName: 'Text Tools', icon,
  }]);
  assert.equal(rightRailPluginEntries(catalog({ ref: 'new-ref' }))[0].id, workbench);
  assert.equal(rightRailPluginEntries(catalog({ ref: 'new-ref' }))[0].ref, 'new-ref');
  assert.notEqual(rightRailPluginEntries(catalog({ installationId: replacement }))[0].id, workbench);
  for (const patch of [{ installationId: undefined }, { provenance: 'unknown' }, { provenance: 'conflict' }] as const)
    assert.deepEqual(rightRailPluginEntries(catalog(patch)), []);
  const mixed = catalog({
    webui: { port: 8871, path: '/', guide: 'docs/webui.md', auth: 'local-ticket-v1', managedEntry: 'dist/webui.mjs' },
    frontends: [{ id: 'webui', title: 'Offline help', entry: 'help.html', surfaces: ['sidebar'] }],
  });
  const offline = rightRailPluginKey(first, 'webui'), managed = rightRailPluginKey(first, 'webui', true);
  assert.deepEqual(rightRailPluginEntries(mixed).map(entry => entry.id), [offline]);
  const entries = rightRailPluginEntries(mixed, true);
  assert.deepEqual(entries.map(entry => [entry.id, entry.managed]), [[managed, true], [offline, undefined]]);
  const layout = toggleRightRailItem(normalizeRightRailLayout(), managed);
  assert.deepEqual(validateRightRailLayout(layout), layout);
  assert.deepEqual(visibleRightRailItems(layout, new Map(entries.map(entry => [entry.id, entry]))),
    [...rightRailBuiltins, managed]);
});
