import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { canonicalRoot, containedDirectory, localAbsolutePath, pathKey, readContainedText, relativeParts } from './local-files.mjs';

const appId = '431960';
const exec = promisify(execFile);
const maxLibraries = 32;

// Steam emits Valve KeyValues v1, including nested blocks and escaped Windows paths.
function parseKeyValues(text) {
  const tokens = /\s+|\/\/[^\r\n]*|"((?:[^"\\]|\\.)*)"|([{}])|([^\s{}"]+)/gy;
  const next = () => {
    while (tokens.lastIndex < text.length) {
      const token = tokens.exec(text);
      if (!token) throw new Error('invalid KeyValues token');
      if (token[1] !== undefined) return { value: token[1].replace(/\\(["\\])/g, '$1') };
      if (token[2]) return { brace: token[2] };
      if (token[3]) return { value: token[3] };
    }
  };
  const object = (depth = 0) => {
    if (depth > 16) throw new Error('invalid KeyValues depth');
    const result = Object.create(null);
    for (;;) {
      const key = next();
      if ((!key && depth === 0) || (key?.brace === '}' && depth > 0)) return result;
      if (key?.value === undefined) throw new Error('invalid KeyValues key');
      const value = next();
      if (value?.brace === '{') result[key.value] = object(depth + 1);
      else if (value?.value !== undefined) result[key.value] = value.value;
      else throw new Error('invalid KeyValues value');
    }
  };
  return object();
}

async function readKeyValues(root, file, limit) {
  try {
    const text = await readContainedText(root, file, limit);
    return text ? parseKeyValues(text) : null;
  } catch {
    return null;
  }
}

async function registeredSteamPath() {
  const systemRoot = process.env.SystemRoot;
  if (!localAbsolutePath(systemRoot)) return null;
  try {
    const { stdout } = await exec(join(systemRoot, 'System32', 'reg.exe'),
      ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'],
      { timeout: 2000, maxBuffer: 16384, windowsHide: true });
    return stdout.match(/^[ \t]*SteamPath[ \t]+REG_SZ[ \t]+([^\r\n]+)$/mi)?.[1].trim() ?? null;
  } catch {
    return null;
  }
}

async function findSteamRoot(override) {
  if (override !== undefined) {
    if (!localAbsolutePath(override)) throw new TypeError('steamRoot must be an absolute local directory');
    return canonicalRoot(override);
  }
  if (process.platform !== 'win32') return null;
  for (const candidate of [await registeredSteamPath(),
    ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
      .filter(localAbsolutePath).map(path => join(path, 'Steam'))]) {
    const root = await canonicalRoot(candidate);
    if (root && await containedDirectory(root, 'steamapps')) return root;
  }
  return null;
}

export async function discoverWallpaperRoots(steamRoot) {
  const steam = await findSteamRoot(steamRoot);
  if (!steam) return { status: 'steam-not-found', roots: [] };

  const config = await readKeyValues(steam, 'steamapps/libraryfolders.vdf', 4 * 1024 * 1024);
  const folders = config?.libraryfolders ?? config?.LibraryFolders;
  const candidates = Object.entries(folders && typeof folders === 'object' ? folders : {}).filter(([key]) => /^\d+$/.test(key))
    .slice(0, maxLibraries - 1).map(([, value]) => typeof value === 'string' ? value : value?.path);
  const libraries = new Map([[pathKey(steam), steam]]);
  for (const candidate of candidates) {
    const root = await canonicalRoot(candidate);
    if (root) libraries.set(pathKey(root), root);
  }

  const roots = new Map();
  for (const root of libraries.values()) {
    const workshop = await containedDirectory(root, `steamapps/workshop/content/${appId}`);
    if (workshop) roots.set(pathKey(workshop), { source: 'workshop', path: workshop });

    const app = await readKeyValues(root, `steamapps/appmanifest_${appId}.acf`, 128 * 1024);
    const install = app?.AppState?.installdir;
    const installDir = app?.AppState?.appid === appId && relativeParts(install)?.length === 1 ? install : 'wallpaper_engine';
    const local = await containedDirectory(root, `steamapps/common/${installDir}/projects/myprojects`);
    if (local) roots.set(pathKey(local), { source: 'local', path: local });
  }
  return { status: roots.size ? 'ready' : 'wallpaper-roots-not-found', roots: [...roots.values()] };
}
