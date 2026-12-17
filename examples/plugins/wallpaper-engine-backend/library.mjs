import { createHash } from 'node:crypto';
import { opendir } from 'node:fs/promises';
import { extname } from 'node:path';
import {
  containedDirectory, openContainedFile, pathKey, readContainedText, readPrefix, relativeParts, sameFile,
} from './local-files.mjs';
import { normalizeWallpaperProperties } from './properties.mjs';
import { discoverWallpaperRoots } from './steam.mjs';

const maxMetadataBytes = 256 * 1024;
const maxImageBytes = 12 * 1024 * 1024;
const maxVideoBytes = 256 * 1024 * 1024;
const maxDirectoryEntries = 4096;
const maxItems = 4096;
const staticMimes = new Set(['image/png', 'image/jpeg']);
const previewMimes = new Set([...staticMimes, 'image/gif', 'image/webp']);
const fileMimes = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.mp4', 'video/mp4'],
]);
const types = new Set(['scene', 'web', 'video', 'application']);
const ext = value => typeof value === 'string' ? extname(value).toLowerCase() : '';
const mimeOf = value => fileMimes.get(ext(value));

function looksLike(bytes, mime) {
  switch (mime) {
    case 'image/jpeg': return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    case 'image/png': return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'image/gif': return ['GIF87a', 'GIF89a'].includes(bytes.toString('latin1', 0, 6));
    case 'image/webp': return bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
    case 'video/mp4': return bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp';
    default: return false;
  }
}

async function openMedia(root, relative, mime) {
  const file = await openContainedFile(root, relative, mime === 'video/mp4' ? maxVideoBytes : maxImageBytes);
  if (!file) return null;
  try {
    const header = await readPrefix(file.handle, Math.min(12, file.stat.size));
    if (looksLike(header, mime) && sameFile(file.stat, await file.handle.stat())) return file;
  } catch {
    // Treat unreadable media like an unavailable asset.
  }
  await file.handle.close();
  return null;
}

async function inspectMedia(root, relative, mime) {
  if (!mime) return null;
  const file = await openMedia(root, relative, mime);
  if (!file) return null;
  await file.handle.close();
  return { relative, mime, stat: file.stat };
}

function classify(manifest) {
  const type = typeof manifest.type === 'string' ? manifest.type.toLowerCase() : '';
  if (types.has(type)) return type;
  if (type === 'image' || type === 'static') return 'image';
  if (type) return 'unknown';
  const extension = ext(manifest.file);
  if (staticMimes.has(mimeOf(manifest.file))) return 'image';
  if (extension === '.mp4') return 'video';
  if (extension === '.pkg') return 'scene';
  if (extension === '.html' || extension === '.htm') return 'web';
  return 'unknown';
}

function label(value, fallback) {
  const cleaned = (typeof value === 'string' ? value : '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  return (cleaned || fallback).slice(0, 200);
}

async function inspectProject(root, folder, includeVideo) {
  const directory = await containedDirectory(root.path, folder);
  if (!directory) return null;
  let manifest, manifestRevision;
  try {
    const text = await readContainedText(directory, 'project.json', maxMetadataBytes);
    if (!text) return null;
    manifest = JSON.parse(text);
    manifestRevision = createHash('sha256').update(text).digest('hex');
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return null;
  } catch {
    return null;
  }
  const kind = classify(manifest);
  const previewMime = mimeOf(manifest.preview);
  const preview = previewMimes.has(previewMime) ? await inspectMedia(directory, manifest.preview, previewMime) : null;
  const entryMime = mimeOf(manifest.file);
  const canUseEntry = (includeVideo && kind === 'video' && entryMime === 'video/mp4')
    || (kind === 'image' && staticMimes.has(entryMime));
  const entry = canUseEntry ? await inspectMedia(directory, manifest.file, entryMime) : null;
  const cover = preview && staticMimes.has(preview.mime) ? preview : null;
  const background = entry ?? cover;
  const id = createHash('sha256').update(`${root.source}\0${pathKey(directory)}`).digest('hex');
  return {
    item: {
      id,
      title: label(manifest.title, `Untitled ${root.source} wallpaper`),
      source: root.source,
      kind,
      preview: preview ? { mime: preview.mime } : null,
      background: background ? {
        mode: entry ? (kind === 'video' ? 'video' : 'image') : 'cover',
        mime: background.mime,
      } : null,
    },
    directory,
    manifestRevision,
    preview,
    background,
    properties: kind === 'web' ? normalizeWallpaperProperties(manifest.general?.properties) : [],
  };
}

/**
 * Read-only catalog snapshot. Only trusted Node-side code may call openAsset.
 * The caller owns and must close each returned handle. IDs are not authorization.
 */
export async function scanWallpaperLibrary({ steamRoot, includeVideo = true } = {}) {
  const { status, roots } = await discoverWallpaperRoots(steamRoot);
  const records = new Map();
  let truncated = false;
  let unreadableRoots = 0;
  for (const root of roots) {
    let seen = 0;
    try {
      for await (const entry of await opendir(root.path)) {
        if (++seen > maxDirectoryEntries || records.size >= maxItems) {
          truncated = true;
          break;
        }
        if (!entry.isDirectory() || !relativeParts(entry.name)
          || (root.source === 'workshop' && !/^\d+$/.test(entry.name))) continue;
        const record = await inspectProject(root, entry.name, includeVideo);
        if (record) records.set(record.item.id, record);
      }
    } catch {
      unreadableRoots++;
    }
    if (records.size >= maxItems) {
      truncated = true;
      break;
    }
  }
  const items = [...records.values()].map(({ item }) => item)
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));

  return {
    status,
    items,
    truncated,
    unreadableRoots,
    matchesManifest(id, revision) {
      return records.get(id)?.manifestRevision === revision;
    },
    getPropertySchema(id) {
      const project = typeof id === 'string' ? records.get(id) : undefined;
      return project ? structuredClone(project.properties) : null;
    },
    async openAsset(id, role) {
      if (typeof id !== 'string' || (role !== 'preview' && role !== 'background')) return null;
      const record = records.get(id);
      const asset = record?.[role];
      if (!asset) return null;
      const file = await openMedia(record.directory, asset.relative, asset.mime);
      if (!file) return null;
      if (sameFile(file.stat, asset.stat)) return {
        mime: asset.mime, byteLength: file.stat.size, handle: file.handle, identity: file.stat,
      };
      await file.handle.close();
      return null;
    },
  };
}
