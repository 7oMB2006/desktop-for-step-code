export const acceptanceContract: 'dfsc-desktop-acceptance-v1';
export function desktopAcceptanceMode(env: NodeJS.ProcessEnv, machine: string): 'gui' | 'background' | 'foreground' | 'isolated-ci';
