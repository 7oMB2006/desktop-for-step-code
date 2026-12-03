import type { HookFile, HookInstallation } from '../src/hooks-contract';

export function hasPluginHooks(root: string): Promise<boolean>;
export function readPluginHooks(root: string, expectedId?: string): Promise<{
  id: string; name: string; file: HookFile; modules: Map<string, Uint8Array>;
} | undefined>;
export function readInstalledPluginHooks(root: string, instances?: readonly string[]): Promise<HookInstallation[]>;
