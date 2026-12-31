import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilePreviews, readPreview, fileMode, canOpenExternally, inlineFileExtensions } from '../electron/file-previews';
import { LocalPagePreview } from '../electron/local-page-preview';
import { parsePreviewTable, tableColumnLimit, tableRowLimit } from '../src/file-preview-table';
import { readDocx } from '../electron/docx-preview';
import { createPreviewWheelZoom, previewTabPathHint, previewZoomAction, stepPreviewZoom, type FilePreviewTab } from '../src/file-preview-interaction';
import { createDocx, createZip, png } from './fixtures/docx-preview.mjs';

test('drop permission is read-only and confined to the active preview owner', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-drop-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const code = join(root, 'sample.c');
  await Promise.all([
    writeFile(code, 'int main(void) { return 0; }'),
    writeFile(join(root, '.env'), 'KEY=fixture'),
    writeFile(join(root, 'page.html'), '<p>not a file preview</p>'),
    writeFile(join(root, 'bad.docx'), 'not DOCX'),
  ]);
  const files = new FilePreviews(() => root);
  const open = (path: string) => files.acceptDrop(path, 'a', () => true);
  files.selectDropOwner('a');
  if (process.platform === 'win32') {
    const remote = await open('\\\\invalid.example\\share\\sample.c');
    assert.equal('reason' in remote && remote.reason, 'native');
  }
  for (const [path, reason] of [[root, 'regular'], ['sample.c', 'native'], [join(root, '.env'), 'sensitive'],
    [join(root, 'page.html'), 'unsupported'], [join(root, 'bad.docx'), 'unreadable']] as const) {
    const result = await open(path);
    assert.equal('reason' in result && result.reason, reason);
  }
  const grant = await open(code);
  assert.ok('id' in grant);
  assert.deepEqual(await open(code), grant);
  assert.equal((await files.resolve({ grantId: grant.id }, 'a')).dropped, true);
  await assert.rejects(files.resolve({ grantId: grant.id }), /Unknown file permission/);
  await assert.rejects(files.resolve({ grantId: grant.id }, 'b'), /Unknown file permission/);
  const picker = await files.grant(code);
  assert.notEqual(picker.id, grant.id);
  files.releaseDrops([grant.id]);
  await assert.rejects(files.resolve({ grantId: grant.id }, 'a'), /Unknown file permission/);
  assert.equal((await files.resolve({ grantId: picker.id })).path, picker.path);
  const grant2 = await open(code);
  assert.ok('id' in grant2);
  files.selectDropOwner('b');
  files.selectDropOwner('a');
  await assert.rejects(files.resolve({ grantId: grant2.id }, 'a'), /Unknown file permission/);
  const stale = await files.acceptDrop(code, 'a', () => false);
  assert.equal('reason' in stale && stale.reason, 'context');
});

test('preview zoom uses platform modifiers, bounded steps, and an exact reset', () => {
  const key = { key: '+', ctrlKey: true, metaKey: false, altKey: false, isComposing: false };
  assert.equal(previewZoomAction(key, false), 'in');
  assert.equal(previewZoomAction({ ...key, key: '=' }, false), 'in');
  assert.equal(previewZoomAction({ ...key, key: '-' }, false), 'out');
  assert.equal(previewZoomAction({ ...key, key: '0' }, false), 'reset');
  assert.equal(previewZoomAction({ ...key, altKey: true }, false), undefined);
  assert.equal(previewZoomAction({ ...key, isComposing: true }, false), undefined);
  assert.equal(previewZoomAction(key, true), undefined);
  assert.equal(previewZoomAction({ ...key, ctrlKey: false, metaKey: true }, true), 'in');
  assert.equal(stepPreviewZoom(100, 'in'), 110);
  assert.equal(stepPreviewZoom(110, 'in'), 125);
  assert.equal(stepPreviewZoom(125, 'out'), 110);
  assert.equal(stepPreviewZoom(80, 'out'), 80);
  assert.equal(stepPreviewZoom(200, 'in'), 200);
  assert.equal(stepPreviewZoom(200, 'reset'), 100);
});

