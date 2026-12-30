import type { Message } from './contracts';
import { messageText } from './conversation-presentation';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)');
const duration = 285;
const expiryMs = 1000;

// Horizontal travel finishes first. Neither axis overshoots the landing point.
export function glideFrames(dx: number, dy: number): Keyframe[] {
  return Array.from({ length: 33 }, (_, i) => {
    const u = 1 - (1 - i / 32) ** 2;
    return { transform: `translate3d(${dx * (1 - u) ** 2}px, ${dy * (1 - u ** 3)}px, 0)` };
  });
}

export function captureGlide(viewport: HTMLElement | null, session: string | undefined, text: string) {
  if (!viewport || !session || text.length > 2000 || !text.trim() || text.trimStart().startsWith('/') || reduced().matches) return;
  const input = viewport.closest('main[data-coding]')?.querySelector<HTMLElement>('.main-conversation-composer > .composer-input');
  const source = input?.querySelector('.composer-text')?.getBoundingClientRect();
  if (!input || input.scrollTop || !source?.width || source.height > 160) return;
  const tail = viewport.querySelector('.messages > article:last-of-type');
  return { viewport, session, text: text.trim(), source, time: performance.now(), tail, top: tail?.getBoundingClientRect().top };
}
type Origin = NonNullable<ReturnType<typeof captureGlide>>;

export function matchesGlide(origin: Pick<Origin, 'session' | 'text' | 'time'>, session: string | undefined, message: Message, now: number) {
  return origin.session === session && now - origin.time < expiryMs && message.role === 'user'
    && !message.desktopSender && !message.desktopSteered && !message.desktopImported
    && messageText(message).trim() === origin.text;
}

// The scroll viewport clips the composer. Only a non-interactive paint copy
// crosses that boundary; the real row keeps its height and scroll anchor.
function play(origin: Origin, row: HTMLElement, body: HTMLElement, editor: HTMLElement, onStop: () => void) {
  const { source, viewport, tail, top } = origin;
  // Measure the resting position, not the fallback's initial 4px offset.
  const fallback = row.getAnimations().find(a => a.id === 'user-arrival');
  fallback?.cancel();
  const end = body.getBoundingClientRect();
  const screen = viewport.getBoundingClientRect();
  if (!end.width || end.height > Math.min(190, screen.height * .45) || end.top < screen.top || end.bottom > screen.bottom + 1) {
    fallback?.play();
    return;
  }
  const text = body.firstElementChild?.getBoundingClientRect() ?? end;
  const dx = source.left - text.left, dy = source.top - text.top;
  if (dy < 8 || Math.abs(source.height - text.height) > 60) {
    fallback?.play();
    return;
  }
  const previous: HTMLElement[] = [];
  const shift = tail && tail === row.previousElementSibling && top !== undefined ? top - tail.getBoundingClientRect().top : 0;
  if (shift > 1 && shift < screen.height * .6) {
    for (let node = row.previousElementSibling; node instanceof HTMLElement && previous.length < 12; node = node.previousElementSibling) {
      if (node.getBoundingClientRect().bottom + shift < screen.top) break;
      previous.push(node);
    }
  }
  const style = getComputedStyle(body);
  const copy = body.cloneNode(true) as HTMLElement;
  copy.classList.add('message-glide');
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    width: `${end.width}px`, height: `${end.height}px`, left: `${end.left}px`, top: `${end.top}px`,
    color: style.color, border: style.border, borderColor: 'transparent', borderRadius: style.borderRadius,
    padding: style.padding, font: style.font, lineHeight: style.lineHeight,
  });
  // Let the surface contract without scaling or rewrapping the glyphs.
  const face = document.createElement('span');
  Object.assign(face.style, { background: style.backgroundColor, border: style.border, inset: `-${style.borderTopWidth}` });
  const tint = face.appendChild(document.createElement('span'));
  copy.prepend(face);
  const extra = Math.min(136, Math.abs(dx) * .42, Math.max(0, editor.clientWidth - end.width));
  document.body.append(copy);
  const flight = copy.animate(glideFrames(dx, dy), { duration, id: 'message-glide' });
  face.animate([{ transform: `scaleX(${1 + extra / end.width})` }, { transform: 'scaleX(1)' }],
    { duration: duration * .17, easing: 'cubic-bezier(.22,1,.36,1)' });
  const effects = previous.map(node => node.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }],
    { duration: 235, easing: 'cubic-bezier(.22,1,.36,1)' }));
  effects.push(row.animate([{ opacity: 0 }, { opacity: 0 }], { duration, fill: 'both' }));
  tint.animate([{ opacity: 0 }, { opacity: 1, offset: .38 }, { opacity: .7, offset: .67 }, { opacity: 0 }], duration);
  const controller = new AbortController();
  const { signal } = controller;
  function stop() {
    if (signal.aborted) return;
    controller.abort();
    copy.remove();
    flight.cancel();
    effects.forEach(a => a.cancel());
    onStop();
  }
  // Streaming may change the tail during flight. Track that displacement
  // without writing scrollTop or forcing layout on every frame.
  viewport.addEventListener('scroll', () => {
    const next = body.getBoundingClientRect();
    if (!next.width || next.top < screen.top || next.bottom > screen.bottom + 1) return stop();
    copy.style.translate = `${next.left - end.left}px ${next.top - end.top}px`;
  }, { signal });
  window.addEventListener('resize', stop, { signal });
  reduced().addEventListener('change', stop, { signal });
  for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'input']) {
    window.addEventListener(name, stop, { signal, capture: true, passive: true });
  }
  effects.push(editor.animate([{ opacity: 0 }, { opacity: 0, offset: .28 }, { opacity: 1 }], 235));
  flight.onfinish = flight.oncancel = stop;
  return stop;
}

export class MessageGlide {
  private pending?: Origin;
  private stop?: () => void;
  private expiry?: number;

  cancel() {
    window.clearTimeout(this.expiry);
    this.pending = undefined;
    this.stop?.();
    this.stop = undefined;
  }

  arm(origin?: Origin) {
    this.cancel();
    if (!origin) return;
    this.pending = origin;
    this.expiry = window.setTimeout(() => { this.pending = undefined; }, expiryMs);
  }

  discard(origin?: Origin) {
    if (origin && origin === this.pending) this.cancel();
  }

  arrive(transcript: HTMLElement | null, messages: Message[], message: Message) {
    const origin = this.pending;
    if (!origin) return;
    this.pending = undefined;
    if (!transcript || !origin.viewport.contains(transcript) || reduced().matches
      || !matchesGlide(origin, transcript.dataset.transcriptSession, message, performance.now())) return;
    const row = transcript.querySelector<HTMLElement>(`:scope > article.user[data-message-index="${messages.lastIndexOf(message)}"]`);
    const body = row?.querySelector<HTMLElement>(':scope > .message-body');
    const editor = transcript.closest('main[data-coding]')?.querySelector<HTMLElement>('.main-conversation-composer > .composer-input');
    if (!row || !body || !editor || editor.dataset.empty !== 'true' || body.querySelector(':not(p,br,strong,em,del,code)')) return;
    this.stop = play(origin, row, body, editor, () => { this.stop = undefined; });
  }
}
