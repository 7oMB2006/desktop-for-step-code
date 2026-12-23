import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

const missing = error => error?.code === 'ENOENT';
const roleError = code => new Error(`subagent:${code}`);
const pluginRoleId = /^plugin:([a-z0-9][a-z0-9._-]{0,79}):[a-z0-9][a-z0-9._-]{0,79}$/u;
const unsafeName = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u;

function normalizedName(value) {
  if (typeof value !== 'string' || value.length > 80 || unsafeName.test(value)) return null;
  const normalized = value.trim().normalize('NFC');
  return normalized.length > 0 && normalized.length <= 80 ? normalized : null;
}

function normalizedAliases(value) {
  if (!Array.isArray(value) || value.length > 12) return null;
  const names = [];
  for (const alias of value) {
    const normalized = normalizedName(alias);
    if (!normalized) return null;
    if (!names.includes(normalized)) names.push(normalized);
  }
  return names;
}

export function createSubagentDefinitions(upstream, storageRoot, agentDir) {
  const profiles = upstream.desktopSubagentProfiles;
  const slugPattern = upstream.desktopSubagentSlug;
  const directory = join(storageRoot || '.', 'subagent-roles');
  let writes = Promise.resolve();
  const pathFor = slug => join(directory, `dfsc-personal-${slug}.md`);
  const idFor = slug => `custom:${slug}`;

  function validate({ slug, displayName = slug, description, prompt, model, profile, policy, tools } = {}) {
    const normalizedName = typeof displayName === 'string' ? displayName.trim().normalize('NFC') : '';
    if (typeof slug !== 'string' || !slugPattern.test(slug) ||
        typeof displayName !== 'string' || !normalizedName || displayName.length > 80 || normalizedName.length > 80 ||
        /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(displayName) ||
        typeof description !== 'string' || !description.trim() || description.length > 240 || /[\x00-\x1f\x7f]/u.test(description) ||
        typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12_000 || prompt.includes('\0') ||
        typeof profile !== 'string' || (profile !== 'selected' && !Object.hasOwn(profiles, profile)) ||
        (model !== null && !upstream.desktopSubagentModel(model))) throw roleError('invalid');
    if (profile === 'selected') {
      const { enabled, project, inject, servers, effort, color } = policy ?? {};
      if (typeof enabled !== 'boolean' || typeof inject !== 'boolean' ||
          (project !== undefined && (typeof project !== 'string' || !isAbsolute(project) || unsafeName.test(project))) ||
          (effort !== undefined && (!model || !['off','minimal','low','medium','high','xhigh','max','ultra'].includes(effort))) ||
          (color !== undefined && !['blue','green','red','yellow','purple','orange','pink','cyan'].includes(color)) ||
          !servers || typeof servers !== 'object' || Array.isArray(servers) ||
          !Array.isArray(tools) || tools.length > 64 || new Set(tools).size !== tools.length ||
          tools.some(name => typeof name !== 'string' || (!profiles.edit.includes(name) &&
            (!name.includes('__') || !/^[A-Za-z0-9][\w.-]{0,127}$/u.test(name) || !Object.hasOwn(servers, name)))) ||
          Object.entries(servers).some(([name, server]) => !name.includes('__') || !tools.includes(name) ||
            typeof server !== 'string' || !server || server.length > 256 || unsafeName.test(server))) throw roleError('invalid');
      policy = { enabled, inject, servers, project, effort, color };
    }
    return { slug, displayName: normalizedName, description: description.trim(),
      ...(profile === 'selected' ? { policy, tools } : {}),
      prompt: prompt.trim().replace(/\r\n?/gu, '\n'), model, profile };
  }

  async function ownerDirectory() {
    if (!profiles || !slugPattern || !storageRoot || !agentDir || resolve(agentDir) !== resolve(storageRoot, 'agent')) throw roleError('unavailable');
    for (const path of [storageRoot, directory]) {
      const info = await lstat(path).catch(error => { if (!missing(error)) throw error; });
      if (info && (!info.isDirectory() || relative(path, await realpath(path)) !== '')) throw roleError('storage');
    }
  }

  async function readPersonal(slug) {
    const path = pathFor(slug);
    const info = await lstat(path).catch(error => { if (!missing(error)) throw error; });
    if (!info) return null;
    if (!info.isFile() || info.size > 64 * 1024) throw roleError('storage');
    const bytes = await readFile(path);
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const { frontmatter, body } = upstream.parseFrontmatter(content);
    if (frontmatter.name !== idFor(slug) || frontmatter['dfsc-managed'] !== true) throw roleError('conflict');
    const draft = validate({ slug, displayName: Object.hasOwn(frontmatter, 'display-name') ? frontmatter['display-name'] : slug,
      description: frontmatter.description, prompt: body,
      model: frontmatter.model ?? null, profile: frontmatter['dfsc-tool-profile'], tools: frontmatter.tools, policy: frontmatter['dfsc-policy'] });
    const tools = draft.tools ?? profiles[draft.profile];
    if (!Array.isArray(frontmatter.tools) || frontmatter.tools.length !== tools.length ||
        !tools.every((tool, index) => tool === frontmatter.tools[index])) throw roleError('conflict');
    return { id: idFor(slug), source: 'personal', tools, ...draft,
      revision: createHash('sha256').update(bytes).digest('hex') };
  }

  async function catalog() {
    await ownerDirectory();
    const { agents } = await upstream.discoverStepAgents(storageRoot, { agentDir, scope: 'user', desktopStorageRoot: storageRoot, includeInactivePersonal: true });
    const definitions = await Promise.all(agents.map(async role => {
      if (role.source === 'personal') return readPersonal(role.name.slice(7)).catch(() => null);
      if (role.source === 'plugin') {
        const match = typeof role.name === 'string' && pluginRoleId.exec(role.name);
        const compatibility = role.compatibilityNames;
        if (compatibility !== undefined && (!compatibility || typeof compatibility !== 'object' || Array.isArray(compatibility))) return null;
        const nameInput = role.displayName !== undefined ? role.displayName : compatibility?.displayName;
        const aliasInput = role.aliases !== undefined ? role.aliases : compatibility?.aliases;
        const displayName = nameInput === undefined ? undefined : normalizedName(nameInput);
        const aliases = aliasInput === undefined ? undefined : normalizedAliases(aliasInput);
        if (!match || match[1] !== role.pluginId || typeof role.description !== 'string' || typeof role.systemPrompt !== 'string' ||
            displayName === null || aliases === null ||
            (role.tools != null && (!Array.isArray(role.tools) || role.tools.some(tool => typeof tool !== 'string'))) ||
            (role.model != null && typeof role.model !== 'string')) return null;
        return { id: role.name, source: 'plugin', pluginId: role.pluginId,
          ...(displayName === undefined ? {} : { displayName, displayNameSource: role.displayName === undefined ? 'compatibility' : 'author' }),
          ...(aliases === undefined ? {} : { aliases, aliasesSource: role.aliases === undefined ? 'compatibility' : 'author' }),
          description: role.description, prompt: role.systemPrompt, tools: role.tools ?? null, model: role.model ?? null };
      }
      if (role.source !== 'builtin' && role.source !== 'user') return null;
      return { id: role.name, source: role.source === 'user' ? 'file' : 'builtin',
        description: role.description, prompt: role.systemPrompt, tools: role.tools ?? null, model: role.model ?? null };
    }));
    return definitions.filter(Boolean);
  }

  function mutate(input, remove, models, context) {
    const pending = writes.then(async () => {
      await ownerDirectory();
      if (!input || typeof input.slug !== 'string' || !slugPattern.test(input.slug) ||
          (input.revision !== null && (typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/u.test(input.revision))))
        throw roleError('invalid');
      const previous = await readPersonal(input.slug);
      if ((previous?.revision ?? null) !== input.revision || (remove && !previous)) throw roleError('conflict');
      const target = pathFor(input.slug);
      if (remove) {
        await unlink(target);
        return null;
      }
      // Clients predating display names must not erase one when saving another field.
      const draft = validate({ ...input, displayName: input.displayName === undefined ? previous?.displayName ?? input.slug : input.displayName });
      if (draft.model !== null && draft.model !== previous?.model && models !== undefined &&
          (!Array.isArray(models) || !models.includes(draft.model))) throw roleError('model-unavailable');
      if (draft.policy) {
        const { project, servers, effort } = draft.policy;
        if (!context || (project && project !== context.project && project !== previous?.policy?.project) ||
            Object.entries(servers).some(([name, server]) => previous?.policy?.servers[name] !== server &&
              !context.roleTools.some(tool => tool.name === name && tool.server === server))) throw roleError('tools-unavailable');
        if (effort && !context.levels.includes(effort)) throw roleError('model-unavailable');
      } else if (previous?.policy) throw roleError('conflict');
      const scalars = { name: idFor(draft.slug), description: draft.description, tools: draft.tools ?? profiles[draft.profile],
        ...(draft.policy ? { 'dfsc-policy': draft.policy } : {}),
        'display-name': draft.displayName, 'dfsc-managed': true, 'dfsc-tool-profile': draft.profile,
        ...(draft.model ? { model: draft.model } : {}) };
      const source = `---\n${Object.entries(scalars).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\n${draft.prompt}\n`;
      if (Buffer.byteLength(source) > 64 * 1024) throw roleError('invalid');
      await mkdir(directory, { recursive: true });
      const temporary = join(directory, `.dfsc-role-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, source, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        await rename(temporary, target);
      } finally {
        await unlink(temporary).catch(error => { if (!missing(error)) throw error; });
      }
      return readPersonal(draft.slug);
    });
    writes = pending.then(() => {}, () => {});
    return pending;
  }

  return { list: () => writes.then(catalog), save: (input, models, context) => mutate(input, false, models, context), remove: input => mutate(input, true) };
}
