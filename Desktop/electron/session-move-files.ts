import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { managedSessionFile } from './session-deletion';

type Stage = { original: string; moved: string };
type Move = { file: string; sessionId: string; cwd: string; destination: string };
type Journal = Move & Stage & { token: string; length: number };
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const journalPath = (root: string) => join(root, 'session-move.pending');
const remove = (path: string) => unlink(path).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});

// Preferences are the commit point. Keep an exact preimage until the new
// transport has passed its startup checks and the redirect is durable.
async function finish(root: string, record: Journal, committed: boolean) {
  const { file, token, original, moved, length } = record;
  if (!/^[a-f0-9-]{36}$/.test(token) || await managedSessionFile(join(root, 'sessions'), file) !== file)
    throw new Error('attachment-scope');
  const staged = `${file}.${token}`, backup = `${staged}.bak`;
  if (!committed) {
    const current = await readFile(file);
    if (digest(current) !== original) {
      if (digest(current.subarray(0, length)) !== moved || !(await lstat(backup)).isFile())
        throw new Error('attachment-conflict');
      const prior = await readFile(backup);
      if (digest(prior) !== original) throw new Error('attachment-conflict');
      // A newly opened transport may have appended model selection metadata.
      const tail = current.subarray(length);
      if (tail.length && !tail.toString().split('\n').filter(Boolean).every(line =>
        ['model_change', 'thinking_level_change'].includes(JSON.parse(line).type)))
        throw new Error('attachment-conflict');
      await rename(backup, file);
    }
  }
  await remove(staged);
  await remove(backup);
  await unlink(journalPath(root));
}

export async function recoverSessionMove(root: string, redirects: Record<string, string> | undefined) {
  const pending = await readFile(journalPath(root), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (pending === undefined) return;
  const record: Journal = JSON.parse(pending);
  await finish(root, record, redirects?.[record.sessionId] === record.destination);
}

export async function prepareSessionMove(root: string, move: Move,
  stage: (input: Move & { token: string }) => Promise<Stage | { error: string } | null>) {
  const token = randomUUID();
  const result = await stage({ ...move, token });
  if (!result) return;
  if ('error' in result) throw new Error(result.error);
  const staged = `${move.file}.${token}`, backup = `${staged}.bak`;
  const journal = journalPath(root);
  let published = false;
  try {
    const prior = await readFile(move.file);
    const next = await readFile(staged);
    if (digest(prior) !== result.original || digest(next) !== result.moved) throw new Error('attachment-conflict');
    const record: Journal = { ...move, ...result, token, length: next.length };
    await writeFile(backup, prior, { flag: 'wx', mode: 0o600, flush: true });
    await writeFile(journal, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true });
    published = true;
    if (digest(await readFile(move.file)) !== result.original) throw new Error('attachment-conflict');
    await rename(staged, move.file);
    return (committed: boolean) => finish(root, record, committed);
  } catch (error) {
    if (published) await unlink(journal);
    await remove(backup);
    await remove(staged);
    if ((error as NodeJS.ErrnoException).code) throw new Error('attachment-storage');
    throw error;
  }
}
