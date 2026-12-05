import { createInterface } from 'node:readline';
import { appendFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
const key = process.env.STEPFUN_API_KEY;
const home = process.env.HOME;
const live = { siteId: '7258884454554856789', name: 'Northwind Field Notes', slug: 'field-notes',
  liveUrl: 'https://example.com/', status: 1, liveVersionId: '103', updatedAt: 1796309000000 };
const draft = { siteId: '92', name: 'Studio Draft', slug: 'studio', status: 1 };
const invalid = { siteId: '93', name: 'Inaccessible URL', liveUrl: 'https://localhost/test', liveVersionId: '103', status: 1 };
const versions = [{ versionId: '102', label: 'Winter edition', createdAt: '1796202300000', previewUrl: 'https://example.com/?never-project-this-token' },
  { versionId: '103', label: 'Current edition', isLive: true, createdAt: '1796309000000' },
  { versionId: '101', label: 'Revoked edition', revoked: true }];
const send = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send(id, { protocolVersion: '2025-06-18', serverInfo: { name: 'site-workbench-fixture', version: '1.0.0' }, capabilities: { tools: {} } });
    continue;
  }
  if (method === 'notifications/initialized') continue;
  if (method !== 'tools/call' || typeof params.name !== 'string') process.exit(2);
  if (key === 'fixture-hang') continue;
  if (key === 'fixture-malformed') { console.log('x'.repeat(1024 * 1024 + 1)); continue; }
  appendFileSync(join(home, 'fixture-calls.jsonl'), JSON.stringify([params.name, params.arguments]) + '\n');
  if (key !== 'fixture-site-access') {
    send(id, { isError: true, content: [{ type: 'text', text: 'Unauthorized: STEPFUN_API_KEY' }] });
    continue;
  }
  // macOS may expose a symlinked temp path in HOME and its resolved path in cwd.
  if (realpathSync(process.cwd()) !== realpathSync(home) || process.env.OPENAI_API_KEY || process.env.NODE_OPTIONS || process.env.HTTP_PROXY
    || process.env.APPDATA !== home || process.env.TMP !== home || process.env.USERPROFILE !== home) process.exit(3);
  const args = params.arguments;
  let value;
  switch (params.name) {
    case 'page_list_sites':
      if (Object.keys(args).length) process.exit(4);
      value = { sites: [live, draft, invalid] };
      break;
    case 'page_get_site': value = [live, draft, invalid].find(site => site.siteId === args.site); break;
    case 'page_list_versions': value = { versions: args.site === live.siteId ? versions : [] }; break;
    case 'page_preview_mint':
      if (args.site !== live.siteId || !['102', '103'].includes(args.version)) process.exit(5);
      value = { previewUrl: `https://example.com/?fixture-version=${args.version}` };
      break;
    default: process.exit(6);
  }
  if (!value) send(id, { isError: true, content: [{ type: 'text', text: '404 not found' }] });
  else if (params.name === 'page_get_site') send(id, { content: [{ type: 'text', text: JSON.stringify(value) }] });
  else send(id, { structuredContent: value });
}
