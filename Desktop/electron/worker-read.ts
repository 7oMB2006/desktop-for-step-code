import { spawn } from 'node:child_process';
import type { DirectoryIdentity } from './external-connector-gateway';

// Search only the bytes already admitted by the same native reader. No regex,
// filesystem traversal, or second open between matching and extracting lines.
export function searchWorkerText(contents: string, query: unknown) {
  if (typeof query !== 'string' || !query.trim() || query.length > 128 || /[\0\r\n]/u.test(query))
    throw new Error('worker:scope');
  const matches: { line: number; text: string; clipped: boolean }[] = [];
  for (const [i, line] of contents.split(/\r\n?|\n/u).entries()) {
    const hit = line.indexOf(query);
    if (hit < 0) continue;
    if (matches.length === 20) return { matches, truncated: true };
    const start = Math.max(0, hit - 64);
    matches.push({ line: i + 1, text: line.slice(start, start + 256), clipped: start > 0 || line.length > 256 });
  }
  return { matches, truncated: false };
}

// Traverse only the caller's view (including handback projections). Each
// directory/file still goes through the same identity-checked reader.
export async function searchWorkerTree(root: string, query: string,
  read: (mode: 'list' | 'read', path: string) => Promise<string>, current: () => boolean, reserve = () => true) {
  searchWorkerText('', query);
  const queue = [root === '.' ? '' : root];
  const matches: { path: string; line: number; text: string; clipped: boolean }[] = [];
  let scanned = 0, skipped = 0, truncated = false, operations = 0;
  while (queue.length) {
    if (!current()) throw new Error('worker:revoked');
    if (++operations > 64 || !reserve()) { truncated = true; break; }
    const path = queue.shift()!;
    const directory = !path || path.endsWith('/');
    let text;
    try { text = await read(directory ? 'list' : 'read', path ? path.replace(/\/$/u, '') : '.'); }
    catch {
      if (operations === 1 || !current()) throw new Error('worker:scope');
      skipped++;
      continue;
    }
    if (!current()) throw new Error('worker:revoked');
    if (directory) {
      for (const child of text.split('\n')) {
        if (!child) continue;
        if (child === '...' || queue.length >= 512) { truncated = true; break; }
        if (!/^[^./\\][^/\\]*\/?$/u.test(child) || /^(node_modules|dist|build|target)\//iu.test(child)
          || path.length + child.length > 512) { skipped++; continue; }
        queue.push(path + child);
      }
    } else {
      scanned++;
      const found = searchWorkerText(text, query);
      truncated ||= found.truncated;
      for (const hit of found.matches) {
        if (matches.length >= 20) return { matches, scanned, skipped, truncated: true };
        matches.push({ path, ...hit });
      }
    }
  }
  return { matches, scanned, skipped, truncated: truncated || skipped > 0 };
}

export async function workerRead(helper: string, root: DirectoryIdentity, mode: 'list' | 'read' | 'snapshot', path: string,
  current: () => boolean, signal: AbortSignal) {
  const denied = () => new Error('worker:scope');
  if (process.platform !== 'win32' || !current() || signal.aborted || typeof path !== 'string'
    || !path || path.length > 4096 || path.includes('\0')) throw denied();
  const request = [root.path, root.dev, root.ino, mode, path].map(s => Buffer.from(s).toString('base64')).join('\n');
  const result = await new Promise<string>((resolve, reject) => {
    const child = spawn(helper, [], {
      windowsHide: true, timeout: 5000, signal, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
    });
    let failed = false, stdout = '';
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    child.stdout.on('data', chunk => {
      if (failed) return;
      stdout += chunk.toString('ascii');
      if (stdout.length > 128 * 1024) { failed = true; child.kill(); }
    });
    // Abort/error may arrive before the native handle has actually closed.
    child.once('close', code => {
      if (failed || code !== 0 || !stdout.endsWith('\n')) return reject(denied());
      resolve(Buffer.from(stdout.trim(), 'base64').toString('utf8'));
    });
    child.stdin.end(request + '\n');
  });
  if (!current() || signal.aborted) throw denied();
  return result;
}
