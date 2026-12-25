import type { SshTerminalSnapshot } from './ssh-workspace';

type QueuedWrite = { terminalId: string; data: string; finish: () => void };

export function createSshTerminalInput(
  read: () => Promise<SshTerminalSnapshot[]>,
  send: (terminalId: string, seq: number, data: string) => Promise<unknown>,
  onUnconfirmed: () => void,
) {
  const latest = new Map<string, number>();
  let active = false;
  let generation = 0;
  let recovering = false;
  let writing = false;
  let waiting: QueuedWrite[] = [];
  let listing: { generation: number; promise: Promise<SshTerminalSnapshot[]> } | undefined;

  const remember = ({ id, inputSeq }: Pick<SshTerminalSnapshot, 'id' | 'inputSeq'>) => {
    if (active && Number.isSafeInteger(inputSeq) && inputSeq >= 0)
      latest.set(id, Math.max(latest.get(id) ?? 0, inputSeq));
  };
  const list = () => {
    if (listing?.generation === generation) return listing.promise;
    const version = generation;
    const previous = [...latest.keys()];
    const promise = read().then(snapshots => {
      if (active && generation === version) {
        const remote = new Set(snapshots.map(item => item.id));
        for (const id of previous) if (!remote.has(id)) latest.delete(id);
        snapshots.forEach(remember);
        recovering = false;
      }
      return snapshots;
    }).finally(() => { if (listing?.promise === promise) listing = undefined; });
    listing = { generation: version, promise };
    return promise;
  };
  const discard = () => {
    const dropped = waiting;
    waiting = [];
    dropped.forEach(item => item.finish());
  };
  const drain = async () => {
    if (writing) return;
    writing = true;
    try {
      while (active && !recovering && waiting.length) {
        const { terminalId, data, finish } = waiting.shift()!;
        const version = generation;
        try {
          const previous = latest.get(terminalId);
          if (previous === undefined || previous === Number.MAX_SAFE_INTEGER) throw new Error('SSH terminal input state unavailable');
          const seq = previous + 1;
          await send(terminalId, seq, data);
          if (generation === version) remember({ id: terminalId, inputSeq: seq });
        } catch {
          if (active && generation === version) {
            // A list started before this error cannot confirm the current input position.
            generation++;
            recovering = true;
            discard();
            onUnconfirmed();
            void list().catch(() => {});
          }
        } finally { finish(); }
      }
    } finally { writing = false; }
  };
  const write = (terminalId: string, data: string) => {
    if (!active || recovering) return Promise.resolve();
    if (waiting.length + Number(writing) >= 32) return Promise.reject(new Error('SSH terminal input is busy'));
    return new Promise<void>(finish => {
      waiting.push({ terminalId, data, finish });
      void drain();
    });
  };
  const activate = () => {
    active = true;
    generation++;
    return () => {
      active = false;
      generation++;
      recovering = false;
      latest.clear();
      discard();
    };
  };
  return { activate, list, remember, write };
}
