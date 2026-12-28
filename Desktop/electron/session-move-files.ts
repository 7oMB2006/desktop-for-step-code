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
async function finishRecord(root: string, record: Journal, committed: boolean) {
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
}

async function finish(root: string, records: Journal[], committed: boolean, replaced = records.length) {
  for (const [i, record] of records.entries()) await finishRecord(root, record, committed || i >= replaced);
  await unlink(journalPath(root));
}

export async function recoverSessionMove(root: string, redirects: Record<string, string> | undefined) {
  const pending = await readFile(journalPath(root), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (pending === undefined) return;
  const journal: Journal | Journal[] = JSON.parse(pending);
  const records = Array.isArray(journal) ? journal : [journal];
  await finish(root, records, records.every(record => redirects?.[record.sessionId] === record.destination));
}

export async function prepareSessionMove(root: string, moves: Move | Move[],
  stage: (input: Move & { token: string }) => Promise<Stage | { error: string } | null>) {
  const records: Journal[] = [];
  const journal = journalPath(root);
  let published = false, replaced = 0;
  try {
    for (const move of Array.isArray(moves) ? moves : [moves]) {
      const token = randomUUID();
      const result = await stage({ ...move, token });
      if (!result) continue;
      if ('error' in result) throw new Error(result.error);
      const staged = `${move.file}.${token}`;
      const record = { ...move, ...result, token, length: 0 };
      records.push(record);
      const prior = await readFile(move.file);
      const next = await readFile(staged);
      if (digest(prior) !== result.original || digest(next) !== result.moved) throw new Error('attachment-conflict');
      record.length = next.length;
      await writeFile(`${staged}.bak`, prior, { flag: 'wx', mode: 0o600, flush: true });
    }
    if (!records.length) return;
    // A workspace changes all its redirects in one preference write. Make
    // every preimage recoverable before replacing the first transcript.
    await writeFile(journal, JSON.stringify(records.length === 1 ? records[0] : records), { flag: 'wx', mode: 0o600, flush: true });
    published = true;
    for (const { file, token, original, moved } of records) {
      const staged = `${file}.${token}`;
      if (digest(await readFile(staged)) !== moved || digest(await readFile(file)) !== original)
        throw new Error('attachment-conflict');
      await rename(staged, file);
      replaced++;
    }
    return (committed: boolean) => finish(root, records, committed);
  } catch (error) {
    if (published) {
      try { await finish(root, records, false, replaced); }
      catch { throw new Error('attachment-recovery'); }
    } else {
      for (const { file, token } of records) {
        await remove(`${file}.${token}.bak`);
        await remove(`${file}.${token}`);
      }
    }
    if ((error as NodeJS.ErrnoException).code) throw new Error('attachment-storage');
    throw error;
  }
}
