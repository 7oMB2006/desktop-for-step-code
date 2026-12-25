import { pathToFileURL } from 'node:url';

// The parent sends only the Step credential for this request via stdin.
const deadline = AbortSignal.timeout(7500);
try {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { key, url, query } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (typeof key !== 'string' || !key.trim() || key.trim() === '<your_api_key>' || typeof url !== 'string' || !url)
    throw new Error('Invalid Desktop search binding');
  const { createStepToolProfile } = await import(pathToFileURL(process.argv[2]).href);
  const tool = createStepToolProfile(process.cwd(), {
    searchWeb: { env: {}, authPath: process.env.STEPCODE_AUTH_PATH, apiKey: key, url,
      provider: 'step', desktopStepOnly: true },
  }).find(tool => tool.name === 'search_web');
  const result = await tool.execute('desktop-search', { query }, deadline);
  process.stdout.write(JSON.stringify({
    text: result.content.filter(item => item.type === 'text').map(item => item.text).join('\n\n').slice(0, 24000),
    count: result.details?.resultCount ?? 0,
  }));
} catch (error) {
  const failure = error?.cause;
  const outcome = deadline.aborted || [408, 504].includes(failure?.status) ? 'timeout'
    : failure?.kind === 'rate_limit' ? 'rate' : failure?.kind;
  // Older pinned bundles only expose a message, classified on the private parent pipe.
  process.stdout.write(JSON.stringify(outcome ? { outcome }
    : { error: error instanceof Error ? error.message.slice(0, 1024) : 'Unavailable' }));
}
