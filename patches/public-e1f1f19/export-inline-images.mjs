import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [builtBundleDirectory, root, file, cwd, sessionId, output, ...extra] = process.argv.slice(2);
if (extra.length || !sessionId || ![builtBundleDirectory, root, file, cwd, output].every(path => path && isAbsolute(path))) {
  throw new Error('Usage: node export-inline-images.mjs <candidate bundle dir> <managed session root> <source JSONL> <project> <session ID> <new output JSONL>');
}
const upstream = await import(pathToFileURL(join(builtBundleDirectory, 'index.js')).href);
if (typeof upstream.exportInlineSessionImages !== 'function') throw new Error('This bundle does not support candidate image export.');
upstream.exportInlineSessionImages({ root, file, cwd, sessionId }, output);
console.log(`Created verified inline copy (${readFileSync(output).length} bytes).`);
