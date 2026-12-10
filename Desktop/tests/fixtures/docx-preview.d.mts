export const png: Buffer;
export function imageSvg(external?: string): string;
export function createZip(entries: readonly (readonly [string, string | Buffer])[]): Buffer;
export function createDocx(options?: { external?: string; header?: string; drawingImage?: string | Buffer; imageExtension?: string; body?: string }): Buffer;
