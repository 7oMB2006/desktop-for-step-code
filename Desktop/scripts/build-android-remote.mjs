import { build } from 'vite';
import { cp, readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

const output = process.argv[2];
if (!output) throw new Error('Set the Android generated assets directory');
const outDir = resolve(output);
const location = relative(resolve('../Android/app/build'), outDir);
if (!location || isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`))
  throw new Error('The generated Workbench must stay under Android/app/build');

// Include notices for the dependencies actually shipped by the Workbench bundle.
const notices = () => ({
  name: 'android-workbench-notices',
  async generateBundle(_options, bundle) {
    const roots = new Set();
    for (const chunk of Object.values(bundle)) {
      if (chunk.type !== 'chunk') continue;
      for (const id of chunk.moduleIds) {
        const marker = '/node_modules/';
        const start = id.lastIndexOf(marker);
        if (start < 0) continue;
        const tail = id.slice(start + marker.length).split('/');
        roots.add(id.slice(0, start + marker.length) + tail.slice(0, tail[0].startsWith('@') ? 2 : 1).join('/'));
      }
    }
    // KaTeX may be referenced only through CSS/assets in some optimized chunks.
    roots.add(resolve('node_modules/katex'));
    const sections = new Set();
    for (const root of [...roots].sort()) {
      const meta = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
      const files = (await readdir(root)).filter(name => /^(?:licen[sc]e|copying|notice|ofl)(?:\.[a-z0-9]+)?$/i.test(name));
      // These two pinned npm tarballs omit the upstream repository's license.
      if (!files.length && ['rehype-katex@7.0.1', 'remark-math@6.0.0'].includes(`${meta.name}@${meta.version}`)) {
        sections.add(`${meta.name}@${meta.version}\n\n${await readFile('build/remark-math.LICENSE.txt', 'utf8')}`);
        continue;
      }
      if (!files.length) throw new Error(`No bundled license for ${meta.name}@${meta.version}`);
      for (const name of files.sort()) {
        sections.add(`${meta.name}@${meta.version} (${name})\n\n${await readFile(join(root, name), 'utf8')}`);
      }
    }
    this.emitFile({ type: 'asset', fileName: 'third-party-notices.txt', source: [...sections].join('\n\n----------------------------------------\n\n') });
  },
});

await build({ root: 'android-remote', base: './', publicDir: false,
  plugins: [notices()], build: { outDir, emptyOutDir: true, target: 'chrome119', assetsInlineLimit: 0 } });
await cp('public/StepCode.svg', join(outDir, 'StepCode.svg'));
await cp('../LICENSE', join(outDir, 'DFSC-LICENSE.txt'));
