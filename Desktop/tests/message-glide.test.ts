import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glideFrames, matchesGlide } from '../src/message-glide';
import type { Message } from '../src/contracts';

test('send glide moves sideways first and both axes settle without overshooting', () => {
  for (const dx of [-640, 0, 40]) {
    const path = glideFrames(dx, 200).map(frame => {
      const parts = String(frame.transform).match(/^translate3d\(([-.\d]+)px, ([-.\d]+)px, 0\)$/);
      assert.ok(parts);
      return [Number(parts[1]), Number(parts[2])];
    });
    assert.deepEqual(path[0], [dx, 200]);
    assert.deepEqual(path.at(-1), [0, 0]);
    const [x, y] = path[(path.length - 1) / 4];
    assert.ok(Math.abs(x) <= Math.abs(dx) * .35 && y > 180);
    for (let i = 1; i < path.length; i++) {
      assert.ok(path[i][0] * dx >= 0 && Math.abs(path[i][0]) <= Math.abs(path[i - 1][0]));
      assert.ok(path[i][1] >= 0 && path[i][1] <= path[i - 1][1]);
    }
  }
});

test('only a fresh matching local message on the originating session can glide', () => {
  const origin = { session: 'one', text: 'hello', time: 100 };
  const message: Message = { role: 'user', content: [{ type: 'text', text: ' hello ' }] };
  assert.ok(matchesGlide(origin, 'one', message, 200));
  assert.ok(!matchesGlide(origin, 'two', message, 200));
  assert.ok(!matchesGlide(origin, undefined, message, 200));
  assert.ok(!matchesGlide(origin, 'one', message, 1100));
  assert.ok(!matchesGlide(origin, 'one', { ...message, content: 'other' }, 200));
  assert.ok(!matchesGlide(origin, 'one', { ...message, role: 'assistant' }, 200));
  assert.ok(!matchesGlide(origin, 'one', { ...message, desktopSteered: true }, 200));
});
