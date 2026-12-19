import type { PluginFrontendEntry } from '../src/capabilities';
export const FRONTEND_HTML_LIMIT: number;
export function parseFrontends(value: unknown): PluginFrontendEntry[];
export function readFrontendPackage(root: string, fingerprint: string, id: string): Promise<{
  entry: PluginFrontendEntry;
  assets: Map<string, { data: Buffer; contentType: string }>;
}>;
export function frontendAssetPath(address: string, host: string): string | undefined;
export function frontendAssetResponse(request: Request, asset: { data: Buffer; contentType: string }): Response;
