export const acceptanceContract = 'dfsc-desktop-acceptance-v1';

export function desktopAcceptanceMode(env, machine) {
  const mode = env.DESKTOP_ACCEPTANCE_MODE;
  if (!env.DESKTOP_TEST_USER_DATA) {
    if (mode !== undefined) throw new Error('Desktop acceptance requires an isolated DESKTOP_TEST_USER_DATA profile');
    return 'gui';
  }
  if (mode === undefined || mode === 'background') return 'background';
  if (mode === 'isolated-ci') {
    if (env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted') return mode;
    throw new Error('isolated-ci is only for GitHub-hosted runners without a user desktop');
  }
  if (mode !== 'foreground') throw new Error('Invalid DESKTOP_ACCEPTANCE_MODE; expected background, foreground or isolated-ci');

  let approval;
  try { approval = JSON.parse(env.DESKTOP_ACCEPTANCE_FOREGROUND_APPROVAL ?? ''); } catch {}
  if (typeof approval?.machine !== 'string' || approval.machine.toLowerCase() !== machine.toLowerCase()
    || typeof approval.reason !== 'string' || !approval.reason.trim()
    || !Number.isSafeInteger(approval.estimatedMinutes) || approval.estimatedMinutes < 1 || approval.estimatedMinutes > 120) {
    throw new Error('Foreground acceptance needs explicit approval for this run and a matching machine, reason and estimatedMinutes');
  }
  return mode;
}
