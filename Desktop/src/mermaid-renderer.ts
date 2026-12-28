import { diagramUrlPrefix } from './diagram-view';
import { mermaidSyntaxDetailFromError, type MermaidFailure, type MermaidSyntaxDetail } from './mermaid-diagnostics';
import { normalizeAccent, type ColorScheme } from './theme';

export type MermaidTheme = { scheme: ColorScheme; accent?: string };
export type RenderedDiagram = { src: string; width: number; height: number; background: string };
const maxTextSize = 12_000;
type MermaidEngine = typeof import('mermaid')['default'];
type MermaidDiagram = Awaited<ReturnType<MermaidEngine['mermaidAPI']['getDiagramFromText']>>;
type FlowchartNode = {
  id: string;
  shape?: string;
  cssClasses?: string;
  cssStyles?: string[];
  cssCompiledStyles?: string[];
  minWidth?: number;
};
type FlowchartDb = MermaidDiagram['db'] & {
  getData?: () => { nodes: FlowchartNode[] };
  getVertices?: () => Map<string, { metadata?: { shape?: string } }>;
};
const decisionClass = 'desktop-diagram-decision';
let engine: Promise<MermaidEngine> | undefined;
let flowchartDecisions: Promise<void> | undefined;
let tail: Promise<unknown> = Promise.resolve();
let nextId = 0;
const cache = new Map<string, RenderedDiagram>();
const pending = new Map<string, Promise<RenderedDiagram>>();
const cacheLimit = 2_000_000;
let cachedSize = 0;

const diagramBackground = (scheme: ColorScheme) => scheme === 'dark' ? '#202020' : '#fff';
const svgToUrl = (root: Element) => diagramUrlPrefix + encodeURIComponent(new XMLSerializer().serializeToString(root));

export async function renderConversationSvg(source: string, { scheme }: MermaidTheme): Promise<RenderedDiagram> {
  const { conversationSvg } = await import('./passive-svg');
  const { svg, width, height } = conversationSvg(source);
  return { src: diagramUrlPrefix + encodeURIComponent(svg), width, height, background: diagramBackground(scheme) };
}

export function standaloneDiagramUrl({ src, background }: RenderedDiagram): string {
  // Keep the transcript image transparent; only materialize a backed copy for preview and export.
  const root = new DOMParser().parseFromString(decodeURIComponent(src.slice(diagramUrlPrefix.length)), 'image/svg+xml').documentElement;
  const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u);
  if (!box || box.length !== 4) return src;
  const backing = root.ownerDocument.createElementNS(root.namespaceURI, 'rect');
  for (const [i, name] of ['x', 'y', 'width', 'height'].entries()) backing.setAttribute(name, box[i]);
  backing.setAttribute('style', `fill: ${background}; stroke: none;`);
  root.insertBefore(backing, [...root.children].find(child => !['title', 'desc', 'style', 'defs'].includes(child.localName)) ?? null);
  return svgToUrl(root);
}

function flowchartThemeCss(scheme: ColorScheme, accent?: string): string {
  const dark = scheme === 'dark';
  const stroke = accent ?? (dark ? '#aaa' : '#666');
  return `
    .node { font-weight: 500; }
    .edgeLabel { font-weight: 600; }
    .edgeLabel rect.background { opacity: 1; fill: ${dark ? '#363636' : '#eee'}; }
    .node > rect.diagram-step { stroke: ${dark ? '#777' : '#bdbdbd'}; }
    .node.${decisionClass} > rect.label-container {
      fill: color-mix(in srgb, ${stroke} ${dark ? 8 : 4}%, ${diagramBackground(scheme)});
      stroke: ${stroke};
      stroke-width: 1px;
      stroke-dasharray: 3 3;
      rx: 8px;
      ry: 8px;
    }
  `;
}

async function adaptFlowchartDecisions(mermaid: MermaidEngine) {
  // Mermaid 12.4 shares this renderer across parses. Adapt its layout data, leaving
  // parsing, edge routing and strict SVG sanitization to Mermaid's normal render.
  const { renderer } = await mermaid.mermaidAPI.getDiagramFromText('flowchart TD\nA --> B');
  const draw = renderer.draw;
  renderer.draw = async (text, id, version, diagram) => {
    const db = diagram.db as FlowchartDb;
    const { getData, getVertices } = db;
    if (!getData || !getVertices || diagram.type !== 'flowchart-v2') return draw(text, id, version, diagram);
    const ownGetData = Object.getOwnPropertyDescriptor(db, 'getData');
    db.getData = () => {
      const data = getData.call(db);
      const vertices = getVertices.call(db);
      for (const node of data.nodes) {
        if (node.shape !== 'diamond' || vertices.get(node.id)?.metadata?.shape
          || node.cssStyles?.length || node.cssCompiledStyles?.length) continue;
        node.shape = 'roundedRect';
        node.minWidth = Math.max(node.minWidth ?? 0, 64);
        node.cssClasses = `${node.cssClasses ?? ''} ${decisionClass}`;
      }
      return data;
    };
    try { await draw(text, id, version, diagram); }
    finally {
      if (ownGetData) Object.defineProperty(db, 'getData', ownGetData);
      else delete db.getData;
    }
  };
}

