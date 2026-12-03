import type { HookRuntimeAction, HookRuntimeDeclaration, HookRuntimeHandler, HookRuntimeScope, HookRuntimeOutput,
  HookRecord, HookOrigin, HookIntervention, HookObservation } from '../src/hook-runtime-contract';

export const hookOrigins: readonly HookOrigin[];
export const hookInterventions: readonly HookIntervention[];
export const hookObservations: readonly HookObservation[];
export const hookRuntimeActions: readonly HookRuntimeAction['kind'][];
export function hookId(value: unknown): value is string;
export function hookObject(value: unknown): value is Record<string, unknown>;
export function parseHookFieldNames(value: unknown): string[];
export function parseHookRuntimeDeclaration(value: unknown): HookRuntimeDeclaration;
export function hookRuntimeScope(handler: HookRuntimeHandler): HookRuntimeScope;
export function parseHookRuntimeScope(value: unknown): HookRuntimeScope;
export function parseHookRuntimeOutput(value: unknown, scope: HookRuntimeScope): HookRuntimeOutput;
export function parseHookRecord(value: unknown, fields?: readonly string[]): HookRecord;