test('preview wheel zoom consumes each Ctrl gesture but limits high-resolution steps', () => {
  let zoom = 100;
  const handleWheel = createPreviewWheelZoom(direction => { zoom = stepPreviewZoom(zoom, direction); });
  const wheel = (timeStamp: number, deltaY: number, overrides = {}) => {
    let prevented = false, stopped = false;
    handleWheel({ ctrlKey: true, altKey: false, metaKey: false, shiftKey: false, cancelable: true,
      defaultPrevented: false, timeStamp, deltaY, preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; }, ...overrides });
    return { prevented, stopped, zoom };
  };
  for (const overrides of [{ ctrlKey: false }, { altKey: true }, { metaKey: true }, { shiftKey: true },
    { cancelable: false }, { defaultPrevented: true }]) {
    assert.deepEqual(wheel(0, -1, overrides), { prevented: false, stopped: false, zoom: 100 });
  }
  for (const delta of [0, Infinity, NaN]) {
    assert.deepEqual(wheel(0, delta), { prevented: false, stopped: false, zoom: 100 });
  }
  assert.deepEqual(wheel(0, -.125), { prevented: true, stopped: true, zoom: 110 });
  for (let ms = 1; ms < 120; ms++) {
    assert.deepEqual(wheel(ms, -.125), { prevented: true, stopped: true, zoom: 110 });
  }
  assert.deepEqual(wheel(120, 500), { prevented: true, stopped: true, zoom: 100 });
  assert.equal(wheel(240, 500).zoom, 90);
  assert.equal(wheel(360, 500).zoom, 80);
  assert.deepEqual(wheel(480, 500), { prevented: true, stopped: true, zoom: 80 });
  for (let ms = 600; ms <= 1440; ms += 120) assert.equal(wheel(ms, -500).prevented, true);
  assert.deepEqual(wheel(1560, -500), { prevented: true, stopped: true, zoom: 200 });
});

test('same-name tabs use the shortest directory suffix that distinguishes them', () => {
  const tabs: FilePreviewTab[] = ['C:\\project\\client\\src\\example.c', 'C:\\project\\server\\src\\example.c',
    'C:\\project\\docs\\example.c', 'C:\\project\\example.txt'].map((path, index) => ({
    key: path, path, name: path.split('\\').at(-1)!, target: { grantId: String(index) },
  }));
  assert.deepEqual(tabs.map(tab => previewTabPathHint(tab, tabs)), ['client/src', 'server/src', 'docs', undefined]);
});

test('file chooser permissions do not grant arbitrary reference paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-boundary-'));
  const outside = await mkdtemp(join(tmpdir(), 'file-preview-selected-'));
  await writeFile(join(root, 'README.md'), '# Workspace');
  await writeFile(join(outside, 'selected.txt'), 'User-selected file');
  const files = new FilePreviews(id => { if (id !== 'runtime') throw new Error('Unknown worker'); return root; });
  const selected = await files.grant(join(outside, 'selected.txt'));
  assert.equal((await files.resolve({ grantId: selected.id })).path, selected.path);
  await assert.rejects(files.resolve({ runtimeId: 'runtime', path: join(outside, 'selected.txt') }), /outside/);
  await assert.rejects(files.resolve({ grantId: 'fake-permission' }), /Unknown file permission/);
  const referenced = await files.resolve({ runtimeId: 'runtime', path: './README.md' });
  assert.equal((await files.resolve({ grantId: referenced.id })).path, referenced.path);
  assert.equal(fileMode('README.md'), 'markdown');
  assert.equal(fileMode('index.html'), 'browser');
  assert.equal(fileMode('source.ts'), 'text');
  assert.equal(canOpenExternally('malware.exe'), false);
  assert.equal(canOpenExternally('command.ps1'), false);
  assert.equal(canOpenExternally('script.js'), false);
});

