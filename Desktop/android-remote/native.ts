import type { Connection, Operation, Operations, RemoteTransport } from './transport';

const protocol = 'dfsc-android-workbench-v1';
type Response = { type: 'result'; id: number; value?: unknown; error?: string };
type NativeEvent = Response | { type: 'connection'; state: Connection } | { type: 'back' };

export function nativeTransport(): RemoteTransport {
  let port: MessagePort | undefined;
  let connection: Connection | undefined;
  let back: (() => boolean) | undefined;
  let sequence = 0;
  const listeners = new Set<(value: Connection) => void>();
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timeout: number }>();
  function authorize(event: MessageEvent) {
    if (port || event.data !== protocol || event.ports.length !== 1) return;
    port = event.ports[0];
    window.removeEventListener('message', authorize);
    port.onmessage = event => {
      let message: NativeEvent;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'connection') {
        connection = message.state;
        for (const listener of listeners) listener(connection);
      } else if (message.type === 'result') {
        const waiting = pending.get(message.id);
        if (!waiting) return;
        pending.delete(message.id);
        clearTimeout(waiting.timeout);
        if (message.error) waiting.reject(new Error(message.error));
        else waiting.resolve(message.value);
      } else if (message.type === 'back') transmit({ type: 'back-result', handled: back?.() ?? false });
    };
  }
  window.addEventListener('message', authorize);
  const transmit = (data: object) => port?.postMessage(JSON.stringify(data));
  return {
    request<K extends Operation>(action: K, input: Operations[K][0]) {
      return new Promise<Operations[K][1]>((resolve, reject) => {
        if (!port || pending.size >= 8) { reject(new Error('cancelled')); return; }
        const id = ++sequence;
        const timeout = window.setTimeout(() => {
          pending.delete(id);
          reject(new Error('unavailable'));
        }, action === 'saveOutput' ? 180_000 : action === 'usage' || action === 'scheduleWrite' ? 50_000 : 40_000);
        pending.set(id, { resolve: value => resolve(value as Operations[K][1]), reject, timeout });
        transmit({ type: 'request', action, id, input });
      });
    },
    subscribe(update) {
      listeners.add(update);
      if (connection) update(connection);
      return () => { listeners.delete(update); };
    },
    back(handle) { back = handle; return () => { if (back === handle) back = undefined; }; },
    presented(id) { transmit({ type: 'presented', id }); },
  };
}
