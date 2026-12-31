import { basename, resolve } from 'node:path';
import { gitBytes } from './git-workbench-repo';
import { digest, packageFingerprint } from './plugin-files.mjs';
import { parseHostDeclaration } from './plugin-host-contract.mjs';
import { parseFrontends } from './plugin-frontend-package.mjs';
import { parseWebui, type PluginReferenceSnapshot } from './plugin-library.mjs';
import type { PermissionScope } from './plugin-permissions';
import { localFrontendPermission } from '../src/plugin-frontend-capabilities.mjs';

type Descriptor = PluginReferenceSnapshot['descriptor'];
type Route = Pick<PermissionScope, 'entry' | 'caller' | 'capability'>;
export type PermissionUpdate = Pick<PermissionScope, 'instance' | 'fingerprint'> & {
  previous: string; routes: Route[];
};

// Read declarations from the very bytes covered by the update's fingerprint.
async function routes(pkg: Descriptor, locked?: Map<string, string>) {
  const declarations = new Map<string, Buffer>();
  const fingerprint = await packageFingerprint(pkg.root, (path, bytes) => {
    if (locked && (locked.get(path) !== digest(bytes) || !locked.delete(path))) throw new Error('permission:unverified');
    if (['step.plugin.json', 'dfsc.plugin.json', 'dfsc.host.json'].includes(path)) declarations.set(path, bytes);
  });
  if (fingerprint !== pkg.fingerprint || locked?.size) throw new Error('permission:unverified');
  const read = (path: string) => JSON.parse(declarations.get(path)!.toString('utf8'));
  const manifest = read('step.plugin.json');
  if (manifest.id !== pkg.id) throw new Error('permission:unverified');
  const result = new Map<string, Route>();
  const add = (entry: string, target: unknown, caller: Route['caller'], capability: string) => {
    result.set(JSON.stringify([entry, target, caller, capability]), { entry, caller, capability });
  };
  if (declarations.has('dfsc.plugin.json')) {
    const metadata = read('dfsc.plugin.json');
    if (metadata.schemaVersion !== 1) throw new Error('permission:unverified');
    const frontend = (entry: string, target: string, permissions: readonly string[] = []) => {
      for (const capability of permissions) {
        if (localFrontendPermission(capability)) {
          add(entry, target, 'frontend', capability);
          continue;
        }
        if (!/^(account|model)\./.test(capability)) continue;
        add(entry, target, 'frontend', capability);
        if (permissions.includes('agent.frontend')) add(entry, target, 'agent', capability);
      }
    };
    if (metadata.frontends !== undefined) for (const item of parseFrontends(metadata.frontends))
      frontend(`static:${item.id}`, item.entry, item.host?.permissions);
    if (metadata.webui !== undefined) {
      const web = parseWebui(metadata.webui);
      frontend('managed:webui', web.managedEntry, web.host?.permissions);
    }
  }
  const host = declarations.has('dfsc.host.json') ? parseHostDeclaration(read('dfsc.host.json'), manifest) : undefined;
  if (host) {
    const server = host.consumer.server;
    for (const capability of host.capabilities) for (const caller of ['agent', 'background'] as const)
      add(`mcp:${server}`, manifest.mcpServers[server], caller, capability);
  }
  return { result, repository: manifest.repository, host };
}

function additions(before: Map<string, Route>, after: Map<string, Route>) {
  return [...new Set([...after].filter(([key]) => !before.has(key)).map(([, route]) => route.capability))];
}

export async function addedPluginCapabilities(installed: Descriptor, candidate: Descriptor) {
  const before = await routes(installed);
  const after = await routes(candidate);
  return additions(before.result, after.result);
}

export async function verifiedPermissionUpdate(installed: Descriptor, candidate: Descriptor) {
  if (!installed.instance || !installed.source || installed.source !== candidate.source
    || installed.marketplace !== 'dfsc-community' || candidate.marketplace !== installed.marketplace
    || installed.id !== candidate.id || installed.name !== candidate.name || installed.name !== installed.id
    || installed.provenance !== 'recorded' || candidate.provenance !== 'recorded') return;
  const snapshot = resolve(candidate.root, '../..');
  if (resolve(candidate.root) !== resolve(snapshot, 'plugins', installed.id)) return;
  const managed = basename(resolve(snapshot, '../../..')) === '.dfsc';
  if (managed && basename(resolve(snapshot, '..')) !== installed.source) return;
  const market = managed ? resolve(snapshot, '../objects.git') : snapshot;
  // Never trust a working-tree lock edited alongside a local package. No network access.
  const origin = await gitBytes(market, ['config', '--local', '--get', 'remote.origin.url']);
  if (!/^https:\/\/github\.com\/7oMB2006\/dfsc-community-plugins(?:\.git)?\/?$/iu.test(origin.toString().trim())) return;
  const commit = (await gitBytes(market, ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'])).toString().trim();
  if (!/^[a-f0-9]{40}$/.test(commit) || managed && basename(snapshot) !== commit) return;
  const lock = JSON.parse((await gitBytes(market, ['cat-file', 'blob', `${commit}:registry.lock.json`],
    { maxBuffer: 4 * 1024 * 1024 })).toString('utf8'));
  if (lock.schemaVersion !== 1) return;
  const matches = lock.plugins.filter((item: { id: string }) => item.id === installed.id);
  if (matches.length !== 1) return;
  const files = matches[0].files as { path: string; sha256: string }[];
  const locked = new Map(files.map(file => [file.path, file.sha256]));
  if (locked.size !== files.length) return;
  // The market substitutes its reviewed guide for the upstream README.
  locked.set('README.md', digest(await gitBytes(market, ['cat-file', 'blob', `${commit}:plugins/${installed.id}/README.md`])));
  const before = await routes(installed);
  const after = await routes(candidate, locked);
  if (before.repository !== after.repository) return;
  // Local frontend consent is fingerprint-specific, even for unchanged declarations.
  const retained = [...after.result].filter(([key, route]) => before.result.has(key)
    && !localFrontendPermission(route.capability)).map(([, route]) => route);
  // Only explicit per-model launches can retain a selection without exposing the whole new declaration.
  const host = before.host;
  const retainSelection = Boolean(host?.independentTools && after.host?.independentTools
    && !host.routing && !after.host.routing && after.host.capabilities.length > host.capabilities.length
    && host.capabilities.every(capability => retained.some(route => route.entry === `mcp:${host.consumer.server}`
      && route.capability === capability)));
  return { instance: installed.instance, previous: installed.fingerprint, fingerprint: candidate.fingerprint,
    routes: retained, retainSelection, added: additions(before.result, after.result) };
}
