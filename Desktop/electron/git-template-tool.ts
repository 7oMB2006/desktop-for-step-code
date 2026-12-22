import { redactDiffText } from '../src/review-source';
import { basename } from 'node:path';
import type { Preferences } from '../src/contracts';
import { normalizedWorkspaceKey } from '../src/workspace-key';
import { gitTemplateDefaults, gitTemplateFields, gitTemplatesFor, parseGitTemplates, type GitTemplateContext, type GitTemplateValues } from '../src/git-preferences';

export interface GitTemplateToolState {
  templates: GitTemplateValues;
  project: string;
}
const templateToolVariable = 'DFSC_GIT_TEMPLATE_DEFAULTS';

export function sessionGitTemplates(settings: Pick<Preferences, 'git' | 'workspaceNames'>, cwd: string, owner?: string | null) {
  const key = owner ? normalizedWorkspaceKey(owner, process.platform) : undefined;
  return gitTemplateToolEnvironment({
    templates: gitTemplatesFor(settings.git, key),
    project: (key && settings.workspaceNames?.[key]) || basename(owner ?? cwd),
  });
}

export function gitTemplateToolEnvironment(state: GitTemplateToolState): Record<string, string> {
  if (!Object.keys(state.templates).length) return { [templateToolVariable]: '' };
  const full = JSON.stringify(state);
  if (full.length <= 30_000) return { [templateToolVariable]: full };
  const { prBody: _prBody, ...templates } = state.templates;
  return { [templateToolVariable]: JSON.stringify({ project: state.project, templates }) };
}

function gitTemplateToolState(environment: NodeJS.ProcessEnv): GitTemplateToolState | undefined {
  const raw = environment[templateToolVariable];
  if (!raw || raw.length > 30_000) return undefined;
  try {
    const value = JSON.parse(raw) as { project?: unknown; templates?: unknown };
    if (typeof value.project !== 'string' || value.project.length > 1024) return undefined;
    return { project: value.project, templates: parseGitTemplates(value.templates) };
  } catch { return undefined; }
}

export function gitTemplateTool(environment: NodeJS.ProcessEnv) {
  const state = gitTemplateToolState(environment);
  if (!state) return undefined;
  const input = { type: 'string', maxLength: 512 };
  return {
    name: 'desktop_git_templates',
    label: 'Git templates',
    description: 'Read DFSC defaults for a new branch, commit message or pull request. Explicit task choices and repository rules take priority. This tool returns draft text.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { branch: input, issue: input, title: input, slug: input },
    },
    execute: async (_id: string, args: GitTemplateContext) => {
      const context: GitTemplateContext = { project: state.project };
      for (const field of ['branch', 'issue', 'title', 'slug'] as const) {
        const value = args?.[field];
        if (typeof value === 'string' && value.length <= 512 && !value.includes('\0')) context[field] = value;
      }
      const values = gitTemplateDefaults({ defaults: state.templates, projects: {} }, undefined, context);
      const result = Object.fromEntries(gitTemplateFields.filter(field => values[field]).map(field => [field, redactDiffText(values[field]!)]));
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    },
  };
}
