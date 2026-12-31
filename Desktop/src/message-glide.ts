import type { Content, Message } from './contracts';
import { messageBlocks, messageText } from './conversation-presentation';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)');
const duration = 285;
const expiryMs = 1000;
const ease = 'cubic-bezier(.22,1,.36,1)';
type GlideRect = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;

// Horizontal travel finishes first. Neither axis overshoots the landing point.
export function glideFrames(dx: number, dy: number): Keyframe[] {
  return Array.from({ length: 33 }, (_, i) => {
    const u = 1 - (1 - i / 32) ** 2;
    return { transform: `translate3d(${dx * (1 - u) ** 2}px, ${dy * (1 - u ** 3)}px, 0)` };
  });
}

// Reveal the full image as its thumbnail grows without stretching the bitmap.
export function imageGlideFrames(source: GlideRect, target: GlideRect): Keyframe[] {
  return glideFrames(source.left - target.left, source.top - target.top).map((frame, index, frames) => {
    const u = 1 - (1 - index / (frames.length - 1)) ** 2;
    const remaining = 1 - u ** 3;
    const w = target.width + (source.width - target.width) * remaining;
    const h = target.height + (source.height - target.height) * remaining;
    const scale = Math.max(w / target.width, h / target.height);
    const x = Math.max(0, (target.width * scale - w) / 2);
    const y = Math.max(0, (target.height * scale - h) / 2);
    return { transform: `${frame.transform} translate(${-x}px,${-y}px) scale(${scale})`,
      clipPath: `inset(${y / scale}px ${x / scale}px round ${(8 - 2 * remaining) / scale}px)` };
  });
}

const findComposer = (node: HTMLElement) =>
  node.closest('main[data-coding]')?.querySelector<HTMLElement>('.main-conversation-composer');

export function captureGlide(viewport: HTMLElement | null, session: string | undefined, text: string, images: Content[] = []) {
  const clean = text.trim();
  if (!viewport || !session || text.length > 2000 || (!clean && !images.length) || clean.startsWith('/') || reduced().matches) return;
  const composer = findComposer(viewport);
  const input = composer?.querySelector<HTMLElement>(':scope > .composer-input');
  const source = clean ? input?.querySelector('.composer-text')?.getBoundingClientRect() : undefined;
  if (!input || input.scrollTop || (clean && (!source?.width || source.height > 160))) return;
  const strip = composer?.querySelector(':scope > .attachments');
  const stripBounds = strip?.getBoundingClientRect();
  const thumbnails = Array.from(strip?.querySelectorAll<HTMLImageElement>('.attachment-card.image img') ?? []);
  const cards = thumbnails.map(image => image.getBoundingClientRect());
  if (cards.length !== images.length || cards.some((box, index) => !thumbnails[index].naturalWidth || !box.width || !box.height
    || !stripBounds || box.left < stripBounds.left || box.right > stripBounds.right + 1)) return;
  const tail = viewport.querySelector('.messages > article:last-of-type');
  return { viewport, session, text: clean, source, images, cards, time: performance.now(), tail, top: tail?.getBoundingClientRect().top };
}
type Origin = NonNullable<ReturnType<typeof captureGlide>>;

export function matchesGlide(origin: Pick<Origin, 'session' | 'text' | 'time'> & Partial<Pick<Origin, 'images'>>,
  session: string | undefined, message: Message, now: number) {
  if (origin.session !== session || now - origin.time >= expiryMs || message.role !== 'user'
    || message.desktopSender || message.desktopSteered || message.desktopImported
    || messageText(message).trim() !== origin.text) return false;
  const received = messageBlocks(message).filter(block => block.type === 'image');
  const sent = origin.images ?? [];
  return sent.length === received.length && sent.every((image, index) => !!image.data
    && image.data === received[index].data && image.mimeType === received[index].mimeType);
}

