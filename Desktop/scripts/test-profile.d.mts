export function mkdtemp(prefix: string): Promise<string>;
export function removeTestProfile(profile: string): Promise<void>;
export function retainTestProfile(profile: string): string;
