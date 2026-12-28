import assert from 'node:assert/strict';
import { mkdir, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import mermaid from 'mermaid';
import { parseHTML } from 'linkedom';
import { mkdtemp } from '../scripts/test-profile.mjs';
import { createMarkdownBlockReader, remarkPreparedBlock } from '../src/markdown-blocks';
import { conversationImageReference, diagramFence } from '../src/conversation-media';
import { readConversationImage } from '../electron/conversation-images';
import { selectionMarkdown } from '../src/selection-markdown';
import { clampDiagramPan, diagramFitZoom, diagramPanLimits, diagramPngSize } from '../src/diagram-view';
import { conversationSvg, exportableDiagramSvg } from '../src/passive-svg';
import { fencedSelection, quotePresentation, quotePrompt, sameQuoteSelection } from '../src/chat-quotes';
import { mermaidSyntaxDetailFromError } from '../src/mermaid-diagnostics';

function diagrams(text: string, segmented = false, kind = 'mermaid', stableEnd = true): string[] {
  const result: string[] = [];
  const blocks = segmented ? createMarkdownBlockReader()(text)! : [{ text, tree: undefined }];
  for (const block of blocks) {
    renderToStaticMarkup(React.createElement(Markdown, {
      children: block.text,
      remarkPlugins: block.tree ? [[remarkPreparedBlock, block.tree]] : [],
      components: { pre: ({ node, children }) => {
        const fence = diagramFence(node, block.text, stableEnd);
        if (fence?.kind === kind) result.push(fence.source);
        return React.createElement('pre', {}, children);
      } },
    }));
  }
  return result;
}

test('Mermaid activates on actual fence closure in regular and segmented Markdown', () => {
  for (const segmented of [true, false]) {
    assert.deepEqual(diagrams('Before\n\n```mermaid\nflowchart TD\n  A --> B', segmented), []);
    assert.deepEqual(diagrams('Before\n\n```mermaid\nflowchart TD\n  A --> B\n```', segmented), ['flowchart TD\n  A --> B']);
    assert.deepEqual(diagrams('```mermaid\nflowchart TD\n    ```', segmented), []);
    assert.deepEqual(diagrams('```mermaid\nflowchart TD\n``` not closing', segmented), []);
    assert.deepEqual(diagrams('````mermaid\nflowchart TD\n```', segmented), []);
    assert.deepEqual(diagrams('~~~Mermaid\r\nsequenceDiagram\r\nA->>B: \u4f60\u597d\r\n~~~~', segmented), ['sequenceDiagram\r\nA->>B: \u4f60\u597d']);
    assert.deepEqual(diagrams('1. Nested\n\n   ```mermaid\n   graph TD\n   A --> B\n   ```', segmented), ['graph TD\nA --> B']);
    assert.deepEqual(diagrams('> ```mermaid\n> graph TD\n> A --> B\n> ```', segmented), ['graph TD\nA --> B']);
    assert.deepEqual(diagrams('`mermaid`\n\n```text\nflowchart TD\n```', segmented), []);
  }
});

test('SVG requires a closed, stable, explicitly labelled Markdown fence', () => {
  const source = '<svg viewBox="0 0 30 10"><text>A &amp; B</text></svg>';
  for (const segmented of [true, false]) {
    const open = `Before\n\n\`\`\`SVG\n${source}`;
    assert.deepEqual(diagrams(open, segmented, 'svg'), []);
    assert.deepEqual(diagrams(`${open}\n\`\`\``, segmented, 'svg', false), []);
    assert.deepEqual(diagrams(`${open}\n\`\`\``, segmented, 'svg'), [source]);
    assert.deepEqual(diagrams(`> ~~~svg\n> ${source}\n> ~~~`, segmented, 'svg'), [source]);
    assert.deepEqual(diagrams(`${source}\n\n${fencedSelection(source, 'xml')}`, segmented, 'svg'), []);
  }
});

test('SVG previews normalize dimensions without changing quoted code or activating resources', () => {
  const source = '<?xml version="1.0"?>\n<svg viewBox="-1 2 50 25"><defs><linearGradient id="s"/></defs>'
    + '<rect width="50" height="25" fill="url(#s)"/></svg>';
  const diagram = conversationSvg(source);
  assert.deepEqual([diagram.width, diagram.height], [50, 25]);
  assert.match(exportableDiagramSvg(diagram.svg), /fill="url\(#s\)"/);
  assert.match(conversationSvg('<svg width="48px" height="24"/>').svg, /viewBox="0 0 48 24"/);
  assert.equal(conversationSvg('<svg width="100" viewBox="0 0 20 10"/>').height, 50);
  for (const invalid of ['<svg><rect></svg>', '<svg/><svg/>', '<html/>', '<svg width="24001"/>',
    '<svg viewBox="0 0 0 2"/>', '<svg viewBox="0,,0,8,8"/>', '<svg width="9000" height="9000"/>',
    '<svg xmlns="urn:other"/>', '<!DOCTYPE svg><svg/>',
    '<?xml-stylesheet href="https://example.test/"?><svg/>']) assert.throws(() => conversationSvg(invalid), invalid);
  const quote = { id: '1', role: 'assistant' as const, messageIndex: 1, diagramIndex: 0,
    startOffset: 0, endOffset: source.length, text: source, markdown: fencedSelection(source, 'svg') };
  assert.equal(sameQuoteSelection(quote, { ...quote, markdown: fencedSelection(source, 'mermaid') }), false);
  for (const language of ['en', 'zh'] as const) {
    const prompt = quotePrompt('Fix', [{ ...quote, diagramFailure: 'render' }], language);
    assert.ok(prompt.includes('SVG') && !prompt.includes('Mermaid'));
    const parsed = quotePresentation(prompt)!.quotes[0];
    assert.equal(parsed.markdown, quote.markdown);
    assert.equal(parsed.diagramFailure, 'render');
  }
});

test('Mermaid structured syntax errors map to the original fenced lines without exposing raw parser text', async () => {
  for (const [source, expected] of [
    ['graph TD\n  A[\u8c03\u7528 submit(text)]', { line: 2, hint: 'quote-node-label' }],
    ['\r\n%% prelude\r\nflowchart TD\r\n\r\n  %% note\r\n  A[Call submit(text)]', { line: 6, hint: 'quote-node-label' }],
    ['sequenceDiagram\nX BAD', { line: 2 }],
    ['sequenceDiagram\n%% note\nX BAD', undefined],
    ['flowchart TD\nA -->', undefined],
  ] as const) {
    await assert.rejects(() => mermaid.parse(source), error => {
      assert.deepEqual(mermaidSyntaxDetailFromError(error, source, mermaid.detectType(source)), expected);
      return true;
    });
  }
  assert.equal(mermaidSyntaxDetailFromError(new Error('Parse error on line 2: unstructured'), 'graph TD\nA(x)', 'flowchart-v2'), undefined);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12M4wHAAAAMEAYHFO6KpAAAAAElFTkSuQmCC', 'base64');

test('conversation images reuse verified raster reads, without exposing paths or other file types', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'step-conversation-media-unit-'));
  const cwd = join(parent, 'workspace');
  await mkdir(cwd);
  await writeFile(join(parent, 'outside.png'), png);
  await writeFile(join(cwd, 'diagram one.png'), png);
  await writeFile(join(cwd, '.env.png'), png);
  await writeFile(join(cwd, 'lookalike.png'), 'Not an image.');
  await writeFile(join(cwd, 'diagram.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(cwd, 'photo.webp'), Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAgA0JaQAA3AA/vuUAAA=', 'base64'));
  await writeFile(join(cwd, 'photo.jpg'), Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64'));
  await mkdir(join(cwd, 'directory.png'));
  await writeFile(join(cwd, 'large.png'), Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal(await readConversationImage(cwd, './diagram%20one.png'), `data:image/png;base64,${png.toString('base64')}`);
  assert.equal(await readConversationImage(cwd, join(cwd, 'diagram one.png')), `data:image/png;base64,${png.toString('base64')}`);
  assert.match((await readConversationImage(cwd, 'photo.webp'))!, /^data:image\/webp;/);
  assert.match((await readConversationImage(cwd, 'photo.jpg'))!, /^data:image\/jpeg;/);
  for (const source of ['../outside.png', join(parent, 'outside.png'), 'lookalike.png', 'missing.png', 'directory.png',
    'diagram.svg', 'large.png', '.env.png', 'https://example.test/sample.png', 'data:image/png;base64,YQ==', '//example.test/sample.png']) {
    assert.equal(await readConversationImage(cwd, source), null, source);
  }
  await symlink(parent, join(cwd, 'elsewhere'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(await readConversationImage(cwd, './elsewhere/outside.png'), null);
  assert.equal(conversationImageReference('file://example.test/sample.png'), false);
});

test('quoting rich media keeps diagram source and the original image reference', t => {
  const { document, Element, Node } = parseHTML('<html><body></body></html>');
  const descriptors = (['Element', 'Node'] as const).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  t.after(() => {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  Object.defineProperties(globalThis, { Element: { value: Element, configurable: true }, Node: { value: Node, configurable: true } });
  const fragment = document.createDocumentFragment();
  const diagram = document.createElement('div');
  diagram.setAttribute('data-mermaid-source', 'graph TD\nA --> B');
  diagram.innerHTML = '<div class="message-mermaid-header">Mermaid</div><img alt="Mermaid diagram">';
  const picture = document.createElement('img');
  picture.setAttribute('data-conversation-image-reference', './diagram%20one.png');
  picture.setAttribute('alt', 'Output [1]');
  fragment.append(diagram, picture);
  assert.equal(selectionMarkdown(fragment, ''), '```mermaid\ngraph TD\nA --> B\n```\n\n' + String.raw`![Output \[1\]](<./diagram%20one.png>)`);
  diagram.removeAttribute('data-mermaid-source');
  diagram.setAttribute('data-svg-source', '<svg><title>```</title></svg>');
  picture.remove();
  assert.equal(selectionMarkdown(fragment, ''), '````svg\n<svg><title>```</title></svg>\n````');
});

test('diagram fit preserves aspect ratio and clipboard downscaling is bounded', () => {
  assert.equal(diagramFitZoom(600, 300, 1200, 400), .5);
  assert.equal(diagramFitZoom(600, 300, 500, 200), 1);
  assert.equal(diagramFitZoom(600, 300, 100, 0), 1);
  assert.deepEqual(diagramPngSize(600, 300), { width: 1200, height: 600 });
  const large = diagramPngSize(24_000, 12_000);
  assert.ok(large.width * large.height <= 2_000_000 && large.width / large.height >= 2);
  assert.deepEqual(diagramPngSize(24_000, 1), { width: 4096, height: 1 });
});

test('an actual-size diagram starts at the leading edge on each overflowing axis', () => {
  assert.deepEqual(diagramPanLimits(600, 400, 1000, 200), { x: 200, y: 0 });
  assert.deepEqual(diagramPanLimits(600, 400, 240, 900), { x: 0, y: 250 });
  assert.deepEqual(diagramPanLimits(600, 400, 1001, 901), { x: 200.5, y: 250.5 });
  assert.deepEqual(diagramPanLimits(600, 400, 600, 399), { x: 0, y: 0 });
  assert.deepEqual(diagramPanLimits(600, 400, 1000, 0), { x: 0, y: 0 });
});

test('panning cannot leave a gap on overflowing axes and centers axes that fit', () => {
  const inside = { x: 100, y: -50 };
  assert.equal(clampDiagramPan(inside, 600, 400, 1000, 900), inside);
  assert.deepEqual(clampDiagramPan({ x: 900, y: -900 }, 600, 400, 1000, 900), { x: 200, y: -250 });
  assert.deepEqual(clampDiagramPan({ x: -900, y: 900 }, 600, 400, 1000, 200), { x: -200, y: 0 });
  assert.deepEqual(clampDiagramPan({ x: -900, y: 900 }, 600, 400, 240, 900), { x: 0, y: 250 });
  assert.deepEqual(clampDiagramPan({ x: -900, y: 900 }, 600, 400, 240, 200), { x: 0, y: 0 });
});

test('SVG export accepts local vector paint and rejects active or network-dependent documents', () => {
  const wrap = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 75">${content}</svg>`;
  const plain = wrap('<style>@keyframes dash { to { stroke-dashoffset: 0 } } #chart { stroke: rgba(0, 0, 0, .5); '
    + 'marker-end: url(#tip); filter: drop-shadow(0 2px 2px rgb(0 0 0 / .3)); }</style>'
    + '<defs><marker id="tip"><path d="M 0 0 L 5 5"/></marker></defs>'
    + '<path id="chart" d="M 0 0 L 10 10" style="fill: none; stroke-width: 2px;"/><text>Owner &amp; Agent</text>');
  assert.match(exportableDiagramSvg(plain), /Owner &amp; Agent/);
  assert.match(exportableDiagramSvg(wrap('<use xlink:href="#title"/><text id="title">Hello</text>')), /xlink:href="#title"/);
  for (const body of [
    '<script>noop()</script>', '<g onclick="noop()"/>', '<foreignObject><p>HTML</p></foreignObject>',
    '<a href="https://example.test"><text>Link</text></a>', '<image href="https://example.test/image.svg"/>',
    '<use xlink:href="https://example.test/#id"/>', '<g xml:base="https://example.test/"><use href="#id"/></g>',
    '<g fill="url(https://example.test/paint.svg#id)"/>', '<style>@import "https://example.test/css";</style>',
    '<style>svg { background: image-set("https://example.test/image.png" 1x) }</style>',
    '<g style="fill:u\\72l(https://example.test/paint.svg#id)"/>', '<?xml-stylesheet href="https://example.test/css"?>',
    '<filter><feImage href="https://example.test/image.png"/></filter>',
  ]) {
    assert.throws(() => exportableDiagramSvg(wrap(body)), /Unsupported SVG export/u, body);
    assert.throws(() => conversationSvg(wrap(body)), body);
  }
  assert.throws(() => exportableDiagramSvg(plain + '<svg/>'));
});
