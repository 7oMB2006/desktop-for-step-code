import { readFile, rename, writeFile } from 'node:fs/promises';
import { initialQuickList, quickIcons, type QuickItem, type QuickList } from '../src/quick-commands';

type Stored = Omit<QuickList, 'items'> & { items: (QuickItem & { owner?: string })[] };
const invalid = () => { throw new Error('Invalid quick commands'); };
function validate(list: QuickList, stored: boolean) {
  if (!list || !Number.isSafeInteger(list.revision) || typeof list.hidden !== 'boolean'
    || !Array.isArray(list.items) || list.items.length > 1024) invalid();
  const ids = new Set<string>();
  for (const item of list.items) {
    if (!item || typeof item.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(item.id) || ids.has(item.id)
      || typeof item.project !== 'boolean' || !quickIcons.includes(item.icon)
      || typeof item.name !== 'string' || item.name.length > 60 || typeof item.text !== 'string' || item.text.length > 8192
      || (item.preset !== undefined ? !['overview', 'review', 'plan'].includes(item.preset) || item.id !== item.preset
        : !item.text.trim() || !item.name.trim())) invalid();
    if (stored && (item.project ? !('owner' in item && typeof item.owner === 'string' && item.owner) : 'owner' in item)) invalid();
    ids.add(item.id);
  }
}

export class QuickCommandStore {
  private queue = Promise.resolve();
  constructor(private file: string) {}

  request(owner?: string, update?: QuickList): Promise<QuickList> {
    const pending = this.queue.then(() => this.access(owner, update));
    this.queue = pending.then(() => {}, () => {});
    return pending;
  }

  private async access(owner?: string, update?: QuickList): Promise<QuickList> {
    const raw = await readFile(this.file, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const current: Stored = raw === undefined ? initialQuickList() : JSON.parse(raw);
    validate(current, true);
    const visible = (item: Stored['items'][number]) => !item.project || item.owner === owner;
    if (update !== undefined) {
      validate(update, false);
      if (update.revision !== current.revision) throw new Error('Quick commands changed');
      const incoming = update.items.map(({ id, name, text, icon, project, preset }) => {
        if (project && !owner) invalid();
        return { id, name, text, icon, project, preset, ...(project ? { owner } : {}) };
      });
      // Preserve hidden projects' relative positions when the visible list is reordered.
      let index = 0;
      current.items = current.items.flatMap(item => !visible(item) ? [item]
        : index < incoming.length ? [incoming[index++]] : []).concat(incoming.slice(index));
      current.hidden = update.hidden;
      current.revision++;
      validate(current, true);
      const contents = JSON.stringify(current);
      if (Buffer.byteLength(contents) > 4 * 1024 * 1024) invalid();
      const temp = `${this.file}.tmp`;
      await writeFile(temp, contents, { mode: 0o600, flush: true });
      await rename(temp, this.file);
    }
    return { revision: current.revision, hidden: current.hidden,
      items: current.items.filter(visible).map(({ owner: _, ...item }) => item) };
  }
}
