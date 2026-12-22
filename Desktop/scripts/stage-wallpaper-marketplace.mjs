import { cp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.argv[2];
if (!root || !isAbsolute(root)) throw new Error('Pass a new absolute local marketplace directory');
await mkdir(root);
const target = await realpath(root);
const source = fileURLToPath(new URL('../../examples/plugins/wallpaper-engine-backend/', import.meta.url));
const id = 'dfsc-wallpaper-engine';
const plugin = join(target, id);
await mkdir(join(plugin, 'dist'), { recursive: true });
await mkdir(join(target, '.step-plugin'));
for (const name of ['step.plugin.json', 'dfsc.plugin.json', 'README.md', 'page'])
  await cp(join(source, name), join(plugin, name), { recursive: true, force: false, errorOnExist: true });
await cp(join(source, '../frontend-sdk/dfsc-frontend.mjs'), join(plugin, 'page/dfsc-frontend.mjs'),
  { force: false, errorOnExist: true });
for (const name of ['library.mjs', 'local-files.mjs', 'properties.mjs', 'steam.mjs', 'webui.mjs'])
  await cp(join(source, name), join(plugin, 'dist', name === 'webui.mjs' ? 'wallpaper-webui.mjs' : name),
    { force: false, errorOnExist: true });
await writeFile(join(target, '.step-plugin/marketplace.json'), `${JSON.stringify({
  name: 'wallpaper-background-local', plugins: [{ name: id, source: `./${id}` }],
}, null, 2)}\n`, { flag: 'wx' });
console.log(target);
