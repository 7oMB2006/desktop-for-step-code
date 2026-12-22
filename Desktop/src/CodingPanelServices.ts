import { createContext, useContext } from 'react';
import type { DesktopBridge } from './contracts';
import type { NativeRef, PanelRequest, PanelValues } from './worker-management';

type Services = Pick<DesktopBridge, 'summary' | 'contextMessages' | 'repositoryDiff' | 'repositoryFileDiff' |
  'reviewMenu' | 'btwAsk' | 'btwCancel' | 'btwClear' | 'copyText' | 'onEvent' | 'backgroundAgents' |
  'stopBackgroundAgent' | 'replyBackgroundAgent'>;

export const CodingPanelServices = createContext<Services | undefined>(undefined);
export function usePanelServices() { return useContext(CodingPanelServices) ?? window.desktop; }

export function takeoverServices(bridge: DesktopBridge, ref: NativeRef) {
  async function call<Q extends PanelRequest>(request: Q): Promise<PanelValues[Q['action']]> {
    const result = await bridge.workerNative({ ...ref, type: 'panel', request });
    if (result.type !== 'panel') throw new Error('worker:stale');
    return result.value as PanelValues[Q['action']];
  }
  return {
    summary: () => call({ action: 'summary' }),
    contextMessages: () => call({ action: 'context' }),
    repositoryDiff: (_, base = '') => call({ action: 'diff', base }),
    repositoryFileDiff: (_, base, path) => call({ action: 'patch', base, path }),
    reviewMenu: (_, kind, selected, { x, y }) => call({ action: 'menu', kind, selected, x, y }),
    backgroundAgents: () => call({ action: 'agents' }),
    stopBackgroundAgent: (_, __, laneId) => call({ action: 'stopAgent', laneId }),
    replyBackgroundAgent: async () => { throw new Error('worker:unavailable'); },
    copyText: bridge.copyText,
    btwAsk: ({ scopeId, requestId, question }) => call({ action: 'ask', scopeId, requestId, question }),
    btwCancel: ({ scopeId, requestId }) => call({ action: 'cancel', scopeId, requestId }),
    btwClear: ({ scopeId }) => call({ action: 'clear', scopeId }),
    onEvent: callback => bridge.onWorkerBtw!(ref.generation, callback),
    preview: path => call({ action: 'file', path }),
  } satisfies Services & { preview(path: string): Promise<PanelValues['file']> };
}
