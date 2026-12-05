import assert from 'node:assert/strict';
import test from 'node:test';
import { frontendInputShape, placeFrontendWindow } from '../electron/plugin-frontend-geometry';

test('a fixed-size window crosses a shared seam continuously in Electron DIP coordinates', () => {
  const areas = [
    { x: -1600, y: 0, width: 1600, height: 920 },
    { x: 0, y: 0, width: 1280, height: 700 },
  ];
  const size = { width: 240, height: 160 };
  for (const x of [-241, -240, -239, -120, -1, 0, 1]) {
    assert.deepEqual(placeFrontendWindow(areas, size, { x, y: 120.25 }), { x, y: 120, ...size });
  }
  assert.deepEqual(placeFrontendWindow(areas, size, { x: -0.25, y: 120.8 }), { x: 0, y: 121, ...size });
});

test('a physical gap is not a work area and ties do not depend on display enumeration order', () => {
  const left = { x: 0, y: 0, width: 800, height: 600 };
  const right = { x: 880, y: 0, width: 800, height: 600 };
  const size = { width: 160, height: 100 };
  assert.deepEqual(placeFrontendWindow([left, right], size, { x: 700, y: 40 }), { x: 640, y: 40, ...size });
  assert.deepEqual(placeFrontendWindow([left, right], size, { x: 840, y: 40 }), { x: 880, y: 40, ...size });
  assert.deepEqual(placeFrontendWindow([right, left], size, { x: 760, y: 40 }), { x: 640, y: 40, ...size });
  assert.equal(placeFrontendWindow([left, right], { width: 900, height: 100 }, { x: 0, y: 0 }), undefined);
});

test('work-area offsets and interior holes remain excluded even inside the desktop bounding box', () => {
  const offsetAreas = [
    { x: 0, y: 0, width: 800, height: 600 },
    { x: 800, y: 150, width: 800, height: 450 },
  ];
  const size = { width: 160, height: 100 };
  assert.deepEqual(placeFrontendWindow(offsetAreas, size, { x: 740, y: 100 }), { x: 740, y: 150, ...size });

  const ring = [
    { x: 0, y: 0, width: 200, height: 80 },
    { x: 0, y: 120, width: 200, height: 80 },
    { x: 0, y: 80, width: 80, height: 40 },
    { x: 120, y: 80, width: 80, height: 40 },
  ];
  assert.equal(placeFrontendWindow(ring, { width: 200, height: 200 }, { x: 0, y: 0 }), undefined);
});

test('screen removal recovers the nearest available DIP position without resizing', () => {
  const area = { x: 0, y: 32, width: 1600, height: 900 };
  const empty = { x: 1600, y: 0, width: 0, height: 900 };
  const size = { width: 240, height: 160 };
  assert.deepEqual(placeFrontendWindow([area, empty], size, { x: 1700, y: -800 }), { x: 1360, y: 32, ...size });
  assert.equal(placeFrontendWindow([empty], size, { x: 0, y: 0 }), undefined);
  assert.equal(placeFrontendWindow([area], size, { x: Infinity, y: 0 }), undefined);
  assert.equal(placeFrontendWindow([area], size, { x: '32' as unknown as number, y: 0 }), undefined);
  assert.equal(placeFrontendWindow([area], { width: 0, height: 160 }, { x: 0, y: 0 }), undefined);
});

test('shape rectangles use integer window-local coordinates and are clipped at each edge', () => {
  const size = { width: 100, height: 60 };
  const shape = [
    { x: -10, y: -12, width: 35, height: 30 },
    { x: 90, y: 42, width: 25, height: 25 },
  ];
  assert.deepEqual(frontendInputShape(shape, size), [
    { x: 0, y: 0, width: 25, height: 18 },
    { x: 90, y: 42, width: 10, height: 18 },
  ]);
  assert.equal(shape[0].x, -10);
});

test('empty, malformed, and wholly out-of-bounds shapes cannot replace the active region', () => {
  const size = { width: 100, height: 60 };
  const rect = { x: 10, y: 12, width: 35, height: 30 };
  for (const shape of [
    null, rect, [], [null], [rect, { ...rect, x: 100 }], [{ ...rect, y: 1.5 }],
    [{ ...rect, width: NaN }], [{ ...rect, height: 0 }], [{ ...rect, width: Number.MAX_SAFE_INTEGER }],
    Array.from({ length: 13 }, () => rect),
  ]) {
    assert.equal(frontendInputShape(shape, size), undefined);
  }
  assert.equal(frontendInputShape(Array.from({ length: 12 }, () => rect), size)?.length, 12);
});
