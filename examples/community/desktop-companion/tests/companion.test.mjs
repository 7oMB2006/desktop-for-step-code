import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { advancePoint, distance, nearestWorkArea, parkPoint, waypoint } from '../plugins/desktop-companion/frontend/motion.js';

const left = { x: -1280, y: -120, width: 1280, height: 960 };
const right = { x: 0, y: 0, width: 1920, height: 1040 };
const initial = { x: -950, y: 800, width: 180, height: 128 };

test('routes and recovery select the nearest real display work area', () => {
  assert.equal(nearestWorkArea(initial, [right, left]), left);
  assert.equal(nearestWorkArea({ ...initial, x: 120, y: 780 }, [right, left]), right);
  assert.equal(nearestWorkArea(initial, [{ ...right, width: 120 }]), undefined);
  assert.equal(nearestWorkArea(initial, null), undefined);
  assert.deepEqual(parkPoint(initial, left), { x: -190, y: 702 });
});

test('desktop movement selects a bounded target, steps gradually and arrives', () => {
  let seed = 11;
  const random = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  for (const area of [left, right]) {
    const start = { ...initial, x: area.x + 200, y: area.y + 300 };
    for (let i = 0; i < 20; i++) {
      const target = waypoint(start, area, random);
      assert.ok(target.x >= area.x + 10 && target.x + start.width <= area.x + area.width - 10);
      assert.ok(target.y >= area.y + 10 && target.y + start.height <= area.y + area.height - 10);
      assert.ok(distance(start, target) >= 16);
      let current = start;
      for (let steps = 0; distance(current, target) >= 3; steps++) {
        assert.ok(steps < 200);
        const next = advancePoint(current, target, 75, 48);
        assert.ok(distance(current, next) <= 4.4);
        assert.ok(distance(next, target) < distance(current, target));
        current = next;
      }
    }
  }
});

test('the local market installs two statically shipped surfaces and no services', async () => {
  const market = new URL('../.step-plugin/marketplace.json', import.meta.url);
  const { plugins } = JSON.parse(await readFile(market, 'utf8'));
  assert.equal(plugins.length, 1);
  const root = new URL(`../${plugins[0].source}/`, import.meta.url);
  const native = JSON.parse(await readFile(new URL('step.plugin.json', root), 'utf8'));
  const manifest = JSON.parse(await readFile(new URL('dfsc.plugin.json', root), 'utf8'));
  assert.equal(native.id, plugins[0].name);
  assert.equal(native.icon, 'assets/icon.png');
  const icon = await readFile(new URL(native.icon, root));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20)], [96, 96]);
  assert.ok(icon.length < 128 * 1024);
  assert.equal(native.mcpServers, undefined);
  assert.equal(manifest.webui, undefined);
  assert.deepEqual(manifest.frontends.map(({ id, surfaces }) => ({ id, surfaces })), [
    { id: 'workbench', surfaces: ['sidebar', 'window'] },
    { id: 'companion', surfaces: ['floating'] },
  ]);
  const frontend = new URL('frontend/', root);
  for (const file of await readdir(frontend)) {
    const content = await readFile(new URL(file, frontend), 'utf8');
    assert.doesNotMatch(content, /(?:https?:\/\/(?!www\.w3\.org\/2000\/svg)|\bfetch\(|\bWebSocket\b|<style\b|\sstyle=)/i);
  }
  for (const { entry } of manifest.frontends) {
    const url = new URL(entry, root);
    const html = await readFile(url, 'utf8');
    assert.match(html, /<script type="module" src="\.\/[\w-]+\.js"><\/script>/);
    for (const [, relative] of html.matchAll(/(?:src|href)="(\.\/[^"]+)"/g)) {
      assert.ok((await readFile(new URL(relative, url))).length);
    }
  }
});