// The scroll viewport clips the composer. Only a non-interactive paint copy
// crosses that boundary; the real row keeps its height and scroll anchor.
function play(origin: Origin, row: HTMLElement, body: HTMLElement | null, gallery: HTMLElement | null, editor: HTMLElement, onStop: () => void) {
  const { source, viewport, tail, top } = origin;
  // Measure the resting position, not the fallback's initial 4px offset.
  const fallback = row.getAnimations().find(a => a.id === 'user-arrival');
  fallback?.cancel();
  const rest = row.getBoundingClientRect();
  const end = body?.getBoundingClientRect();
  const album = gallery?.getBoundingClientRect();
  const images = Array.from(gallery?.querySelectorAll<HTMLImageElement>('img') ?? []);
  const targets = images.map(image => image.getBoundingClientRect());
  const screen = viewport.getBoundingClientRect();
  const first = album ?? end, last = end ?? album;
  if (!first?.width || !last || first.top < screen.top || last.bottom > screen.bottom + 1
    || last.bottom - first.top > screen.height * .94
    || (end && (!end.width || end.height > Math.min(190, screen.height * .45)))
    || images.length !== origin.cards.length || targets.some((target, index) => !images[index].naturalWidth
      || !target.width || !target.height || origin.cards[index].top - target.top < 8)) {
    fallback?.play();
    return;
  }
  const text = body?.firstElementChild?.getBoundingClientRect() ?? end;
  const dx = source && text ? source.left - text.left : 0;
  const dy = source && text ? source.top - text.top : 0;
  if (source && (!text || dy < 8 || Math.abs(source.height - text.height) > 60)) {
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
  const copies: HTMLElement[] = [];
  function paint(node: HTMLElement, bounds: DOMRect, className: string) {
    const copy = node.cloneNode(true) as HTMLElement;
    copy.classList.add(className);
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    copy.removeAttribute('tabindex');
    Object.assign(copy.style, {
      width: `${bounds.width}px`, height: `${bounds.height}px`, left: `${bounds.left}px`, top: `${bounds.top}px`,
    });
    document.body.append(copy);
    copies.push(copy);
    return copy;
  }
  const delay = images.length && body ? 34 : 0;
  const effects = previous.map(node => node.animate([{ translate: `0 ${shift}px` }, { translate: '0 0' }],
    { duration: 235, easing: ease }));
  effects.push(row.animate([{ opacity: 0 }, { opacity: 0 }], { duration: duration + delay, fill: 'both' }));
  for (const [index, image] of images.entries()) {
    const target = targets[index];
    const copy = paint(image, target, 'message-image-glide');
    const style = getComputedStyle(image);
    copy.setAttribute('loading', 'eager');
    Object.assign(copy.style, { maxWidth: 'none', maxHeight: 'none', borderRadius: style.borderRadius, objectFit: style.objectFit });
    effects.push(copy.animate(imageGlideFrames(origin.cards[index], target), { duration, id: 'image-glide', fill: 'both' }));
  }
  if (body && end) {
    const style = getComputedStyle(body);
    const copy = paint(body, end, 'message-glide');
    Object.assign(copy.style, {
      color: style.color, border: style.border, borderColor: 'transparent', borderRadius: style.borderRadius,
      padding: style.padding, font: style.font, lineHeight: style.lineHeight,
    });
    // Let the surface contract without scaling or rewrapping the glyphs.
    const face = document.createElement('span');
    Object.assign(face.style, { background: style.backgroundColor, border: style.border, inset: `-${style.borderTopWidth}` });
    const tint = face.appendChild(document.createElement('span'));
    copy.prepend(face);
    const extra = Math.min(136, Math.abs(dx) * .42, Math.max(0, editor.clientWidth - end.width));
    effects.push(copy.animate(glideFrames(dx, dy), { duration, delay, id: 'message-glide', fill: 'both' }));
    effects.push(face.animate([{ transform: `scaleX(${1 + extra / end.width})` }, { transform: 'scaleX(1)' }],
      { duration: duration * .17, delay, easing: ease, fill: 'backwards' }));
    effects.push(tint.animate([{ opacity: 0 }, { opacity: 1, offset: .38 }, { opacity: .7, offset: .67 }, { opacity: 0 }],
      { duration, delay }));
  }
  const controller = new AbortController();
  const { signal } = controller;
  function stop() {
    if (signal.aborted) return;
    controller.abort();
    copies.forEach(copy => copy.remove());
    effects.forEach(a => a.cancel());
    onStop();
  }
  // Streaming may change the tail during flight. Track that displacement
  // without writing scrollTop or forcing layout on every frame.
  viewport.addEventListener('scroll', () => {
    const next = row.getBoundingClientRect();
    if (!row.isConnected || !next.width || first.top + next.top - rest.top < screen.top
      || last.bottom + next.top - rest.top > screen.bottom + 1) return stop();
    for (const copy of copies) copy.style.translate = `${next.left - rest.left}px ${next.top - rest.top}px`;
  }, { signal });
  window.addEventListener('resize', stop, { signal });
  reduced().addEventListener('change', stop, { signal });
  for (const name of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'input']) {
    window.addEventListener(name, stop, { signal, capture: true, passive: true });
  }
  effects.push(editor.animate([{ opacity: 0 }, { opacity: 0, offset: .28 }, { opacity: 1 }], 235));
  void Promise.allSettled(effects.map(animation => animation.finished)).then(stop);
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
    const gallery = row?.querySelector<HTMLElement>(':scope > .user-message-images');
    const composer = findComposer(transcript);
    const editor = composer?.querySelector<HTMLElement>(':scope > .composer-input');
    if (!row || !editor || editor.dataset.empty !== 'true' || composer?.querySelector(':scope > .attachments')
      || (!!body !== !!origin.text) || (!!gallery !== !!origin.cards.length)
      || body?.querySelector(':not(p,br,strong,em,del,code)')) return;
    this.stop = play(origin, row, body ?? null, gallery ?? null, editor, () => { this.stop = undefined; });
  }
}
