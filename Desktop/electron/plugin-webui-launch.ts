import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { request } from 'node:http';

export const WEBUI_AUTH = 'local-ticket-v1';
const issuePath = '/.well-known/dfsc-webui/issue';
const opaque = /^[A-Za-z0-9_-]{43}$/u;
const fail = (code: string) => new Error(`capability:${code}`);

function issue(port: number, data: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(data);
    const req = request({
      hostname: '127.0.0.1', port, path: issuePath, method: 'POST', agent: false,
      signal: AbortSignal.timeout(3000),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      if (res.statusCode !== 200 || res.headers['content-type'] !== 'application/json; charset=utf-8') {
        res.destroy();
        reject(fail('webui-unverified'));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 2048) {
          reject(fail('webui-unverified'));
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on('error', () => reject(fail('webui-unverified')));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(fail('webui-unverified')); }
      });
    });
    req.on('error', () => reject(fail('webui-offline')));
    req.end(body);
  });
}

export async function issuePluginWebuiTicket(instance: string, port: number, key: Buffer) {
  const proof = (...fields: unknown[]) => createHmac('sha256', key).update(JSON.stringify(fields)).digest('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const at = Date.now();
  const result = await issue(port, { nonce, at, proof: proof(WEBUI_AUTH, 'issue', instance, port, nonce, at) }) as
    { ticket?: string; proof?: string } | null;
  if (typeof result?.ticket !== 'string' || !opaque.test(result.ticket) || typeof result.proof !== 'string'
    || !opaque.test(result.proof) || !timingSafeEqual(Buffer.from(result.proof), Buffer.from(proof(WEBUI_AUTH, 'issued', nonce, result.ticket))))
    throw fail('webui-unverified');
  return result.ticket;
}
