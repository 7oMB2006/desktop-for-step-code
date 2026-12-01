export const gitTemplateFields = ['branchName', 'commitMessage', 'prTitle', 'prBody'] as const;
export type GitTemplateField = typeof gitTemplateFields[number];
export type GitTemplateValues = Partial<Record<GitTemplateField, string>>;
export interface GitPreferences {
  defaults: GitTemplateValues;
  projects: Record<string, GitTemplateValues>;
}
export interface GitTemplateContext {
  project?: string;
  branch?: string | null;
  issue?: string;
  title?: string;
  slug?: string;
}

const placeholders = ['project', 'branch', 'issue', 'title', 'slug'] as const;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseGitTemplates(raw: unknown): GitTemplateValues {
  if (!isObject(raw)) throw new Error('Invalid Git templates');
  const values: GitTemplateValues = {};
  for (const field of gitTemplateFields) {
    const value = raw[field];
    if (value === undefined) continue;
    const singleLine = field === 'branchName' || field === 'prTitle';
    if (typeof value !== 'string' || value.length > (field === 'prBody' ? 24_000 : field === 'commitMessage' ? 4_000 : 240)
      || value.includes('\0') || (singleLine && /[\r\n]/.test(value))) throw new Error('Invalid Git template');
    for (const match of value.matchAll(/\{\{([^{}]*)\}\}/g)) {
      if (!placeholders.some(name => name === match[1])) throw new Error('Unknown Git template placeholder');
    }
    if (value.trim()) values[field] = value;
  }
  return values;
}

export function normalizeGitPreferences(raw: unknown): GitPreferences {
  const settings: GitPreferences = { defaults: {}, projects: {} };
  if (!isObject(raw)) return settings;
  try { settings.defaults = parseGitTemplates(raw.defaults); } catch { /* Keep valid project overrides. */ }
  if (!isObject(raw.projects)) return settings;
  for (const [project, value] of Object.entries(raw.projects).slice(0, 1000)) {
    if (['__proto__', 'constructor', 'prototype'].includes(project)) continue;
    try { settings.projects[project] = parseGitTemplates(value); } catch { /* Ignore invalid saved templates. */ }
  }
  return settings;
}

export function gitTemplatesFor(settings: GitPreferences | undefined, project?: string): GitTemplateValues {
  return { ...settings?.defaults, ...(project ? settings?.projects[project] : undefined) };
}

export function gitTemplateDefaults(
  settings: GitPreferences | undefined, project: string | undefined, context: GitTemplateContext,
  explicit: GitTemplateValues = {},
): GitTemplateValues {
  const templates = gitTemplatesFor(settings, project);
  const values: GitTemplateValues = {};
  for (const field of gitTemplateFields) {
    if (explicit[field] !== undefined) {
      values[field] = explicit[field];
      continue;
    }
    const template = templates[field];
    if (template === undefined) continue;
    const matches = [...template.matchAll(/\{\{(project|branch|issue|title|slug)\}\}/g)];
    if (field === 'branchName' && matches.some(match => !context[match[1] as keyof GitTemplateContext])) continue;
    const lines = context.issue ? template : template.split('\n').filter(line => !line.includes('{{issue}}')).join('\n');
    const resolved = lines.replace(/\{\{(project|branch|issue|title|slug)\}\}/g,
      (_pattern, name: keyof GitTemplateContext) => context[name] ?? '').trim();
    if (resolved) values[field] = resolved;
  }
  return values;
}
