export const profiles = ['default', 'explorer', 'reviewer', 'validator', 'repair'] as const;
export type InstructionModule = {
  id: string; name: string; content: string; automatic: boolean;
  // null is local only. An empty list never means "all".
  workers: string[] | null;
};
export type InstructionSettings = { version: 1; modules: InstructionModule[]; selections: Record<string, string[]> };
export type InstructionDocument = InstructionSettings & { revision: string };
export type InstructionTarget = { runtimeId: string; sessionId: string } | { taskId: string; binding: string; attemptId: string; generation?: string };
export type InstructionStatus = { loaded?: string[]; automatic: boolean; choices: { id: string; name: string; selected: boolean }[]; revision: string };
export const defaults = (): InstructionSettings => ({ version: 1, selections: {}, modules: [
  { id: 'common', name: 'common', content: '', automatic: true, workers: ['*'] },
  { id: 'worker', name: 'worker', content: '', automatic: false, workers: ['*'] },
] });
export function moduleName(name: string, zh: boolean) {
  return name === 'personal' ? zh ? '个人' : 'Personal' : name === 'common' ? zh ? '通用' : 'Common'
    : name === 'worker' ? zh ? '百工' : 'Workers' : name;
}