test('text preview supports Unicode but refuses binary, sensitive and oversized files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-text-'));
  await writeFile(join(root, 'README.md'), '# Hello\n\n你好');
  const markdown = await readPreview(join(root, 'README.md'));
  assert.equal(markdown.mode, 'markdown');
  assert.match(markdown.text, /你好/);
  await writeFile(join(root, 'unicode.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('你好', 'utf16le')]));
  assert.equal((await readPreview(join(root, 'unicode.txt'))).text, '你好');
  await writeFile(join(root, 'binary.txt'), Buffer.from([0, 1, 2]));
  await assert.rejects(readPreview(join(root, 'binary.txt')), /Binary/);
  await writeFile(join(root, '.env'), 'PRIVATE_VALUE=example');
  await assert.rejects(readPreview(join(root, '.env')), /Sensitive/);
  await writeFile(join(root, 'large.txt'), Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(readPreview(join(root, 'large.txt')), /1 MiB/);
});

test('audio labels use embedded front art, never publisher logos, links or damaged images', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-cover-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'clip.mp3');
  const art = (kind: number, bytes: Buffer) => {
    const data = Buffer.concat([Buffer.from('\0image/png\0'), Buffer.from([kind, 0]), bytes]);
    const header = Buffer.alloc(10);
    header.write('APIC');
    header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data]);
  };
  const preview = async (...pictures: Buffer[]) => {
    const frames = Buffer.concat(pictures);
    const header = Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, frames.length >> 7, frames.length & 127]);
    await writeFile(path, Buffer.concat([header, frames, Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(413)]));
    const file = await readPreview(path);
    assert.equal(file.mode, 'audio');
    return file.cover;
  };
  assert.equal(await preview(art(20, png), art(3, png)), `data:image/png;base64,${png.toString('base64')}`);
  assert.equal(await preview(art(20, png)), undefined);
  assert.equal(await preview(art(3, png.subarray(0, 20))), undefined);
  assert.equal(await preview(art(3, Buffer.from('https://example.invalid/cover.png'))), undefined);
  assert.equal(await preview(), undefined);
});

test('local media uses scoped grants and byte ranges, not whole-file IPC', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const extension of ['mp3', 'ogg', 'wav', 'flac', 'mp4', 'webm', 'mov']) {
    assert.ok(inlineFileExtensions.includes(extension));
    assert.equal(fileMode(`clip.${extension.toUpperCase()}`), ['mp4', 'webm', 'mov'].includes(extension) ? 'video' : 'audio');
    assert.ok(canOpenExternally(`clip.${extension}`));
  }
  const previews = new FilePreviews(() => root);
  const path = join(root, 'clip.mp3');
  await writeFile(path, '0123456789');
  const preview = await readPreview(path);
  assert.equal(preview.mode, 'audio');
  assert.ok(!('bytes' in preview) && !preview.text);
  const { id } = await previews.grant(path);
  const request = (grant: string, range: string) => previews.media(new Request(`dfsc-media://preview/${grant}`, { headers: { range } }), 'one');
  const part = await request(id, 'bytes=2-5');
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
  assert.equal(part.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await part.text(), '2345');
  assert.equal(await (await request(id, 'bytes=-3')).text(), '789');
  assert.equal((await request(id, 'bytes=10-')).status, 416);
  const other = join(root, 'file.txt');
  await writeFile(other, 'private');
  assert.equal((await request((await previews.grant(other)).id, 'bytes=0-')).status, 404);
  previews.selectDropOwner('one');
  const drop = await previews.acceptDrop(path, 'one', () => true);
  assert.ok('id' in drop);
  assert.equal(await (await request(drop.id, 'bytes=0-')).text(), '0123456789');
  previews.selectDropOwner('two');
  assert.equal((await request(drop.id, 'bytes=0-')).status, 404);
});

