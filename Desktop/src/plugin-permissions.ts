export type PluginCaller = 'frontend' | 'agent' | 'background';
export type PluginDecision = 'ask' | 'deny' | 'session' | 'allow';
export type PluginLimits = Partial<Record<'requests' | 'outputTokens' | 'audioSeconds' | 'characters' | 'costMicros', number>>;
export type PluginUsage = { day: string; used: PluginLimits; limits: PluginLimits };
export type PluginPermissionSnapshot = {
  localStorage?: { preferences: number | null; data?: number | null; cache?: number | null; running: boolean };
  revision: string; usage: PluginUsage; storage: boolean; shared: boolean;
  backgroundAdjustments?: boolean;
  channel?: string; region?: string;
  rows: { id: string; entry: string; caller: PluginCaller; capability: string; model: string;
    destination?: string; shared: boolean; decision?: PluginDecision }[];
};
export type PluginPermissionRequest = { ref: string } & (
  { action: 'read'; measure?: true } | { revision: string } & (
    { action: 'change'; id: string; decision: PluginDecision | 'reset' }
    | { action: 'revoke' | 'clear' }
    | { action: 'clear-data' | 'clear-cache' }
    | { action: 'budget'; limits: PluginLimits }
  )
);
