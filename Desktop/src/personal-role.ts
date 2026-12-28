import { parse } from 'yaml';
import type { PersonalSubagent, SubagentDefinitionDraft } from './subagent-definitions';
import { subagentEfforts } from './subagent-role-models';

const read = ['read_file', 'find_files', 'search_files', 'list_directory'];
export const presets = { none: [], read, command: [...read, 'run_command'], edit: [...read, 'write_file', 'edit_file', 'run_command'] };
export const colors = { blue: '#5495ef', green: '#42ae80', red: '#eb6666', yellow: '#ddba40',
  purple: '#a086ed', orange: '#e69146', pink: '#e279b0', cyan: '#31b6cd' };
export const colorValue = (name?: string) => name && Object.hasOwn(colors, name) ? colors[name as keyof typeof colors] : undefined;

export function selectedDraft(draft: SubagentDefinitionDraft) {
  return { ...draft, profile: 'selected' as const,
    tools: draft.tools ?? (draft.profile === 'selected' ? [] : presets[draft.profile]),
    policy: draft.policy ?? { enabled: true, inject: true, servers: {} } };
}

export function importRole(content: string) {
  const match = /^---\n([\s\S]*?)\n---[ \t]*\n([\s\S]*)$/u.exec(content.replace(/\r\n?/gu, '\n'));
  if (!match || content.includes('\0')) throw new Error('invalid');
  const meta = parse(match[1], { schema: 'core', maxAliasCount: 0 });
  const prompt = match[2].trim();
  const tools = typeof meta?.tools === 'string' ? meta.tools.split(',').map((item: string) => item.trim()) : meta?.tools ?? [];
  const name = meta?.['display-name'] ?? meta?.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || typeof meta.name !== 'string' ||
      typeof meta.description !== 'string' || !meta.description.trim() || meta.description.length > 240 ||
      !prompt || prompt.length > 12000 || (meta.model != null && typeof meta.model !== 'string') ||
      !Array.isArray(tools) || tools.length > 64 || tools.some(item => typeof item !== 'string' || item.length > 128)) throw new Error('invalid');
  return { name: meta.name.replace(/^custom:/u, '') as string, displayName: name, prompt, description: meta.description as string,
    model: (meta.model || null) as string | null, requested: tools as string[], tools: [] as string[], profile: 'selected' as const,
    policy: { enabled: false, servers: {}, inject: meta.injectAgentsMd === true,
      color: colorValue(meta.color) ? meta.color as string : undefined,
      effort: meta.model ? subagentEfforts.find(level => level === meta.effort) : undefined } };
}

export function exportRole(role: PersonalSubagent) {
  const fields = { name: role.slug, 'display-name': role.displayName, description: role.description, model: role.model ?? undefined,
    color: role.policy?.color, effort: role.policy?.effort, injectAgentsMd: role.policy?.inject ?? true, tools: role.tools };
  return `---\n${Object.entries(fields).filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n')}\n---\n${role.prompt}\n`;
}
