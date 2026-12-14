export function hookFixtureWasm(result?: unknown, options?: {
  raw?: string | Uint8Array;
  pointer?: number;
  length?: number;
  allocation?: number;
  memoryFlags?: number;
  pages?: number;
  imported?: boolean;
  start?: boolean;
  mode?: 'spin' | 'trap' | 'echo' | 'branch';
  resultType?: number;
  cases?: { tokens: string[]; response: unknown }[];
}): Buffer;
