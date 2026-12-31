import type { ExecFileException } from 'node:child_process';

export type MarketplaceExecutor = (
  command: string, args: string[],
  options: { timeout: number; signal?: AbortSignal; windowsHide: boolean; encoding: 'utf8'; maxBuffer: number },
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
) => unknown;
export function marketplaceGit(path: string, args: string[], signal?: AbortSignal,
  execute?: MarketplaceExecutor, timeout?: number): Promise<string>;
export function refreshGitMarketplace(path: string, signal: AbortSignal | undefined, options: {
  origin: string; cache: string; offline?: boolean; execute?: MarketplaceExecutor; timeout?: number;
  validate(path: string, official: boolean): Promise<void>; checkPath(path: string): Promise<string>;
}): Promise<string>;