function refineFlowchartShapes(root: Element) {
  // Only soften Mermaid's square steps; keep authored rounded and special shapes.
  for (const step of root.querySelectorAll('.node > rect.basic.label-container')) {
    const rx = step.getAttribute('rx'), ry = step.getAttribute('ry');
    if ((rx && rx !== '0') || (ry && ry !== '0')) continue;
    step.classList.add('diagram-step');
    step.setAttribute('rx', '8');
    step.setAttribute('ry', '8');
  }
  for (const label of root.querySelectorAll('.edgeLabel rect.background')) {
    label.setAttribute('rx', '6');
    label.setAttribute('ry', '6');
  }
}

export class MermaidRenderError extends Error {
  constructor(readonly reason: MermaidFailure, readonly syntax?: MermaidSyntaxDetail) { super(reason); }
}

export function renderConversationMermaid(source: string, { scheme, accent: themeAccent }: MermaidTheme): Promise<RenderedDiagram> {
  // Keep configuration owned by Desktop, including in-document configuration.
  const reject = (reason: MermaidFailure) => Promise.reject(new MermaidRenderError(reason));
  if (source.length > maxTextSize) return reject('limit');
  if (!source.trim()) return reject('syntax');
  if (/^---[ \t]*(?:\r?\n|$)/u.test(source.trimStart()) || /%%[ \t]*\{/u.test(source)) return reject('configuration');
  const accent = normalizeAccent(themeAccent);
  const key = JSON.stringify([scheme, accent, source]);
  const cached = cache.get(key);
  if (cached) { cache.delete(key); cache.set(key, cached); return Promise.resolve(cached); }
  const existing = pending.get(key);
  if (existing) return existing;
  const task = tail.then(async () => {
    const mermaid = await (engine ??= import('mermaid').then(({ default: engine }) => {
      // Register the bundled diagram types before the first detectType call.
      engine.initialize({ startOnLoad: false, securityLevel: 'strict' });
      return engine;
    }));
    let diagramType: string;
    try { diagramType = mermaid.detectType(source); }
    catch { throw new MermaidRenderError('type'); }
    const flowchart = diagramType === 'flowchart-v2';
    // Mermaid's configuration and temporary rendering container are global.
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', htmlLabels: false,
      suppressErrorRendering: true, maxTextSize, maxEdges: 150,
      theme: scheme === 'dark' ? 'dark' : 'neutral',
      fontFamily: 'system-ui, sans-serif',
      themeVariables: flowchart ? { dropShadow: 'none' } : undefined,
      themeCSS: flowchart ? flowchartThemeCss(scheme, accent) : undefined,
      flowchart: { wrappingWidth: 192 },
    });
    if (flowchart) await (flowchartDecisions ??= adaptFlowchartDecisions(mermaid).catch(() => {
      // A Mermaid update without the same renderer hook keeps the native shape.
    }));
    let svg: string;
    try { ({ svg } = await mermaid.render(`conversation-diagram-${++nextId}`, source)); }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.startsWith('Edge limit exceeded.')) throw new MermaidRenderError('limit');
      if (/parse error|lexical error|unexpected token|parsing failed|expecting:/iu.test(message)
        || (error && typeof error === 'object' && 'hash' in error))
        throw new MermaidRenderError('syntax', mermaidSyntaxDetailFromError(error, source, diagramType));
      throw new MermaidRenderError('render');
    }
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
    const box = root.getAttribute('viewBox')?.trim().split(/[\s,]+/u).map(Number);
    if (root.localName !== 'svg' || root.namespaceURI !== 'http://www.w3.org/2000/svg'
      || !box || box.length !== 4 || box.some(value => !Number.isFinite(value)) || box[2] <= 0 || box[3] <= 0)
      throw new MermaidRenderError('render');
    if (Math.max(box[2], box[3]) > 24_000 || svg.length > 400_000) throw new MermaidRenderError('limit');
    const width = Math.ceil(box[2]), height = Math.ceil(box[3]);
    if (flowchart) refineFlowchartShapes(root);
    root.setAttribute('width', String(width));
    root.setAttribute('height', String(height));
    // The diagram is passive image content. Do not mount its markup or bind listeners.
    const src = svgToUrl(root);
    const diagram = { src, width, height, background: diagramBackground(scheme) };
    if (src.length < cacheLimit) {
      cache.set(key, diagram); cachedSize += src.length;
      while (cachedSize > cacheLimit || cache.size > 20) {
        const first = cache.keys().next().value!;
        cachedSize -= cache.get(first)!.src.length;
        cache.delete(first);
      }
    }
    return diagram;
  });
  pending.set(key, task);
  tail = task.then(() => pending.delete(key), () => pending.delete(key));
  return task;
}
