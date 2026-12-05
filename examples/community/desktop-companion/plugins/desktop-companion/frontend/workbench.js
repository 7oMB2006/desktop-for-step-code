import { greeting, label, localize, text } from './copy.js';

const rover = document.querySelector('#rover');
const track = document.querySelector('#track');
const status = document.querySelector('#preview-status');
const toggle = document.querySelector('#toggle');
const pace = document.querySelector('#pace');
const paceName = document.querySelector('#pace-name');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const paceNames = ['slow', 'standard', 'fast'];
const periods = [7500, 4900, 3250];
let paused = false;
let engaged = false;
let phase = 0;
let prev = null;
let frame;

localize('workbench');
greeting(rover);

function draw() {
  const travel = Math.max(0, (track.clientWidth - rover.offsetWidth) / 2 - 12);
  rover.style.setProperty('--position', `${Math.sin(phase) * travel}px`);
  rover.style.setProperty('--direction', Math.cos(phase) < 0 ? '-1' : '1');
}

function animate(now) {
  if (prev !== null) phase += Math.min(now - prev, 64) / periods[Number(pace.value)] * 2 * Math.PI;
  prev = now;
  draw();
  frame = requestAnimationFrame(animate);
}

function sync() {
  const running = !paused && !reduced.matches;
  document.body.dataset.moving = String(running);
  status.textContent = text(reduced.matches ? 'reduced' : running ? 'roaming' : 'paused');
  label(toggle, running ? 'pausePreview' : 'resumePreview');
  if (reduced.matches) toggle.title = text('reduced');
  toggle.dataset.running = String(running);
  toggle.disabled = reduced.matches;
  pace.disabled = reduced.matches;
  const moving = running && !engaged && !document.hidden;
  rover.dataset.walking = String(moving);
  if (moving && frame === undefined) frame = requestAnimationFrame(animate);
  if (!moving && frame !== undefined) {
    cancelAnimationFrame(frame);
    frame = undefined;
    prev = null;
  }
}
function syncPace() {
  const value = text(paceNames[Number(pace.value)]);
  paceName.value = value;
  pace.setAttribute('aria-valuetext', value);
}
toggle.addEventListener('click', () => { paused = !paused; sync(); });
pace.addEventListener('input', syncPace);
function syncEngagement() {
  engaged = rover.matches(':hover, :focus-visible');
  sync();
}
rover.addEventListener('pointerenter', syncEngagement);
rover.addEventListener('pointerleave', syncEngagement);
rover.addEventListener('focus', syncEngagement);
rover.addEventListener('blur', () => queueMicrotask(syncEngagement));
reduced.addEventListener('change', () => {
  if (reduced.matches) { phase = 0; draw(); }
  sync();
});
document.addEventListener('visibilitychange', sync);
new ResizeObserver(draw).observe(track);
syncPace();
sync();
