export interface NativeStepMarketRevision {
  version: string;
  sha256: string;
  source: string;
}

export interface NativeStepMarketPackage {
  name: string;
  current: NativeStepMarketRevision;
  history: NativeStepMarketRevision[];
  sessionId?: string;
  enabled: boolean;
}

export interface NativeStepMarketSession {
  id: string;
  label: string;
  cwd: string;
  open: boolean;
}

export interface NativeStepMarketView {
  packages: NativeStepMarketPackage[];
  sessions: NativeStepMarketSession[];
}

export type NativeStepMarketAction =
  | { type: 'list' | 'install' }
  | { type: 'release'; sessionId: string }
  | { type: 'enable'; name: string; sha256: string; sessionId: string }
  | { type: 'select'; name: string; sha256: string; revision: string }
  | { type: 'disable' | 'uninstall' | 'runtimeFolder'; name: string; sha256: string };

export interface NativeStepMarketBridge {
  nativeStepMarket(action: NativeStepMarketAction): Promise<NativeStepMarketView | null>;
}
