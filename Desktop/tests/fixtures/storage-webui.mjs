import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
process.once('disconnect', () => process.exit(0));
process.once('message', ({ instance, key, dataDirectory, cacheDirectory }) => {
  const profile = process.argv[process.argv.indexOf('--profile') + 1];
  appendFileSync(join(dataDirectory, 'visits'), 'x');
  writeFileSync(join(cacheDirectory, 'thumbnail'), 'image');
  writeFileSync(join(profile, 'legacy'), 'old');
  const proof = (...fields) => createHmac('sha256', Buffer.from(key, 'base64url')).update(JSON.stringify(fields)).digest('base64url');
  createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    const issued = JSON.parse(body);
    if (issued.proof !== proof('local-ticket-v1', 'issue', instance, port, issued.nonce, issued.at)) return res.writeHead(403).end();
    const ticket = randomBytes(32).toString('base64url');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      .end(JSON.stringify({ ticket, proof: proof('local-ticket-v1', 'issued', issued.nonce, ticket) }));
  }).listen(port, '127.0.0.1', () => process.send({ type: 'dfsc-webui-ready', port }));
});
