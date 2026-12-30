import { extname } from 'node:path';
import { object, packageFingerprint, PluginFileError } from './plugin-files.mjs';
import { localFrontendPermission, parseFrontendCapabilities } from '../src/plugin-frontend-capabilities.mjs';

const surfaces = new Set(['sidebar', 'window', 'floating']);
const pathPattern = /^frontend\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;
const selectedKeys = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const validAssetPath = value => typeof value === 'string' && value.length <= 256
  && !value.split('/').some(part => part.endsWith('.')) && pathPattern.test(value);
export const FRONTEND_HTML_LIMIT = 512 * 1024;
const manifestLimit = 64 * 1024;
const assetLimit = 12 * 1024 * 1024;
const totalLimit = 24 * 1024 * 1024;

const mime = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.webm': 'video/webm', '.mp4': 'video/mp4',
}));

const securityHeaders = {
  'Content-Security-Policy': [
    "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self'", "connect-src 'self'",
    "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'",
  ].join('; '),
  'Connection-Allowlist': '(response-origin); redirects=block; webrtc=block',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), display-capture=(), fullscreen=(), picture-in-picture=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-DNS-Prefetch-Control': 'off',
  'Cache-Control': 'no-store',
};

export function parseFrontends(value) {
  const invalid = () => { throw new PluginFileError('invalid-presentation'); };
  if (!Array.isArray(value) || !value.length || value.length > 8) invalid();
  const ids = new Set();
  return value.map(view => {
    if (!selectedKeys(view, ['id', 'title', 'entry', 'surfaces', 'floating', 'host'])) invalid();
    const { id, title, entry, surfaces: wanted, floating, host } = view;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(id)
      || id.length > 64 || ids.has(id)
      || typeof title !== 'string' || !title.trim() || title.length > 96
      || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(title)
      || !validAssetPath(entry) || !entry.endsWith('.html')
      || !Array.isArray(wanted) || !wanted.length || wanted.length > surfaces.size
      || new Set(wanted).size !== wanted.length || wanted.some(surface => !surfaces.has(surface))
      || wanted.includes('floating') !== (floating !== undefined)) invalid();
    ids.add(id);
    const declared = host === undefined ? undefined : parseFrontendCapabilities(host);
    if (declared?.permissions.includes('appearance.background.apply')) invalid();
    if (host !== undefined && !declared) invalid();
    const follows = declared?.permissions.some(p => p === 'agent.follow' || p === 'agent.sessions');
    if (declared && (floating || follows) && (declared.storage || declared.bindings
      || declared.permissions.some(p => !localFrontendPermission(p) && p !== 'frontend.open'
        && (p !== 'agent.activity' || follows)))) invalid();
    if (floating === undefined) return { id, title: title.trim(), entry, surfaces: [...wanted],
      ...(declared && { host: declared }) };
    if (!selectedKeys(floating, ['width', 'height', 'movable', 'alwaysOnTop', 'shaped'])
      || ![floating.width, floating.height].every(size => Number.isInteger(size) && size >= 64 && size <= 512)
      || ['movable', 'alwaysOnTop', 'shaped'].some(key => floating[key] !== undefined && typeof floating[key] !== 'boolean')) invalid();
    return { id, title: title.trim(), entry, surfaces: [...wanted], ...(declared && { host: declared }), floating: {
      width: floating.width, height: floating.height,
      movable: floating.movable === true, alwaysOnTop: floating.alwaysOnTop === true, shaped: floating.shaped === true,
    } };
  });
}

export async function readFrontendPackage(root, fingerprint, id) {
  const assets = new Map();
  let bytes = 0, declaration;
  // Launch permissions and the bytes served to Chromium come from the same verified hash pass.
  const actual = await packageFingerprint(root, (path, data) => {
    if (path === 'dfsc.plugin.json') {
      if (data.length > manifestLimit) throw new PluginFileError('too-large');
      declaration = data;
      return;
    }
    if (!validAssetPath(path)) return;
    const extension = extname(path).toLowerCase(), contentType = mime.get(extension);
    if (!contentType) return;
    if (assets.size >= 512 || data.length > (extension === '.html' ? FRONTEND_HTML_LIMIT : assetLimit)
      || (bytes += data.length) > totalLimit) throw new PluginFileError('too-large');
    assets.set(path, { data, contentType });
  });
  if (actual !== fingerprint) throw new PluginFileError('stale');
  if (!declaration) throw new PluginFileError('not-found');
  let manifest;
  try { manifest = JSON.parse(declaration.toString('utf8')); }
  catch { throw new PluginFileError('invalid-presentation'); }
  if (!object(manifest) || manifest.schemaVersion !== 1) throw new PluginFileError('invalid-presentation');
  const entry = manifest.frontends === undefined ? undefined : parseFrontends(manifest.frontends).find(candidate => candidate.id === id);
  if (!entry || !assets.get(entry.entry)?.contentType.startsWith('text/html')) throw new PluginFileError('not-found');
  return { entry, assets };
}

export function frontendAssetPath(address, host) {
  try {
    const url = new URL(address);
    const path = decodeURIComponent(url.pathname.slice(1));
    if (url.protocol === 'dfsc-frontend:' && url.host === host && !url.username && !url.password
      && validAssetPath(path)) return path;
  } catch { /* A malformed request is not an asset. */ }
}

export function frontendAssetResponse(request, { data, contentType }) {
  const headers = new Headers({ ...securityHeaders, 'Content-Type': contentType, 'Accept-Ranges': 'bytes' });
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers });
  const requested = request.headers.get('Range');
  if (requested) {
    const range = /^bytes=(\d{0,10})-(\d{0,10})$/u.exec(requested);
    const start = range?.[1] ? Number(range[1]) : Math.max(0, data.length - Number(range?.[2]));
    const end = range?.[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
    if (!range || !(range[1] || range[2]) || start >= data.length || end < start) {
      headers.set('Content-Range', `bytes */${data.length}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set('Content-Range', `bytes ${start}-${end}/${data.length}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(request.method === 'HEAD' ? null : Uint8Array.from(data.subarray(start, end + 1)),
      { status: 206, headers });
  }
  headers.set('Content-Length', String(data.length));
  return new Response(request.method === 'HEAD' ? null : Uint8Array.from(data), { headers });
}
