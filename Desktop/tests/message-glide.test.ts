import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glideFrames, imageGlideFrames, matchesGlide } from '../src/message-glide';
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

test('an image send matches its submitted payload in order, including a send without text', () => {
  const first = { type: 'image', mimeType: 'image/png', data: 'a' };
  const second = { type: 'image', mimeType: 'image/webp', data: 'b' };
  const origin = { session: 'one', text: '', time: 100, images: [first, second] };
  const message: Message = { role: 'user', content: [{ type: 'text', text: ' ' }, first, second] };
  assert.ok(matchesGlide(origin, 'one', message, 200));
  assert.ok(!matchesGlide(origin, 'one', { ...message, content: [second, first] }, 200));
  assert.ok(!matchesGlide(origin, 'one', { ...message, content: [first, { ...second, data: undefined }] }, 200));
  assert.ok(!matchesGlide({ ...origin, images: [] }, 'one', message, 200));
  assert.ok(!matchesGlide(origin, 'one', { ...message, desktopImported: true }, 200));
});

test('image glide starts in the thumbnail bounds and settles without scaling the target', () => {
  const source = { left: 40, top: 200, width: 50, height: 50 };
  const target = { left: 140, top: 100, width: 140, height: 70 };
  const frames = imageGlideFrames(source, target);
  assert.deepEqual(frames[0], {
    transform: 'translate3d(-100px, 100px, 0) translate(-25px,0px) scale(0.7142857142857143)',
    clipPath: 'inset(0px 35px round 8.4px)',
  });
  assert.deepEqual(frames.at(-1), {
    transform: 'translate3d(0px, 0px, 0) translate(0px,0px) scale(1)',
    clipPath: 'inset(0px 0px round 8px)',
  });
});
