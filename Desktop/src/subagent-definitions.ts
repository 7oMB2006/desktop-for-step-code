export type SubagentToolProfile = 'read' | 'command' | 'edit';
export type SubagentDefinitionDraft = {
  slug: string;
  displayName: string;
  description: string;
  prompt: string;
  model: string | null;
  profile: SubagentToolProfile;
};

type Definition = Pick<SubagentDefinitionDraft, 'description' | 'prompt' | 'model'> & {
  id: string;
  tools: string[] | null;
};

export type PersonalSubagent = Definition & SubagentDefinitionDraft & { source: 'personal'; revision: string };
export type PluginNameSource = 'author' | 'compatibility';
export type SubagentDefinition = PersonalSubagent |
  (Definition & { source: 'builtin' | 'file' }) |
  (Definition & { source: 'plugin'; pluginId: string; displayName?: string; displayNameSource?: PluginNameSource;
    aliases?: string[]; aliasesSource?: PluginNameSource });
export type SubagentDefinitionCatalog = {
  available: boolean;
  nameMappingAvailable?: boolean;
  pluginAuthorityAvailable?: boolean;
  roles: SubagentDefinition[];
};

export function conflictingSubagentNames(names: readonly string[], otherNames: readonly string[]): string[] {
  const key = (name: string) => name.trim().normalize('NFC').toLowerCase();
  const others = new Set(otherNames.map(key));
  const seen = new Set<string>();
  return names.filter(name => {
    const normalized = key(name);
    if (!normalized || !others.has(normalized) || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
}
