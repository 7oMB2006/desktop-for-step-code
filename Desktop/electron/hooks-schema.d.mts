import type { HookFile, HookRule } from '../src/hooks-contract';
export function hookActionParts(value: unknown): { pluginId: string; actionId: string } | undefined;
export function parseHookRule(value: unknown): HookRule;
export function parseHookFile(value: unknown, owner?: string): HookFile;