test('image formats are previewable without adding new external open permissions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-images-'));
  assert.equal(fileMode('logo.SVG'), 'image');
  assert.equal(fileMode('module.mjs'), 'text');
  assert.equal(canOpenExternally('module.mjs'), false);
  for (const extension of ['html', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'md', 'tsv']) assert.ok(inlineFileExtensions.includes(extension));
  for (const extension of ['exe', '*']) assert.ok(!inlineFileExtensions.includes(extension));
  const svg = '<?xml version="1.0" encoding="UTF-16"?><svg xmlns="http://www.w3.org/2000/svg"/>';
  const svgBytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg, 'utf16le')]);
  const svgPath = join(root, 'logo.SVG');
  await writeFile(svgPath, svgBytes);
  const vector = await readPreview(svgPath);
  assert.equal(vector.mode, 'image');
  assert.equal(vector.image, `data:image/svg+xml;base64,${svgBytes.toString('base64')}`);
  assert.equal(vector.text, svg);
  assert.equal(vector.language, 'xml');
  for (const [ext, mime, bytes] of [
    ['png', 'image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACAQAAAABazTCJAAAADElEQVQI12M4wHAAAAMEAYHFO6KpAAAAAElFTkSuQmCC', 'base64')],
    ['jpg', 'image/jpeg', Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64')],
    ['jpeg', 'image/jpeg', Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64')],
    ['webp', 'image/webp', Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAgA0JaQAA3AA/vuUAAA=', 'base64')],
    ['gif', 'image/gif', Buffer.from('R0lGODlhAgACAPAAAP///wAAACH5BAAAAAAALAAAAAACAAIAAAIChFEAOw==', 'base64')],
  ] as const) {
    const path = join(root, `image.${ext}`);
    await writeFile(path, bytes);
    const raster = await readPreview(path);
    assert.equal(raster.mode, 'image');
    assert.equal(raster.image, `data:${mime};base64,${bytes.toString('base64')}`);
    assert.equal(raster.text, undefined);
  }
  const incomplete = join(root, 'incomplete.png');
  await writeFile(incomplete, Buffer.from('89504e470d0a1a0a', 'hex'));
  await assert.rejects(readPreview(incomplete), /valid static image/);
  const animated = join(root, 'animated.gif');
  await writeFile(animated, Buffer.from('R0lGODlhAgACAPAAAP///wAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAACAoRRACH5BAAKAAAALAAAAAACAAIAgAAAAAAAAAIChFEAOw==', 'base64'));
  await assert.rejects(readPreview(animated), /valid static image/);
  const wrong = join(root, 'wrong.png');
  await writeFile(wrong, svg);
  await assert.rejects(readPreview(wrong), /do not match the image format/);
  const large = join(root, 'large.png');
  await writeFile(large, Buffer.alloc(10 * 1024 * 1024 + 1));
  await assert.rejects(readPreview(large), /10 MiB/);
});

test('PDF and table previews preserve granted content and enforce file limits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-docs-'));
  const pdf = join(root, 'report.PDF');
  const content = Buffer.from('%PDF-1.7\n%%EOF');
  assert.equal(fileMode(pdf), 'pdf');
  assert.ok(inlineFileExtensions.includes('pdf'));
  assert.ok(canOpenExternally(pdf));
  await writeFile(pdf, content);
  const preview = await readPreview(pdf);
  assert.equal(preview.mode, 'pdf');
  assert.deepEqual(Buffer.from(preview.bytes), content);
  await writeFile(pdf, '<html>Not a PDF</html>');
  await assert.rejects(readPreview(pdf), /match the PDF format/);
  await writeFile(pdf, Buffer.alloc(25 * 1024 * 1024 + 1));
  await assert.rejects(readPreview(pdf), /25 MiB/);
  const tsv = join(root, 'table.tsv');
  await writeFile(tsv, '值\t备注\n0001\t=1+1');
  const table = await readPreview(tsv);
  assert.equal(table.mode, 'table');
  assert.equal(table.format, 'TSV');
  assert.equal(table.text, '值\t备注\n0001\t=1+1');
});

test('DOCX is previewable and retains explicit external open; legacy DOC stays external', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-preview-docx-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'report.DOCX');
  assert.equal(fileMode(path), 'docx');
  assert.ok(inlineFileExtensions.includes('docx'));
  assert.ok(canOpenExternally(path));
  await writeFile(path, createDocx());
  const preview = await readPreview(path);
  assert.equal(preview.mode, 'docx');
  assert.ok(preview.document);
  assert.equal(preview.text, undefined);
  await writeFile(path, 'Not a Word package');
  assert.deepEqual(await readPreview(path), { path, name: 'report.DOCX', mode: 'docx', size: 18, reason: 'document' });
  const oversized = 16 * 1024 * 1024 + 1;
  await truncate(path, oversized);
  assert.deepEqual(await readPreview(path), { path, name: 'report.DOCX', mode: 'docx', size: oversized, reason: 'size' });
  const legacy = join(root, 'report.doc');
  assert.equal(fileMode(legacy), 'external');
  assert.equal(canOpenExternally(legacy), true);
  assert.ok(!inlineFileExtensions.includes('doc'));
  await assert.rejects(readPreview(legacy), /no inline preview/);
});

