import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp } from '../scripts/test-profile.mjs';
import { QuickCommandStore } from '../electron/quick-commands';
import { insertQuickText, localQuickItem, reorderQuickItems, type QuickItem } from '../src/quick-commands';

async function fixture() {
  const path = join(await mkdtemp(join(tmpdir(), 'dfsc-quick-')), 'quick-commands.json');
  return { path, store: new QuickCommandStore(path) };
}
const item: QuickItem = { id: 'test', name: 'Review', icon: 'review', text: '/review', project: true };

test('three localized starters are only seeded before first save; empty and hidden survive restart', async () => {
  const { store, path } = await fixture();
  const list = await store.request();
  assert.deepEqual(list.items.map(i => localQuickItem(i, true).name), ['了解项目', '审查改动', '制定计划']);
  assert.equal(localQuickItem(list.items[1], false).name, 'Review changes');
  await store.request(undefined, { ...list, items: [], hidden: true });
  assert.deepEqual(await new QuickCommandStore(path).request(), { items: [], revision: 1, hidden: true });
});

test('reordering a mixed list preserves other project favorites and rejects stale updates', async () => {
  const { store, path } = await fixture();
  const a = await store.request('a');
  await store.request('a', { ...a, items: [item, ...a.items] });
  const b = await store.request('b');
  assert.deepEqual(b.items, a.items);
  const next = await store.request('b', { ...b, items: [...b.items, { ...item, id: 'other', text: 'private' }] });
  await assert.rejects(store.request('b', b), /changed/);
  await store.request('b', { ...next, items: reorderQuickItems(next.items, 'plan', 0) });
  assert.deepEqual((await new QuickCommandStore(path).request('a')).items.map(i => i.id), ['test', 'plan', 'overview', 'review']);
  assert.deepEqual((await store.request()).items.map(i => i.id), ['plan', 'overview', 'review']);
  const independent = await store.request();
  await assert.rejects(store.request(undefined, { ...independent, items: [item] }));
  await assert.rejects(store.request('a', { ...independent, items: [item, item] }));
  await assert.rejects(store.request('a', { ...independent, items: [{ ...item, text: 'a'.repeat(8193) }] }));
  assert.equal((await store.request('b')).items.at(-1)?.text, 'private');
});

test('insert preserves the draft and keeps slash commands at the start', () => {
  assert.equal(insertQuickText('notes', 'one\ntwo'), 'notes\none\ntwo');
  assert.equal(insertQuickText('notes', '/skill:review'), '/skill:review notes');
  assert.equal(insertQuickText('', '/status'), '/status ');
});
