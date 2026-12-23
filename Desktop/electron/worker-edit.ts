import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createPatch } from 'diff';
import type { DirectoryIdentity } from './external-connector-gateway';
import { workerRead } from './worker-read';

export type WorkerEdit = { path: string; identity: string; before: string; after: string; additional?: WorkerEdit[] };
const denied = () => new Error('worker:scope');
export const editDigest = (edit: WorkerEdit): string => createHash('sha256')
  .update(JSON.stringify([edit.path, edit.identity, edit.before, edit.after,
    ...(edit.additional?.map(e => editDigest(e)) ?? [])])).digest('hex');
export function editFiles(edit: WorkerEdit) {
  const { additional = [], ...first } = edit;
  const files = [first, ...additional];
  if (files.length > 8 || additional.some(e => e.additional) || JSON.stringify(edit).length > 96000
    || new Set(files.map(e => e.path.toLowerCase())).size !== files.length) throw denied();
  return files;
}
export function editPatches(edit: WorkerEdit) {
  const patches = editFiles(edit).map(e => ({ path: e.path, patch: editPatch(e) }));
  if (patches.length > 1 && Buffer.byteLength(JSON.stringify(patches)) > 64000) throw denied();
  return patches;
}
export const textDigest = (text: string) => createHash('sha256').update(text).digest('hex');

function validPath(path: string) {
  return typeof path === 'string' && path.length <= 512 && /^[a-z0-9_][a-z0-9_. /-]*\.(?:[cm]?js|[cm]?ts|tsx|jsx|css|json|md|txt|py|ya?ml)$/iu.test(path)
    && path.split('/').every(part => !!part && !/^[. ]|[. ]$|^node_modules$/iu.test(part));
}
function validText(value: string) {
  return typeof value === 'string' && !/[\p{Cf}\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/u.test(value)
    && Buffer.byteLength(value) <= 32768 && value.split('\n').length <= 2000;
}
export function editPatch(edit: WorkerEdit) {
  if (!validPath(edit.path) || !/^\d+(?::\d+){6}$/u.test(edit.identity)
    || !validText(edit.before) || !validText(edit.after) || !edit.after.trim()
    || JSON.stringify(edit).length > 96000
    || edit.before.replaceAll('\r\n', '\n') === edit.after.replaceAll('\r\n', '\n')) throw denied();
  const patch = createPatch(edit.path, edit.before, edit.after, '', '', { context: 3 });
  if (patch.split('\n').some(line => line.length > 12000)) throw denied();
  return patch;
}

export async function proposeWorkerEdit(reader: string, directory: DirectoryIdentity, path: string,
  find: string, replacement: string, current: () => boolean, signal: AbortSignal,
  projected?: import('./worker-projection').ProjectedReader): Promise<WorkerEdit> {
  if (!validPath(path) || !validText(find) || !validText(replacement) || !find.trim()
    || find.length > 4096 || replacement.length > 4096) throw denied();
  const visible = await projected?.('read', path);
  const snapshot = await workerRead(reader, directory, 'snapshot', path, current, signal);
  const split = snapshot.indexOf('\n');
  const before = snapshot.slice(split + 1);
  if (projected && before !== visible) throw denied();
  const index = before.indexOf(find);
  if (split < 1 || index < 0 || index !== before.lastIndexOf(find)) throw denied();
  const edit = { path, identity: snapshot.slice(0, split), before,
    after: before.slice(0, index) + replacement + before.slice(index + find.length) };
  editPatch(edit);
  return edit;
}

// The native helper holds the verified file exclusively while awaiting the
// final permission check. Only a post-flush readback can confirm success.
export async function applyWorkerEdit(helper: string, root: DirectoryIdentity, edit: WorkerEdit,
  current: () => boolean): Promise<'applied' | 'stale' | 'unknown'> {
  if (edit.additional) throw denied();
  editPatch(edit);
  if (process.platform !== 'win32' || !current()) return 'stale';
  return new Promise(resolve => {
    const child = spawn(helper, [], { windowsHide: true, timeout: 10000, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR } });
    let issued = false, confirmed = false, failed = false;
    child.once('error', () => { failed = true; });
    child.stdin.once('error', () => { failed = true; });
    createInterface({ input: child.stdout }).on('line', line => {
      if (!issued && !failed && line === 'READY') {
        try {
          if (current()) {
            issued = true;
            child.stdin.end('APPLY\n');
            return;
          }
        } catch { /* A lost authority check is a refusal. */ }
        failed = true;
        child.stdin.end();
      } else if (issued && line === Buffer.from('applied').toString('base64')) confirmed = true;
      else { failed = true; child.stdin.end(); }
    });
    child.once('close', code => resolve(!issued ? 'stale' : !failed && code === 0 && confirmed ? 'applied' : 'unknown'));
    const fields = [root.path, root.dev, root.ino, 'edit', edit.path, edit.identity, edit.before, edit.after];
    child.stdin.write(fields.map(field => Buffer.from(field).toString('base64')).join('\n') + '\n');
  });
}
