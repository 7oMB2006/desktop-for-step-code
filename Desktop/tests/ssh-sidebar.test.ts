import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectLayout, readProjects, reconcileProjects, sshProjectKey } from '../src/ssh-sidebar';

const hosts = [{ id: 'mac' }, { id: 'linux' }];
const project = { id: 'same', name: 'Tools', cwd: '/home/dev/Tools' };
const catalog = [{ ...project, sessions: [{ id: 'private', projectId: 'same', name: 'private title' }] }];
const devices = new Map(hosts.map(({ id }) => [id, { catalog }]));
const [mac, linux] = reconcileProjects([], hosts, devices);

test('identical project IDs stay distinct across hosts; only descriptors are persisted', () => {
  assert.notEqual(mac.key, linux.key);
  assert.deepEqual(mac, { ...project, hostId: 'mac', key: sshProjectKey('mac', 'same') });
  const previous = [{ ...mac, alias: 'Build', collapsed: true, hidden: true, pin: 0 }, linux];
  assert.equal(reconcileProjects(previous, hosts, new Map()), previous);
  assert.equal(reconcileProjects(previous, hosts, devices), previous);
  assert.equal(reconcileProjects(previous, [...hosts].reverse(), devices), previous);
  assert.deepEqual(reconcileProjects([linux], hosts, devices), [linux, mac]);
  const changed = reconcileProjects(previous, hosts, new Map([['mac', { catalog: [{ ...catalog[0], name: 'New' }] }]]));
  assert.deepEqual(changed[0], { ...previous[0], name: 'New' });
  assert.equal(changed[1], linux);
  assert.deepEqual(reconcileProjects(previous, hosts, new Map([['mac', { catalog: [] }]])), [linux]);
  assert.deepEqual(reconcileProjects(previous, [hosts[0]], devices), [previous[0]]);
});

test('invalid or duplicate cached rows cannot overwrite keys, import sessions or set invalid slots', () => {
  assert.deepEqual(readProjects('{'), []);
  assert.deepEqual(readProjects('{}'), []);
  const rows = readProjects(JSON.stringify([null, {}, { ...mac, key: linux.key, pin: -1, position: 1.5,
    alias: '  Build  ', hidden: 'true', sessions: catalog[0].sessions, password: 'unused' }, mac]));
  assert.deepEqual(rows, [{ ...mac, pin: undefined, position: undefined, hidden: false, collapsed: false, alias: 'Build' }]);
});

test('mixed reorder reserves hidden and pinned slots and never sends SSH keys to local preferences', () => {
  const local = ['a', 'b', 'c'];
  const layout = projectLayout(local, ['c'], [{ ...mac, position: 1 }, { ...linux, hidden: true, position: 2 }]);
  assert.deepEqual(layout.normal, ['a', mac.key, 'b']);
  assert.equal(layout.move(mac.key, 'c', false), undefined);
  assert.equal(layout.move(linux.key, 'b', true), undefined);
  const moved = layout.move('b', 'a', false)!;
  assert.deepEqual(moved.local, ['b', 'a', 'c']);
  assert.deepEqual(moved.order, ['b', 'a', linux.key, mac.key, 'c']);
  const restored = [mac, linux].map(row => ({ ...row, position: moved.order.indexOf(row.key) }));
  assert.deepEqual(projectLayout(moved.local, ['c'], restored).normal, ['b', 'a', linux.key, mac.key]);
});

test('pins are ordered independently and unpinning compacts the slots before appending another pin', () => {
  const layout = projectLayout(['a', 'b'], ['a'], [{ ...mac, pin: 0 }, { ...linux, pin: 2 }]);
  assert.deepEqual(layout.top, [mac.key, 'a', linux.key]);
  assert.deepEqual(layout.move(linux.key, mac.key, false), { order: [linux.key, mac.key, 'a'], local: ['a'], pinned: true });
  assert.deepEqual(layout.togglePin(mac.key).order, ['a', linux.key]);
  assert.deepEqual(layout.togglePin('a').order, [mac.key, linux.key]);
  assert.deepEqual(layout.togglePin('b').order, [mac.key, 'a', linux.key, 'b']);
});
