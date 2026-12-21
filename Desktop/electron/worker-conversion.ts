import { link, lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { directoryIdentity } from './external-connector-gateway';

export type WorkerCopy = { id: string; time: number; turns: { request: string; reply: string; model: string }[];
  publishing?: true; fence(): Promise<void> };

// A new independent history, never a workspace grant or a runtime prompt. The
// journal owns the destination id before publication, including across crashes.
export async function writeWorkerCopy(root: string, independent: string, copy: WorkerCopy, ready: () => boolean) {
  const { id, time, turns } = copy;
  if (!/^[a-f0-9-]{36}$/u.test(id) || !turns.length || !ready()) throw Error('worker:stale');
  const cwd = join(independent, id);
  for (const dir of [root, independent, cwd]) {
    if (!copy.publishing) await mkdir(dir, { recursive: true });
    await directoryIdentity(dir);
  }
  const timestamp = new Date(time).toISOString();
  const values: object[] = [{ type: 'session', version: 3, id, cwd, timestamp }];
  for (const { request, reply, model } of turns) {
    for (const role of ['user', 'assistant']) {
      const n = values.length;
      const text = role === 'user' ? `[External worker request]\n${request}` : reply;
      values.push({ type: 'message', id: `m${n}`, parentId: n === 1 ? null : `m${n - 1}`, timestamp,
        message: { role, content: [{ type: 'text', text }], timestamp: time,
          ...(role === 'assistant' && { model, provider: 'step', api: 'openai-completions', stopReason: 'stop',
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) } });
    }
  }
  values.push({ type: 'session_info', id: 'title', parentId: `m${values.length - 1}`, timestamp,
    name: `DFSC · ${turns[0].request.replace(/\s+/gu, ' ').slice(0, 60)}` });
  const bytes = Buffer.from(values.map(value => JSON.stringify(value)).join('\n') + '\n');
  const target = join(root, `${id}.jsonl`);
  const exists = async () => {
    const stat = await lstat(target).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!stat) return false;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < bytes.length || stat.size > 32 * 1024 * 1024
      || !(await readFile(target)).subarray(0, bytes.length).equals(bytes)) throw Error('worker:unconfirmed');
    return true;
  };
  const temp = join(root, `.${id}.worker.partial`);
  const staged = await lstat(temp).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (await exists()) {
    if (!copy.publishing) throw Error('worker:unconfirmed');
    if (staged) {
      const published = await lstat(target);
      if (!staged.isFile() || staged.dev !== published.dev || staged.ino !== published.ino) throw Error('worker:unconfirmed');
      await unlink(temp);
    }
    return;
  }
  // Once publication was attempted, absence may mean a user deletion. Never
  // recreate a missing destination on the strength of the worker ledger alone.
  if (copy.publishing) throw Error('worker:unconfirmed');
  if (staged && (!staged.isFile() || staged.isSymbolicLink() || staged.nlink !== 1 || staged.size > bytes.length
    || !(await readFile(temp)).equals(bytes.subarray(0, staged.size)))) throw Error('worker:unconfirmed');
  const file = await open(temp, staged ? 'r+' : 'wx', 0o600);
  try {
    if (staged && (await file.stat()).ino !== staged.ino) throw Error('worker:unconfirmed');
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
  if (!ready()) throw Error('worker:stale');
  await copy.fence();
  if (!ready()) throw Error('worker:stale');
  await link(temp, target);
  await unlink(temp);
  if (!await exists()) throw Error('worker:unconfirmed');
}
