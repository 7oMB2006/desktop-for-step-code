export const managedHookAbi = 'wasm-json-v1';
export const hookModuleBytes = 256 * 1024;
export const hookInputBytes = 16 * 1024;
export const hookOutputBytes = 8 * 1024;
export const hookScriptBytes = 128 * 1024;
export const hookMemoryPages = 128;
export const hookTableEntries = 1024;
export const hookManagedDeadlineMs = 1500;

export type HookRunnerFailure = 'invalid-module' | 'invalid-input' | 'invalid-output' | 'process-failed' | 'release-unconfirmed'
  | 'stale-script' | 'invalid-script' | 'unavailable' | 'busy' | 'aborted' | 'timed-out' | 'resource-limit';

export class HookRunnerError extends Error {
  constructor(readonly code: HookRunnerFailure) {
    super(`hooks:runner:${code}`);
    this.name = 'HookRunnerError';
  }
}

export const hookWorkerExit = {
  invalidModule: 21, invalidInput: 22, invalidOutput: 23, failed: 24, deadline: 25,
} as const;

// Windows supervisor statuses; only the helper can attest release of the private Job.
export const windowsHookExit = { complete: 41, cancelled: 42, failed: 43, notStarted: 44 } as const;
