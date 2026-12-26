import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fail, githubSha, validRepo } from './github-rest';

const run = promisify(execFile);

// Only the temporary bare repository ever runs authenticated Git. Do not load
// user/project config, hooks, credential helpers, URL rewrites or trace settings.
export async function pushGitHub(parent: string, commonDir: string, repository: string, branch: string,
  sha: string, check: () => Promise<string>, execute = run) {
  if (!validRepo(repository) || !githubSha.test(sha) || !branch || /[\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(branch))
    return fail('BAD_INPUT');
  const cwd = await mkdtemp(join(parent, 'push-'));
  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|PATHEXT|COMSPEC)$/i.test(name)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(cwd, 'empty'), HOME: cwd,
    GIT_ALLOW_PROTOCOL: 'https', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
  const git = (args: string[]) => execute('git', args, { cwd, env: { ...env }, windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024 });
  try {
    const ref = `refs/heads/${branch}`;
    await git(['check-ref-format', ref]);
    await git(['init', '--bare', '--template=', '.']);
    env.GIT_ALTERNATE_OBJECT_DIRECTORIES = join(commonDir, 'objects');
    await git(['cat-file', '-e', `${sha}^{commit}`]);
    const token = await check();
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
    try {
      await git(['-c', 'http.followRedirects=false', 'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no',
        `https://github.com/${repository}.git`, `${sha}:${ref}`]);
    } catch (error) {
      const { stderr = '', stdout = '' } = error as { stderr?: string; stdout?: string };
      if (/403|401|denied|authentication failed/i.test(stderr)) return fail('PUSH_FORBIDDEN');
      if (/rejected|non-fast-forward|fetch first/i.test(`${stdout}\n${stderr}`)) return fail('PUSH_REJECTED');
      return 'unknown' as const;
    }
    return 'succeeded' as const;
  } finally { await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined); }
}