test('DOCX emits bounded reading content, inert link text and only embedded images', async () => {
  const { blocks, images } = await readDocx(createDocx());
  assert.deepEqual(blocks.map(item => item.kind), ['paragraph', 'paragraph', 'table', 'paragraph', 'paragraph', 'paragraph', 'paragraph']);
  const [title, paragraph, table, image, , hyperlink, remote] = blocks;
  assert.equal(title.kind, 'paragraph');
  assert.equal(title.heading, 1);
  assert.equal(paragraph.kind, 'paragraph');
  assert.ok(paragraph.content.some(part => part.kind === 'text' && part.bold && part.text === '重点内容加粗'));
  assert.equal(table.kind, 'table');
  assert.equal(table.rows[1].cells.length, 2);
  assert.equal(image.kind, 'paragraph');
  assert.equal(hyperlink.kind, 'paragraph');
  assert.equal(remote.kind, 'paragraph');
  assert.deepEqual(image.content, [{ kind: 'image', resource: 'image-1', alt: '内嵌插图' }]);
  assert.deepEqual(hyperlink.content, [{ kind: 'text', text: '只显示链接文字', bold: false, italic: false, underline: false }]);
  assert.deepEqual(remote.content, [{ kind: 'image', alt: '外部插图' }]);
  assert.deepEqual(Object.keys(images), ['image-1']);
  assert.match(images['image-1'], /^data:image\/svg\+xml;base64,/);
  const raster = await readDocx(createDocx({ imageExtension: 'png', drawingImage: png }));
  assert.equal(raster.images['image-1'], `data:image/png;base64,${png.toString('base64')}`);
  const spoofed = await readDocx(createDocx({ imageExtension: 'png' }));
  assert.deepEqual(spoofed.images, {});
  const excessiveDimensions = Buffer.from(png);
  excessiveDimensions.writeUInt32BE(8193, 16);
  assert.deepEqual((await readDocx(createDocx({ imageExtension: 'png', drawingImage: excessiveDimensions }))).images, {});
});

test('DOCX bounds decompressed XML and embedded assets without reading outside the package', async () => {
  await assert.rejects(readDocx(createDocx({ header: '<!DOCTYPE w:document>' })), /DOCTYPE/);
  await assert.rejects(readDocx(createDocx({ body: 'x'.repeat(2 * 1024 * 1024 + 1) })), /document unavailable/);
  await assert.rejects(readDocx(createZip([['word/document.xml', 'first'], ['word/document.xml', 'second']])), /Duplicate Office part/);
  await assert.rejects(readDocx(createZip([['word/document.xml', 'No Office document relationship']])), /Missing Word document/);
  const deep = '<w:sdt>'.repeat(71) + '</w:sdt>'.repeat(71);
  await assert.rejects(readDocx(createDocx({ body: deep })), /too complex/);
  const oversizedSvg = await readDocx(createDocx({ drawingImage: 'x'.repeat(1024 * 1024 + 1) }));
  assert.deepEqual(oversizedSvg.images, {});
});

test('delimited preview handles quotes, blank fields and multiline values without executing or coercing text', () => {
  assert.deepEqual(parsePreviewTable('\uFEFFid,name,notes\r\n001,"A, B","one\r\ntwo"\r\n002,"x""y",=1+2', 'CSV'), {
    records: [['id', 'name', 'notes'], ['001', 'A, B', 'one\r\ntwo'], ['002', 'x"y', '=1+2']],
    columns: 3, truncated: false,
  });
  assert.deepEqual(parsePreviewTable('code\tlabel\t\n0001\t"tab\tinside"\n', 'TSV'), {
    records: [['code', 'label', ''], ['0001', 'tab\tinside']], columns: 3, truncated: false,
  });
  assert.deepEqual(parsePreviewTable('', 'CSV'), { records: [], columns: 0, truncated: false });
  assert.throws(() => parsePreviewTable('a,"unclosed', 'CSV'));
  assert.equal(parsePreviewTable('a,b\n'.repeat(tableRowLimit), 'CSV').truncated, false);
  const tall = parsePreviewTable('a,b\n'.repeat(tableRowLimit + 4), 'CSV');
  assert.equal(tall.records.length, tableRowLimit);
  assert.equal(tall.truncated, true);
  const wide = parsePreviewTable('a,'.repeat(tableColumnLimit) + 'b', 'CSV');
  assert.equal(wide.records[0].length, tableColumnLimit);
  assert.equal(wide.truncated, true);
});

