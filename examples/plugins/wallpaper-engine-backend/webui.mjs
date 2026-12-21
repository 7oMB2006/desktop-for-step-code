import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createWriteStream } from 'node:fs';
import { readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { scanWallpaperLibrary } from './library.mjs';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
if (!process.send || !process.argv.includes('--dfsc-managed') || !Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error('Wallpaper library requires a DFSC-managed launch');
const endpoint = `127.0.0.1:${port}`;
const origin = `http://${endpoint}`;
const init = await new Promise(resolve => process.once('message', resolve));
if (init?.type !== 'dfsc-webui-init' || !init.backgroundOffers || !init.key) throw new Error('Host does not support background offers');
const proof = (...fields) => createHmac('sha256', Buffer.from(init.key, 'base64url'))
  .update(JSON.stringify(fields)).digest('base64url');
const equal = (a, b) => typeof a === 'string' && /^[\w-]{43}$/u.test(a) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const token = () => randomBytes(32).toString('base64url');
const tickets = new Map(), sessions = new Set(), nonces = new Map();
const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/gallery.mjs', 'gallery.mjs', 'text/javascript; charset=utf-8'],
  ['/dfsc-frontend.mjs', 'dfsc-frontend.mjs', 'text/javascript; charset=utf-8'],
  ['/gallery.css', 'gallery.css', 'text/css; charset=utf-8'],
].map(async ([url, file, mime]) => [url, { mime, bytes: await readFile(new URL(`../page/${file}`, import.meta.url)) }])));
const formats = new Map([['image/png', 'png'], ['image/jpeg', 'jpeg'], ['video/mp4', 'mp4']]);
const headers = {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
};
const send = (res, status, value) => {
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
};
const body = async req => {
  let data = '';
  for await (const chunk of req) {
    data += chunk.toString('utf8');
    if (data.length > 1024) throw new Error('Invalid request');
  }
  return JSON.parse(data);
};
const live = (map, lifetime) => {
  const now = Date.now();
  for (const [key, time] of map) if (now - time > lifetime) map.delete(key);
};
let catalog;
let scan;
let busy = false;
let offer;
let previews = 0;
let stopping = false;
async function discard() {
  const current = offer;
  if (!current) return;
  offer = undefined;
  clearTimeout(current.timer);
  await unlink(current.path).catch(() => {});
}
const server = createServer({ requestTimeout: 15_000, maxHeaderSize: 8192 }, (req, res) => {
  void handle(req, res).catch(() => {
    if (res.headersSent) res.destroy();
    else send(res, 400, { error: 'Request failed' });
  });
});
async function handle(req, res) {
  if (stopping || req.headers.host !== endpoint || req.headers.origin && req.headers.origin !== origin)
    return send(res, 403, { error: 'Access denied' });
  const { url, method } = req;
  if (method === 'POST' && url === '/.well-known/dfsc-webui/issue') {
    const { nonce, at, proof: signature } = await body(req);
    live(tickets, 15_000);
    live(nonces, 15_000);
    if (!equal(nonce, nonce) || !Number.isSafeInteger(at) || Math.abs(Date.now() - at) > 5000
      || !equal(signature, proof('local-ticket-v1', 'issue', init.instance, port, nonce, at))
      || nonces.has(nonce) || nonces.size >= 64)
      return send(res, 403, { error: 'Access denied' });
    nonces.set(nonce, Date.now());
    const ticket = token();
    tickets.set(ticket, Date.now());
    return send(res, 200, { ticket, proof: proof('local-ticket-v1', 'issued', nonce, ticket) });
  }
  if (method === 'GET' && assets.has(url)) {
    const { mime, bytes } = assets.get(url);
    res.writeHead(200, { ...headers, 'Content-Type': mime });
    return res.end(bytes);
  }
  if (method === 'POST' && url === '/api/session') {
    const { ticket } = await body(req);
    live(tickets, 15_000);
    if (!tickets.delete(ticket)) return send(res, 403, { error: 'Access denied' });
    const session = token();
    if (sessions.size >= 8) sessions.delete(sessions.values().next().value);
    sessions.add(session);
    return send(res, 200, { session });
  }
  if (!sessions.has(req.headers['x-wallpaper-session'])) return send(res, 403, { error: 'Access denied' });
  if (method === 'GET' && url === '/api/catalog') {
    scan ??= scanWallpaperLibrary().then(value => { catalog = value; return value; }).finally(() => { scan = undefined; });
    const { status, items, truncated } = await scan;
    return send(res, 200, { status, items, truncated });
  }
  const preview = method === 'GET' && /^\/api\/preview\/([a-f0-9]{64})$/u.exec(url);
  if (preview) {
    if (previews >= 8) return send(res, 429, { error: 'Try again' });
    previews++;
    try {
      const asset = await catalog?.openAsset(preview[1], 'preview');
      if (!asset) return send(res, 404, { error: 'Preview unavailable' });
      res.writeHead(200, { ...headers, 'Content-Type': asset.mime, 'Content-Length': asset.byteLength });
      await pipeline(asset.handle.createReadStream(), res);
    } finally { previews--; }
    return;
  }
  if (method === 'POST' && url === '/api/offer') {
    if (busy || offer) return send(res, 409, { error: 'Finish the current background request first' });
    busy = true;
    try {
      const { id } = await body(req);
      const item = catalog?.items.find(item => item.id === id);
      const asset = item && await catalog.openAsset(id, 'background');
      const format = asset && formats.get(asset.mime);
      if (!asset || !format || asset.byteLength > 256 * 1024 * 1024) {
        await asset?.handle.close();
        return send(res, 422, { error: 'Background unavailable or exceeds 256 MiB' });
      }
      const idOffer = randomUUID();
      const path = join(init.backgroundOffers, `${idOffer}.${format}`);
      const partial = `${path}.tmp`;
      try {
        await pipeline(asset.handle.createReadStream({ start: 0, end: asset.byteLength - 1 }),
          createWriteStream(partial, { flags: 'wx', mode: 0o600 }), { signal: AbortSignal.timeout(30_000) });
        if (stopping) throw new Error('Service stopped');
        await rename(partial, path);
      } finally { await unlink(partial).catch(() => {}); }
      offer = { id: idOffer, path, session: req.headers['x-wallpaper-session'],
        timer: setTimeout(() => { void discard(); }, 120_000) };
      return send(res, 200, { operation: 'apply', offer: idOffer, format,
        title: item.title.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 100) || 'Wallpaper' });
    } finally { busy = false; }
  }
  if (method === 'DELETE' && offer && url === `/api/offer/${offer.id}` && offer.session === req.headers['x-wallpaper-session']) {
    await discard();
    return send(res, 200, {});
  }
  return send(res, 404, { error: 'Not found' });
}
process.on('disconnect', () => {
  stopping = true;
  server.closeAllConnections();
  server.close();
  void discard().finally(() => { process.exitCode = 0; });
});
server.on('error', error => {
  process.send?.({ type: error.code === 'EADDRINUSE' ? 'dfsc-webui-port-in-use' : 'dfsc-webui-error' }, () => process.disconnect());
});
server.listen(port, '127.0.0.1', () => process.send({ type: 'dfsc-webui-ready', port }));
