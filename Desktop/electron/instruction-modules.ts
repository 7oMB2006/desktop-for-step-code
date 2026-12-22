import { createHash } from 'node:crypto';
import { defaults, profiles, type InstructionSettings, type InstructionDocument } from '../src/instruction-modules';
import { GlobalInstructionsStore } from './global-instructions';

function invalid(): never { throw new Error('GLOBAL_INSTRUCTIONS_INVALID'); }
const text = (s: unknown, length: number) => typeof s === 'string' && s.length <= length && !s.includes('\0');
function validate(config: InstructionSettings) {
  const { modules, selections } = config;
  if (config.version !== 1 || !Array.isArray(modules) || modules.length < 2 || modules.length > 34
    || !selections || typeof selections !== 'object' || Array.isArray(selections)) invalid();
  const names = new Set(['personal']), ids = new Set<string>();
  let length = 0;
  for (const [i, item] of modules.entries()) {
    const { id, name, content, automatic, workers } = item;
    if (!text(content, 12000) || !text(name, 48) || !name.trim() || name !== name.trim() || names.has(name)
      || ids.has(id) || typeof automatic !== 'boolean' || typeof id !== 'string'
      || (i < 2 ? id !== ['common', 'worker'][i] || name !== id || automatic !== !i
        || !Array.isArray(workers) || workers.length !== 1 || workers[0] !== '*'
        : !/^[a-f0-9-]{36}$/u.test(id) || workers !== null && (!Array.isArray(workers)
          || workers.length > 256 || workers.some(p => typeof p !== 'string' || !profiles.some(key => key === p)
            && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(p))))) invalid();
    names.add(name); ids.add(id);
    length += content.length;
  }
  if (length > 12000 || Object.keys(selections).length > 2000) invalid();
  for (const [key, values] of Object.entries(selections)) {
    if (!/^[a-f0-9]{64}$/u.test(key) || !Array.isArray(values) || values.length > 32
      || values.some(id => !ids.has(id) || id === 'common' || id === 'worker')) invalid();
  }
  return config;
}

export class InstructionModules {
  private store: GlobalInstructionsStore;
  constructor(root: string) { this.store = new GlobalInstructionsStore(root, true); }
  async read(): Promise<InstructionDocument> {
    const { content, revision } = await this.store.read();
    const config = revision === 'missing' ? defaults() : validate(JSON.parse(content));
    return { ...config, revision };
  }
  private async write(config: InstructionSettings, revision: string) {
    await this.store.save(JSON.stringify(validate(config)), revision);
    return this.read();
  }
  async save(modules: InstructionSettings['modules'], revision: string) {
    const current = await this.read();
    const selections = Object.fromEntries(Object.entries(current.selections)
      .map(([key, values]) => [key, values.filter(id => modules.some(m => m.id === id))]));
    return this.write({ version: 1, modules, selections }, revision);
  }
  private key(session: string) { return createHash('sha256').update(session).digest('hex'); }
  async select(session: string, ids: string[] | null, revision: string, current = () => true) {
    const { selections, modules } = await this.read();
    if (!current()) invalid();
    if (ids === null) delete selections[this.key(session)];
    else selections[this.key(session)] = ids;
    return this.write({ version: 1, modules, selections }, revision);
  }
  async resolve(target: { worker: string } | { local?: string }) {
    const { modules, selections, revision } = await this.read();
    const selected = 'local' in target && target.local ? selections[this.key(target.local)] : undefined;
    const enabled = (m: typeof modules[number]) => m.id === 'common' || (selected ? selected.includes(m.id) : m.automatic);
    const active = modules.filter(m => m.content.trim() && ('worker' in target
      ? m.workers?.some(p => p === '*' || p === target.worker) : enabled(m)));
    return { revision, automatic: !selected, names: active.map(m => m.name), prompt: active.map(m => m.content).join('\n\n'),
      choices: 'worker' in target ? [] : modules.slice(2).map(m => ({ id: m.id, name: m.name, selected: enabled(m) })) };
  }
}
