import type {
  FrontendError, FrontendEvent, FrontendInstruction, FrontendPermission, StorageScope,
} from '../../../Desktop/src/plugin-frontend-capabilities.mjs';
import type { Capability, HostRouting, Invocation, Results } from '../host-client/protocol.mjs';
export type PreferenceValue = string | number | boolean | null | PreferenceValue[] | { [key: string]: PreferenceValue };
export type PreferenceData = Record<string, PreferenceValue>;
export type PreferenceSnapshot = { revision: string; data: PreferenceData };

type Model = Exclude<Capability, 'model.video'>;
type AccountResult = {
  'account.voices': { channel: 'plan' | 'api'; region: 'cn' | 'oversea'; voices: { id: string; name: string }[] };
  'account.models': { channel: 'plan' | 'api'; region: 'cn' | 'oversea'; kind: 'authenticated-catalog'; accountModels: string[];
    capabilities: { capability: Model; models: string[] }[] };
  'account.usage': Pick<import('../../../Desktop/src/account-allowance.js').AccountAllowance,
    'status' | 'source' | 'fetchedAt' | 'observedAt' | 'expiresAt' | 'meters' | 'balance' | 'issue'> & { allowed?: boolean };
};
type AgentInput = {
  'agent.context': Record<string, never>;
  'agent.task': { title: string; fields?: FrontendInstruction['fields'] };
  'agent.message': { text: string };
  'agent.files': { text: string };
  'agent.frontend': { job: string; status: 'complete' | 'cancel' | 'error'; text?: string;
    files?: { name: string; text: string }[]; artifact?: string };
};
export type FrontendInput<K extends FrontendPermission> =
  K extends Model ? { model: string; parameters: Extract<Invocation, { capability: K }>['input'] }
    : K extends keyof AgentInput ? AgentInput[K] : Record<string, never>;
export type FrontendOutput<K extends FrontendPermission> =
  K extends 'model.tts' ? Results['model.tts'] & { artifact?: string }
    : K extends Model ? Results[K] : K extends keyof AccountResult ? AccountResult[K]
    : K extends 'agent.context' ? { connected: true; workspace: string }
    : K extends 'agent.frontend' ? { delivered: true }
    : { status: 'completed' | 'cancelled' | 'error' | 'disconnected'; output?: Omit<AgentInput['agent.frontend'], 'job' | 'artifact'> };
export type TextChoice = {
  selector: string; model: string; pool?: 'auxiliary' | 'decision';
  selection?: 'fixed' | 'default' | 'member';
};
export type FrontendContext = {
  version: 1;
  textChoices?: TextChoice[];
  permissions: { permission: FrontendPermission; state: 'granted' | 'denied' | 'ungranted' }[];
  instruction?: FrontendInstruction;
};
export type FrontendHost = {
  version: 1;
  context(): Promise<FrontendContext>;
  storage?: {
    read(scope: StorageScope): Promise<PreferenceSnapshot>;
    write(scope: StorageScope, revision: string, data: PreferenceData): Promise<PreferenceSnapshot>;
    delete(scope: StorageScope, revision: string): Promise<PreferenceSnapshot>;
  };
  requestPermission?(permission: FrontendPermission, model?: string): Promise<{ granted: true }>;
  bindings?: {
    read(): Promise<BindingState>;
    request(proposal: BindingProposal): Promise<BindingState>;
  };
  subscribe(listener: (event: FrontendEvent) => void): () => void;
  begin<K extends FrontendPermission>(permission: K,
    ...args: K extends keyof AccountResult | 'agent.context' ? [input?: FrontendInput<K>] : [input: FrontendInput<K>]):
    { id: string; result: Promise<FrontendOutput<K>>; cancel(): Promise<boolean> };
};
export type BindingProposal = {
  revision: string; mode: 'account' | 'independent' | 'paused' | 'routed';
  models?: Partial<Record<Capability, string>>; independentCapabilities?: Capability[];
};
export type BindingState = {
  revision: string; mode: BindingProposal['mode'] | null; status: string;
  routing?: HostRouting; configurationCurrent: boolean; accountMatches?: boolean;
  account?: { channel: 'plan' | 'api'; region: 'cn' | 'oversea' };
  source?: BindingState['account'] | { channel: 'service'; region: 'provider' };
  independentConfigured: boolean; independentTools: boolean;
  capabilities: { id: Capability; source: 'host' | 'independent' | 'off'; model?: string;
    independent: boolean; authorization?: 'required' | 'approved' | 'unavailable';
    candidates: string[]; textChoices?: TextChoice[]; available?: boolean; effective: boolean }[];
};
export class FrontendHostError extends Error {
  readonly code: FrontendError;
  constructor(code: FrontendError);
}
export function connectFrontendHost(bridge?: unknown): Promise<FrontendHost>;
