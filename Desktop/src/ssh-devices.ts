import { useCallback, useEffect, useRef, useState } from 'react';
import type { SshCatalog, SshConnection, SshWorkspaceBridge } from './ssh-workspace';
import { sshErrorCode } from './ssh-action-journal';

type Device = {
  connection?: SshConnection;
  catalog?: SshCatalog;
  connecting?: boolean;
  lost?: boolean;
  retry?: number;
  error?: string;
  token?: symbol;
  attempts?: number;
  since?: number;
  stale?: boolean;
  managed?: boolean;
};
const backoff = [2000, 5000, 15000, 30000, 60000];
export function retryDelay(code: string, attempt: number) {
  if (!['SSH_DISCONNECTED', 'SSH_UNREACHABLE', 'SSH_REQUEST_TIMEOUT'].includes(code)) return undefined;
  return backoff[Math.min(attempt, backoff.length - 1)];
}

export function needsHostStart(device?: Device) {
  return device?.managed && device.error === 'SSH_HOST_NOT_RUNNING';
}

export function useSshDevices(bridge: SshWorkspaceBridge | undefined) {
  const [devices, render] = useState(new Map<string, Device>());
  const current = useRef(devices);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const polls = useRef(new Map<string, { timer?: ReturnType<typeof setTimeout> }>());
  const update = useCallback((id: string, patch: Partial<Device>) => {
    const next = new Map(current.current);
    next.set(id, { ...next.get(id), ...patch });
    current.current = next;
    render(next);
  }, []);
  const refreshCatalog = useCallback(async function read(connection: SshConnection) {
    const { hostId, id, epoch } = connection;
    const same = () => current.current.get(hostId)?.connection === connection;
    if (!bridge || !same()) return;
    clearTimeout(polls.current.get(hostId)?.timer);
    const token: { timer?: ReturnType<typeof setTimeout> } = {};
    polls.current.set(hostId, token);
    try {
      const catalog: SshCatalog = [];
      if (connection.catalog) catalog.push(...await bridge.call(id, 'project.catalog', { epoch }));
      else {
        for (const project of await bridge.call(id, 'project.list', { epoch })) {
          if (!same() || polls.current.get(hostId) !== token) return;
          catalog.push({ ...project, sessions: await bridge.call(id, 'session.list', { epoch, projectId: project.id }) });
        }
      }
      if (same() && polls.current.get(hostId) === token) update(hostId, { catalog, stale: false, error: undefined });
    } catch (error) {
      if (same() && polls.current.get(hostId) === token) update(hostId, { error: sshErrorCode(error) });
    } finally {
      if (same() && polls.current.get(hostId) === token)
        token.timer = setTimeout(() => void read(connection), connection.catalog ? 4000 : 30000);
    }
  }, [bridge, update]);
  const connect = useCallback(async function attach(hostId: string, attempt = 0) {
    const device = current.current.get(hostId);
    if (!bridge || !hostId || device?.connecting || device?.connection || (attempt > 0 && !device?.retry)) return;
    clearTimeout(timers.current.get(hostId));
    const token = Symbol();
    update(hostId, { token, connecting: true, retry: undefined, error: undefined });
    try {
      const connection = await bridge.connect(hostId, attempt > 0 && device?.managed);
      if (current.current.get(hostId)?.token !== token) {
        if (!current.current.get(hostId)?.connecting && current.current.get(hostId)?.connection?.id !== connection.id)
          await bridge.disconnect(connection.id).catch(() => {});
        return;
      }
      update(hostId, { connecting: false, connection, lost: false, stale: true, managed: connection.managed, attempts: attempt, since: Date.now() });
      void refreshCatalog(connection);
    } catch (error) {
      if (current.current.get(hostId)?.token !== token) return;
      const code = sshErrorCode(error);
      const delay = attempt ? retryDelay(code, attempt) : undefined;
      update(hostId, { connecting: false, error: delay ? undefined : code, retry: delay });
      if (delay) timers.current.set(hostId, setTimeout(() => void attach(hostId, attempt + 1), delay));
    }
  }, [bridge, refreshCatalog, update]);
  const disconnect = useCallback(async (hostId: string, expectedId?: string) => {
    const device = current.current.get(hostId);
    if (expectedId && device?.connection?.id !== expectedId) return false;
    clearTimeout(timers.current.get(hostId));
    clearTimeout(polls.current.get(hostId)?.timer);
    update(hostId, { token: undefined, connection: undefined, lost: false, connecting: false, retry: undefined, error: undefined, stale: false });
    try {
      if (device?.connection) await bridge?.disconnect(device.connection.id);
      return true;
    } catch (error) {
      if (!current.current.get(hostId)?.token) update(hostId, { error: sshErrorCode(error) });
      return false;
    }
  }, [bridge, update]);
  useEffect(() => {
    if (!bridge) return;
    const unsubscribe = bridge.onDisconnected((id, reason) => {
      for (const [hostId, device] of current.current) {
        if (device.connection?.id !== id) continue;
        clearTimeout(polls.current.get(hostId)?.timer);
        const attempts = !device.stale && Date.now() - (device.since ?? 0) >= 30000 ? 0 : device.attempts ?? 0;
        const delay = retryDelay(reason, attempts);
        update(hostId, { connection: undefined, stale: false, lost: true, retry: delay, error: delay ? undefined : reason });
        if (delay) timers.current.set(hostId, setTimeout(() => void connect(hostId, attempts + 1), delay));
      }
    });
    return () => {
      unsubscribe();
      for (const timer of timers.current.values()) clearTimeout(timer);
      for (const poll of polls.current.values()) clearTimeout(poll.timer);
      current.current = new Map();
    };
  }, [bridge, connect, update]);
  return { devices, connect, disconnect, refreshCatalog, dismissDeviceError: (id: string) => update(id, { error: undefined }) };
}
