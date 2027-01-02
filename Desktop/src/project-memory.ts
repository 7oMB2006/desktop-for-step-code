export const memoryLimits = { title: 80, fact: 640, when: 160, entries: 240, requestsPerHour: 12 } as const;
export const memoryKinds = ['decision', 'preference', 'lesson'] as const;
export type MemoryKind = typeof memoryKinds[number];
export interface MemoryPolicy {
  // An empty list means disabled. Each source binds a provider, endpoint and credential generation.
  sources: string[];
  learn: 'local' | string;
}
export interface SessionMemoryPolicy { read: boolean; contribute: boolean }
export interface MemoryFact {
  kind: MemoryKind;
  title: string;
  fact: string;
  when: string;
}
// Only these closed values may cross a project boundary. The extractor never chooses a scope.
export const personalChoices = {
  language: ['中文', '英文'],
  detail: ['简洁', '详细'],
  format: ['分点', '段落'],
} as const;
export type PersonalTopic = keyof typeof personalChoices;
export interface MemoryEntry extends MemoryFact {
  id: string;
  status: 'approved' | 'pending' | 'blocked';
  source: 'manual' | 'local' | 'model';
  sessionId?: string;
  created: number;
  updated: number;
  expires?: number;
  version: number;
}
export interface MemoryScope { ref: string; label: string; directory: string }
export interface ManagedMemory extends MemoryEntry {
  target: string;
  project?: string;
  personal?: PersonalTopic;
  detached?: boolean;
}
export type MemoryModel = Pick<import('./model-services').TextResource,
  'ref' | 'source' | 'provider' | 'providerName' | 'providerBrand' | 'model' | 'name' | 'billing' | 'destination'> & {
    api: import('./contracts').ProviderApi;
    learningDestination?: string;
    conversationRef?: string;
  };
export interface MemoryView {
  ref: string;
  revision: string;
  policy: MemoryPolicy;
  models: MemoryModel[];
  currentModel?: string;
  session?: SessionMemoryPolicy & { id: string };
  draft?: SessionMemoryPolicy & { id: string };
  entries: ManagedMemory[];
  last?: { at: number; event: 'brief' | 'saved' | 'unavailable' | 'skipped' | 'learning' | 'unchanged'; count: number };
}
export type MemoryEdit =
  | { action: 'policy'; policy: MemoryPolicy }
  | { action: 'session'; sessionId: string; policy: SessionMemoryPolicy }
  | { action: 'draft'; draftId: string; policy: SessionMemoryPolicy }
  | { action: 'save'; target: string; id: string; value: MemoryFact; days: 0 | 30 | 90 }
  | { action: 'delete'; target: string; id: string }
  | { action: 'clear' };
export type MemoryChange = MemoryEdit & { ref: string; revision: string };
export interface ProjectMemoryBridge {
  projectMemory(view?: 'library'): Promise<MemoryView>;
  changeProjectMemory(change: MemoryChange, view?: 'library'): Promise<MemoryView>;
}
