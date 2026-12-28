import { DOMParser, XMLSerializer, type Node as XmlNode } from '@xmldom/xmldom';
import { parse, type Container } from 'postcss';

const svg = 'http://www.w3.org/2000/svg';
const xmlns = 'http://www.w3.org/2000/xmlns/';
const xlink = 'http://www.w3.org/1999/xlink';
const xml = 'http://www.w3.org/XML/1998/namespace';
const elements = new Set(('svg g defs title desc style symbol use path rect circle ellipse line polyline polygon text tspan textPath '
  + 'marker clipPath mask pattern linearGradient radialGradient stop filter feBlend feColorMatrix feComponentTransfer feComposite '
  + 'feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset').split(' '));
const localRef = /^#[\w:.-]+$/u;
const paint = /^(?:fill|stroke|filter|clip-path|mask|cursor|marker(?:-start|-mid|-end)?|color-profile)$/iu;
const localUrl = /url\(\s*(?:"(#[\w:.-]+)"|'(#[\w:.-]+)'|(#[\w:.-]+))\s*\)/giu;
const passiveFunctions = /^(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|calc|min|max|clamp|var|translate[xyz]?|rotate[xyz]?|scale[xyz]?|skew[xy]?|matrix|drop-shadow|blur|contrast|saturate|brightness|opacity|grayscale|invert|sepia|hue-rotate)$/iu;
function invalid(detail = ''): never {
  throw new Error(`Unsupported SVG export${detail ? `: ${detail}` : ''}`);
}

function passiveValue(value: string) {
  if (value.length > 8192 || /[\\@]|\/\*/u.test(value)) invalid('CSS value');
  const rest = value.replace(localUrl, '');
  for (const match of rest.matchAll(/(?<![\w-])([\w-]+)\s*\(/gu)) {
    if (!passiveFunctions.test(match[1])) invalid(`CSS function ${match[1].slice(0, 32)}`);
  }
}

function passiveCss(css: string, inline = false) {
  if (css.includes('\\')) invalid('CSS syntax');
  const root = parse(inline ? `svg {${css}}` : css, { map: false });
  if (inline && (root.nodes.length !== 1 || root.first?.type !== 'rule')) invalid();
  const validate = (container: Container, level: 'sheet' | 'frames' | 'rule') => {
    for (const node of container.nodes ?? []) {
      if (node.type === 'comment') continue;
      if (node.type === 'rule' && level !== 'rule') validate(node, 'rule');
      else if (node.type === 'atrule' && level === 'sheet' && node.name === 'keyframes' && /^[\w-]+$/u.test(node.params))
        validate(node, 'frames');
      else if (node.type === 'decl' && level === 'rule' && /^(?:--[\w-]+|[a-z-]+)$/iu.test(node.prop)) {
        if (/^(?:behavior|-moz-binding)$/iu.test(node.prop)) invalid();
        passiveValue(node.value);
      } else invalid(`CSS ${node.type}`);
    }
  };
  validate(root, 'sheet');
}

// Both untrusted chat fences and native exports must be self-contained. Parse
// without a browser document or resource loader, even before validation.
function passiveRoot(value: string) {
  if (value.length > 800_000 || new TextEncoder().encode(value).length > 800_000 || /<!DOCTYPE/iu.test(value)) invalid();
  const doc = new DOMParser({ onError: () => invalid('XML syntax') }).parseFromString(value, 'image/svg+xml');
  const root = doc.documentElement;
  if (!root || root.localName !== 'svg' || root.namespaceURI !== svg) return invalid();
  const unchecked: XmlNode[] = [root];
  while (unchecked.length) {
    const node = unchecked.pop()!;
    if (node.nodeType === 3 || node.nodeType === 4 || node.nodeType === 8) continue;
    if (node.nodeType !== 1) return invalid();
    const element = node as NonNullable<typeof root>;
    const tag = element.localName;
    if (element.namespaceURI !== svg || !tag || !elements.has(tag)) return invalid('element');
    for (let i = 0; i < element.attributes.length; i++) {
      const attr = element.attributes.item(i)!;
      const name = attr.localName ?? attr.name, ns = attr.namespaceURI, value = attr.value ?? '';
      if (ns === xmlns && [svg, xlink].includes(value)) continue;
      if (ns === xml && (name === 'space' || name === 'lang')) continue;
      if (name === 'href' && (!ns || ns === xlink) && ['use', 'textPath'].includes(tag) && localRef.test(value)) continue;
      if (ns || /^(?:on|href$|src$)/iu.test(name)) return invalid('attribute');
      if (name === 'style') passiveCss(value, true);
      if (paint.test(name)) passiveValue(value);
    }
    if (tag === 'style') {
      if (Array.from(element.childNodes).some(child => child.nodeType !== 3 && child.nodeType !== 4)) return invalid();
      passiveCss(element.textContent ?? '');
    } else {
      for (let child = element.firstChild; child; child = child.nextSibling) unchecked.push(child);
    }
  }
  return { doc, root };
}

export function exportableDiagramSvg(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('<svg')) return invalid();
  const { doc, root } = passiveRoot(value);
  if (doc.childNodes.length !== 1) return invalid();
  return new XMLSerializer().serializeToString(root);
}

export function conversationSvg(source: string) {
  const { doc, root } = passiveRoot(source.trim());
  for (const node of Array.from(doc.childNodes)) {
    if (node === root || node.nodeType === 8 || node.nodeType === 3 && !node.textContent?.trim()) continue;
    if (node.nodeType !== 7 || node.nodeName !== 'xml' || node !== doc.firstChild) invalid();
  }
  const number = (raw: string) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/iu.test(raw) ? Number(raw) : NaN;
  const box = root.getAttribute('viewBox')?.trim().split(/\s*,\s*|\s+/u).map(number);
  if (box && (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0)) invalid();
  const dimension = (name: string) => {
    const raw = root.getAttribute(name)?.trim();
    if (!raw || raw === '100%') return;
    const value = number(raw.replace(/px$/iu, ''));
    if (!Number.isFinite(value) || value <= 0) invalid();
    return value;
  };
  const w = dimension('width'), h = dimension('height');
  const width = w ?? (box ? (h ?? box[3]) * box[2] / box[3] : 300);
  const height = h ?? (box ? width * box[3] / box[2] : 150);
  if (!(width > 0 && height > 0 && Math.max(width, height) <= 24_000 && width * height <= 32_000_000)) invalid();
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  if (!box) root.setAttribute('viewBox', `0 0 ${width} ${height}`);
  return { svg: new XMLSerializer().serializeToString(root), width, height };
}
