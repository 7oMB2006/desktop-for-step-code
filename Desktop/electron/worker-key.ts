import { execFile } from 'node:child_process';
import type { WorkerConnection } from './worker-channel';
import { workerProtocol } from './worker-protocol';

function transform(helper: string, action: 'open' | 'seal', value: string) {
  return new Promise<string>((resolve, reject) => {
    const failed = () => reject(new Error('worker:invalid-config'));
    if (process.platform !== 'win32' || value.length > 32768 || !/^[a-zA-Z0-9+/]+=*$/u.test(value)) return failed();
    const child = execFile(helper, [action], {
      windowsHide: true, timeout: 5000, maxBuffer: 65536,
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, USERPROFILE: process.env.USERPROFILE },
    }, (error, data) => {
      if (error || !data.trim()) return failed();
      resolve(data.trim());
    });
    child.stdin?.on('error', failed);
    child.stdin?.end(value + '\n');
  });
}

export async function sealConnection(helper: string, connection: WorkerConnection) {
  const bytes = Buffer.from(JSON.stringify({ ...connection, protocol: workerProtocol }));
  return { protocol: workerProtocol, sealed: await transform(helper, 'seal', bytes.toString('base64')) };
}

export async function unsealConnection(helper: string, data: unknown) {
  if (!data || typeof data !== 'object' || !('protocol' in data) || data.protocol !== workerProtocol
    || !('sealed' in data) || typeof data.sealed !== 'string') throw new Error('worker:invalid-config');
  const bytes = await transform(helper, 'open', data.sealed);
  return JSON.parse(Buffer.from(bytes, 'base64').toString('utf8'));
}