test('local HTML grants only declared assets, enforces request boundaries and refreshes its manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'local-page-preview-'));
  await mkdir(join(root, 'assets'));
  await writeFile(join(root, 'index.html'), '<link rel="stylesheet" href="assets/style.css"><script type="module" src="assets/main.js"></script><script src="credentials.js"></script><h1>Preview</h1>');
  await writeFile(join(root, 'assets/style.css'), 'body { background: url("./pixel.svg"); }');
  await writeFile(join(root, 'assets/pixel.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(join(root, 'assets/main.js'), 'import "./module.js";');
  await writeFile(join(root, 'assets/module.js'), 'document.title = "Local preview";');
  await writeFile(join(root, 'private.json'), '{"private":"not-granted"}');
  await writeFile(join(root, 'credentials.js'), 'const privateValue = "not-granted";');
  await writeFile(join(root, 'other.html'), '<h1>Not granted</h1>');
  const pages = new LocalPagePreview();
  try {
    const first = await pages.open(join(root, 'index.html'));
    const response = await fetch(first.url);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy')!, /connect-src 'self'/);
    assert.equal((await fetch(new URL('assets/style.css', first.url))).status, 200);
    assert.equal((await fetch(new URL('assets/pixel.svg', first.url))).status, 200);
    assert.equal((await fetch(new URL('assets/module.js', first.url))).status, 200);
    assert.equal((await fetch(new URL('private.json', first.url))).status, 404);
    assert.equal((await fetch(new URL('credentials.js', first.url))).status, 404, 'even explicitly declared sensitive assets stay unavailable');
    assert.equal((await fetch(new URL('other.html', first.url))).status, 404);
    assert.equal((await fetch(first.url, { method: 'POST' })).status, 403);
    assert.equal((await fetch(first.url, { headers: { Origin: 'https://example.com' } })).status, 403);
    await writeFile(join(root, 'index.html'), '<link href="/assets/style.css" rel="stylesheet"><style>body{background:url("/assets/pixel.svg")}</style><script type="module">import "/assets/main.js";</script><img srcset="/assets/pixel.svg 1x">');
    await writeFile(join(root, 'assets/main.js'), 'import "/assets/module.js";');
    await pages.open(join(root, 'index.html'));
    const token = new URL(first.url).pathname.split('/')[1];
    const transported = await (await fetch(first.url)).text();
    assert.match(transported, new RegExp(`/${token}/assets/style\\.css`));
    assert.match(transported, new RegExp(`/${token}/assets/main\\.js`));
    assert.match(transported, new RegExp(`/${token}/assets/pixel\\.svg`));
    assert.match(await (await fetch(new URL('assets/main.js', first.url))).text(), new RegExp(`/${token}/assets/module\\.js`));
    assert.equal((await fetch(new URL('assets/module.js', first.url))).status, 200);
    await writeFile(join(root, 'index.html'), '<h1>Updated</h1>');
    assert.equal((await pages.open(join(root, 'index.html'))).url, first.url);
    assert.equal((await fetch(new URL('assets/style.css', first.url))).status, 404);
  } finally { pages.dispose(); }
});

test('POSIX HTML preview keeps literal backslashes distinct from nested resource paths', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'local-page-posix-'));
  await mkdir(join(root, 'a'));
  const entry = join(root, 'preview\\entry.html');
  await writeFile(entry, '<script src="a%5Cb.js"></script><script src="a/b.js"></script>');
  await writeFile(join(root, 'a\\b.js'), 'window.asset = "literal-backslash";');
  await writeFile(join(root, 'a/b.js'), 'window.asset = "nested-directory";');
  await writeFile(join(root, 'unlisted.js'), 'window.asset = "not-granted";');
  const pages = new LocalPagePreview();
  try {
    const page = await pages.open(entry);
    assert.match(new URL(page.url).pathname, /preview%5Centry\.html$/);
    assert.equal((await fetch(page.url)).status, 200);
    const literal = await fetch(new URL('a%5Cb.js', page.url));
    const nested = await fetch(new URL('a/b.js', page.url));
    assert.equal(literal.status, 200); assert.equal(nested.status, 200);
    assert.match(await literal.text(), /literal-backslash/);
    assert.match(await nested.text(), /nested-directory/);
    assert.equal((await fetch(new URL('unlisted.js', page.url))).status, 404);
    // Refreshing the grant removes the literal asset without disturbing the nested one.
    await writeFile(entry, '<script src="a/b.js"></script>');
    await pages.open(entry);
    assert.equal((await fetch(new URL('a%5Cb.js', page.url))).status, 404);
    assert.match(await (await fetch(new URL('a/b.js', page.url))).text(), /nested-directory/);
  } finally { pages.dispose(); }
});
