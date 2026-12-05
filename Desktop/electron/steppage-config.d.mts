import type { SiteIssue } from '../src/contracts';

export function stepPageWorkbenchAccess(servers: Record<string, unknown>, bundlePath: string,
  platform?: NodeJS.Platform): { key: string } | { issue: SiteIssue };
