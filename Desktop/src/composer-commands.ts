export interface ComposerCommand { name: string; description?: string; source?: string }

export function discoveryToken(value: string, end: number) {
  const before = value.slice(0, end);
  const standard = /(^|\s)([@/])([^\s@/]*)$/u.exec(before);
  if (standard) return { mode: standard[2] as '/' | '@', start: end - standard[3].length - 1, end, query: standard[3] };
  // A skill expands only at the start of a prompt. Never displace another command.
  if (/^\s*\//u.test(value)) return null;
  const skill = /(?:^|[\s\p{Script=Han}，。！？：；（])\$((?!\d)[\p{L}\p{N}_.:-]*)$/u.exec(before);
  if (!skill || /^[A-Z_][A-Z_0-9]*$/u.test(skill[1])) return null;
  return { mode: '$' as const, start: end - skill[1].length - 1, end, query: skill[1] };
}

export function skillMatches(command: ComposerCommand, query: string) {
  if (command.source !== 'skill' || !/^skill:\S+$/u.test(command.name)) return false;
  const name = command.name.slice(6).toLowerCase();
  if (!query || command.description?.toLowerCase().includes(query)) return true;
  let from = 0;
  for (const letter of query) {
    const at = name.indexOf(letter, from);
    if (at < 0) return false;
    from = at + letter.length;
  }
  return true;
}

export function insertSkill(draft: string, start: number, end: number, keyword: string) {
  const prefix = `${keyword} `;
  const left = draft.slice(0, start);
  const right = draft.slice(end);
  const overlap = (!left || /\s$/u.test(left)) && right.startsWith(' ') ? 1 : 0;
  return { text: prefix + left + right.slice(overlap), caret: prefix.length + left.length };
}

// The pinned runtime handles these commands in core, outside get_commands.
const coreCommands: ComposerCommand[] = [
  { name: 'status', source: 'desktop', description: 'View current session, model, permissions and account' },
  { name: 'plugin', source: 'desktop', description: 'Browse and manage upstream plugins and marketplaces' },
  { name: 'mcp', source: 'desktop', description: 'Manage MCP servers' },
  { name: 'skills', source: 'desktop', description: 'Manage installed Skills' },
  { name: 'clm', source: 'core', description: 'Inspect working context; on, off, diff or reset' },
  { name: 'clm-compact', source: 'core', description: 'Organize working context with optional retention instructions' },
];
const localCommands: ComposerCommand[] = [
  { name: 'trust', source: 'desktop', description: 'Approve project trust for future runtime launches' },
  { name: 'compact', source: 'desktop', description: 'Compact the current conversation with optional retention instructions' },
  { name: 'btw', source: 'desktop', description: 'Ask a temporary side question without interrupting the main task' },
  { name: 'todos', source: 'desktop', description: 'Open the current task plan and completed history in the right panel' },
];

export function isStatusCommand(message: string, attachments = 0, quotes = 0): boolean {
  return message.trim() === '/status' && attachments === 0 && quotes === 0;
}

export function desktopCommand(message: string, attachments = 0, quotes = 0) {
  if (attachments || quotes) return;
  const match = /^\/(status|usage|cron|compact|clm|workflows|btw|todos)(?:\s+([\s\S]*))?$/.exec(message.trim());
  if (!match) return;
  const name = match[1], args = match[2]?.trim() ?? '';
  if ((name === 'status' || name === 'cron' || name === 'clm' || name === 'workflows' || name === 'todos') && args) return;
  if (name === 'usage' && args && !['overview', 'account'].includes(args)) return;
  return { name, args };
}

export function desktopCommands(commands: ComposerCommand[]): ComposerCommand[] {
  const names = new Set([...coreCommands, ...localCommands].map(command => command.name));
  const catalog = [
    ...commands.filter(command => !command.name.startsWith('_desktop_') && !names.has(command.name)
      && !(command.name === 'init' && command.source === 'desktop')),
    ...coreCommands.map(command => ({ ...command })),
    ...localCommands.map(command => ({ ...command })),
  ];
  if (!catalog.some(command => command.name === 'init'))
    catalog.push({ name: 'init', source: 'desktop', description: 'Create project AI rules or check existing AGENTS.md without changing it' });
  return catalog;
}
