// Transfer bytes, never a prompt. The only accepted launch input is a trusted
// local MCP configuration from the DFSC panel, supplied on stdin.
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, open, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { launch, readLaunch } from './launch.mjs';
import { readReplay } from './replay.mjs';

const [action, target, key, path, artifact, ...extra] = process.argv.slice(2);
const imageTypes = new Map([['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.webp', 'image/webp']]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = /^[a-f0-9]{64}$/u;
let child, stage = 'arguments';
function check(ok) { if (!ok) throw new Error(stage); }

async function upload(call, chunkBytes) {
  const mime = action === 'image' ? imageTypes.get(extname(path).toLowerCase()) : undefined;
  check(action !== 'image' || mime);
  stage = 'session capabilities';
  const info = await call({ action: 'inspect' });
  check(info.capabilities.canSend && (mime ? info.capabilities.images : info.capabilities.files));
  stage = 'selected file';
  const before = await lstat(path, { bigint: true });
  check(before.isFile() && !before.isSymbolicLink() && await realpath(path) === path);
  const size = Number(before.size);
  check(size > 0 && size <= (mime ? 10 : 50) * 1024 * 1024);
  const file = await open(path, 'r');
  const same = stat => stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size
    && stat.mtimeNs === before.mtimeNs && stat.ctimeNs === before.ctimeNs;
  const bytes = Buffer.alloc(size);
  try {
    check(same(await file.stat({ bigint: true })));
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      check(bytesRead);
      offset += bytesRead;
    }
    check(same(await file.stat({ bigint: true })) && same(await lstat(path, { bigint: true })) && await realpath(path) === path);
  } finally { await file.close(); }
  stage = 'upload';
  const upload = randomUUID();
  for (let offset = 0; offset < size; offset += chunkBytes) {
    const end = Math.min(size, offset + chunkBytes);
    const part = await call({ action: 'upload', upload, name: basename(path), size, offset, mime,
      data: bytes.subarray(offset, end).toString('base64') });
    check(part.upload === upload && part.offset === end && part.complete === (end === size));
  }
  return { upload, size, sha256: hash(bytes) };
}

async function download(call, chunkBytes) {
  stage = 'completed output';
  const result = await call({ action: 'result' });
  check(result.phase === 'completed');
  const item = result.artifacts?.find(a => a.id === artifact);
  check(item && digest.test(item.sha256) && Number.isSafeInteger(item.size) && item.size > 0 && item.size <= 20 * 1024 * 1024);
  stage = 'download and verification';
  const bytes = Buffer.alloc(item.size);
  for (let offset = 0; offset < item.size; offset += chunkBytes) {
    const part = await call({ action: 'artifact', artifact, offset });
    check(part.offset === offset && part.size === item.size && part.id === artifact && part.sha256 === item.sha256
      && part.next === Math.min(offset + chunkBytes, item.size));
    const chunk = Buffer.from(part.data, 'base64');
    check(chunk.toString('base64') === part.data && chunk.length === part.next - offset);
    chunk.copy(bytes, offset);
  }
  check(hash(bytes) === item.sha256);
  await save(bytes);
  return { artifact, size: item.size, sha256: item.sha256 };
}

async function save(bytes) {
  stage = 'new destination file';
  check(await realpath(dirname(path)) === dirname(path));
  await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
}

try {
  const replay = action === 'replay';
  const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/u.test(value);
  check(!extra.length && ['image', 'file', 'get', 'replay'].includes(action) && (action === 'get' ? digest.test(artifact) : artifact === undefined));
  check(validId(key) && (replay ? validId(target) : /^stepcode-desktop:\/\/sessions\/[A-Za-z0-9_-]{1,100}$/u.test(target)));
  check(path && isAbsolute(path) && resolve(path) === path && !/^[\\/]{2}/u.test(path) && !path.slice(2).includes(':'));
  check(!/[\\/](workers-v1|\.ssh|\.aws|\.gnupg)[\\/]/iu.test(path) && !/^(?:\.|auth\.json$|credentials(?:\.|$)|id_(?:rsa|ed25519)|(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))|\.(?:pem|key|pfx|p12)$|[. ]$/iu.test(basename(path)));
  stage = 'local configuration';
  const config = await readLaunch();
  check(config.mode === 'mcp' && !config.args.includes(path) && path !== config.command);
  await config.files();
  child = launch(config, 180000);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  await once(child, 'spawn');
  let id = 0;
  async function rpc(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const reply = JSON.parse((await lines.next()).value);
    check(reply.id === id && reply.result && !reply.result.isError);
    return reply.result;
  }
  const tool = async (name, args) => JSON.parse((await rpc('tools/call', { name, arguments: args })).content[0].text);
  stage = 'MCP discovery';
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'dfsc-transfer', version: '1' } });
  check(init.serverInfo.name === 'dfsc-workers');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const { tools } = await rpc('tools/list', {});
  const required = replay ? ['dfsc_discover', 'dfsc_result', 'dfsc_wait'] : ['dfsc_discover', 'dfsc_session'];
  check(required.every(name => tools.some(t => t.name === name)));
  const { existing } = await tool('dfsc_discover', { view: 'brief' });
  if (replay) {
    stage = 'completed stream verification';
    const { text, ...receipt } = await readReplay({ taskId: target, attemptId: key }, (method, args) => tool(`dfsc_${method}`, args));
    await save(text);
    console.log(JSON.stringify(receipt));
  } else {
    check(existing?.attachments && existing.chunkBytes === 61440 && (action === 'get' ? existing.results : existing.send));
    const call = args => tool('dfsc_session', { session: target, ...(args.action === 'inspect' ? {} : { key }), ...args });
    console.log(JSON.stringify(await (action === 'get' ? download : upload)(call, existing.chunkBytes)));
  }
} catch {
  console.error(`FAILED ${stage}. No prompt submitted.`);
  process.exitCode = 1;
} finally {
  child?.stdin.end();
}
