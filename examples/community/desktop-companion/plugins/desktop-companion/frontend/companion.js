import { greeting, label, localize, text } from './copy.js';
import { advancePoint, distance, nearestWorkArea, parkPoint, waypoint } from './motion.js';

const host = window.dfscFrontend;
const pocket = document.querySelector('#pocket');
const rover = document.querySelector('#rover');
const toggle = document.querySelector('#toggle');
const dock = document.querySelector('#dock');
const close = document.querySelector('#close');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const stepMs = 48;
let ready = false;
let paused = false;
let hovered = false;
let focused = false;
let closed = false;
let timer;
let generation = 0;
let parkGeneration = 0;
let target;
let sent;
let previousTime;

localize('companion');
greeting(rover);

function canRoam() {
  return ready && !paused && !reduced.matches && !hovered && !focused && !closed && !document.hidden;
}
function cancelRoam() {
  generation++;
  clearTimeout(timer);
  target = sent = previousTime = undefined;
  delete rover.dataset.walking;
}
function schedule(delay = stepMs) {
  clearTimeout(timer);
  if (!canRoam()) return;
  const expected = generation;
  timer = setTimeout(() => { void roam(expected); }, delay);
}
function controls() {
  toggle.disabled = !ready || reduced.matches;
  const running = ready && !paused && !reduced.matches;
  toggle.dataset.running = String(running);
  label(toggle, running ? 'pauseRoaming' : 'resumeRoaming');
  if (reduced.matches || !ready) toggle.title = text(reduced.matches ? 'reduced' : 'unavailable');
  dock.disabled = !ready;
  close.disabled = typeof host?.close !== 'function';
}
async function geometry() {
  try {
    const frame = await host?.getWindow();
    const area = nearestWorkArea(frame?.bounds, frame?.workAreas);
    if (area) return { bounds: frame.bounds, area };
  } catch { /* Closing or an unsupported surface ends local motion. */ }
}
async function roam(expected) {
  if (expected !== generation || !canRoam()) return;
  const frame = await geometry();
  if (expected !== generation || !canRoam()) return;
  if (!frame) {
    ready = false;
    cancelRoam();
    controls();
    return;
  }
  const { bounds, area } = frame;
  // A host find action or a display change can relocate the real window.
  if (sent && distance(bounds, sent) > 9) {
    cancelRoam();
    schedule(1000);
    return;
  }
  const now = performance.now();
  if (!target) target = waypoint(bounds, area);
  const remaining = distance(bounds, target);
  if (remaining < 3) {
    target = undefined;
    delete rover.dataset.walking;
    schedule(780);
    return;
  }
  const elapsed = Math.min(stepMs * 1.5, Math.max(stepMs, now - (previousTime ?? now)));
  previousTime = now;
  sent = advancePoint(bounds, target, Math.max(35, Math.min(94, remaining * 2)), elapsed);
  if (Math.abs(target.x - bounds.x) > 6) rover.style.setProperty('--direction', target.x < bounds.x ? '-1' : '1');
  rover.dataset.walking = 'true';
  host.moveTo(sent.x, sent.y);
  schedule();
}

function hitShape() {
  if (closed || typeof host?.setInputShape !== 'function') return;
  const rects = [...document.querySelectorAll('[data-hit]')].map(element => {
    const rect = element.getBoundingClientRect();
    const x = Math.max(0, Math.floor(rect.left) - 4);
    const y = Math.max(0, Math.floor(rect.top) - 4);
    return { x, y, width: Math.min(innerWidth, Math.ceil(rect.right) + 4) - x,
      height: Math.min(innerHeight, Math.ceil(rect.bottom) + 4) - y };
  }).filter(rect => rect.width > 0 && rect.height > 0);
  if (rects.length) host.setInputShape(rects);
}
const shapeObserver = new ResizeObserver(hitShape);
shapeObserver.observe(pocket);
window.addEventListener('resize', hitShape);
window.addEventListener('pagehide', () => { closed = true; cancelRoam(); shapeObserver.disconnect(); });

function interacted() {
  cancelRoam();
  schedule(440);
}
function syncFocus() {
  focused = document.hasFocus() && Boolean(pocket.querySelector(':focus-visible'));
  interacted();
}
pocket.addEventListener('pointerenter', () => { hovered = true; interacted(); });
pocket.addEventListener('pointerleave', () => { hovered = false; interacted(); });
pocket.addEventListener('focusin', syncFocus);
pocket.addEventListener('focusout', () => queueMicrotask(syncFocus));
window.addEventListener('focus', syncFocus);
window.addEventListener('blur', syncFocus);
document.addEventListener('visibilitychange', interacted);
reduced.addEventListener('change', () => { controls(); interacted(); });
toggle.addEventListener('click', () => {
  parkGeneration++;
  paused = !paused;
  controls();
  interacted();
});
dock.addEventListener('click', async () => {
  const request = ++parkGeneration;
  paused = true;
  cancelRoam();
  controls();
  // Find briefly holds the window. Confirm parking against real bounds and retry only while paused.
  for (let attempt = 0; attempt < 9; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 400));
    if (closed || request !== parkGeneration) return;
    const frame = await geometry();
    if (!frame || closed || request !== parkGeneration) return;
    const destination = parkPoint(frame.bounds, frame.area);
    if (distance(frame.bounds, destination) < 2) return;
    host.moveTo(destination.x, destination.y);
  }
});
close.addEventListener('click', () => {
  closed = true;
  cancelRoam();
  host.close();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !close.disabled && !event.defaultPrevented && !event.isComposing) close.click();
});
async function start() {
  const frame = await geometry();
  if (closed) return;
  ready = Boolean(frame && typeof host?.moveTo === 'function');
  controls();
  schedule(680);
}
void start();
