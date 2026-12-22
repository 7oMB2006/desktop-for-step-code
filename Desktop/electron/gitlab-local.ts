import { lstat, realpath } from 'node:fs/promises';
import type { GitLabRemote } from '../src/gitlab-contract';
import { git, remoteNames, remoteUrls } from './git-workbench-repo';
import { fail, gitlabOrigin, gitlabRepository, gitlabSha, gitlabText } from './gitlab-rest';

export function gitlabRemote(value: string): Omit<GitLabRemote, 'name'> | undefined {
  if (!value || /[\s\\%?#\u0000-\u001f\u007f]/u.test(value)) return;
  const scp = /^git@([^/:]+):(.+)$/iu.exec(value);
  const ssh = /^ssh:\/\/git@([^/:]+)(?::22)?\/(.+)$/iu.exec(value);
  const https = /^(https:\/\/[^/@]+)\/(.+)$/iu.exec(value);
  const source = scp ?? ssh ?? https;
  if (!source) return;
  const origin = gitlabOrigin(https ? source[1] : `https://${source[1]}`);
  const repository = source[2].replace(/\/$/u, '').replace(/\.git$/iu, '');
  return origin && gitlabRepository(repository) && gitlabText(repository) === repository ? { origin, repository } : undefined;
}

export async function gitlabLocal(worktree: string, chosen?: string) {
  const read = (args: string[]) => git(worktree, args).then(text => text.trimEnd(), () => undefined);
  const [rootPath, commonPath, branchPath, head, names] = await Promise.all([
    read(['rev-parse', '--show-toplevel']), read(['rev-parse', '--path-format=absolute', '--git-common-dir']),
    read(['symbolic-ref', '--quiet', 'HEAD']), read(['rev-parse', '--verify', 'HEAD^{commit}']),
    remoteNames(worktree).catch(() => []),
  ]);
  if (!rootPath || !commonPath) return;
  const checkedDirectory = async (path: string) => {
    const physical = await realpath(path, { encoding: 'utf8' });
    return (await lstat(physical)).isDirectory() ? physical : undefined;
  };
  const [root, commonDir] = await Promise.all([checkedDirectory(rootPath), checkedDirectory(commonPath)])
    .catch(() => [undefined, undefined]);
  if (!root || !commonDir) return;
  if (names.length > 50) return fail('TOO_MANY_REMOTES');
  const remotes = (await Promise.all(names.map(async (name): Promise<GitLabRemote | undefined> => {
    if (!name || name.startsWith('-') || name.length > 200 || /[\s\u0000-\u001f\u007f]/u.test(name) || gitlabText(name) !== name) return;
    const urls = await remoteUrls(root, name, false).catch(() => []);
    const target = urls.length === 1 ? gitlabRemote(urls[0]) : undefined;
    if (target) return { name, ...target };
  }))).filter((remote): remote is GitLabRemote => Boolean(remote));
  const current = chosen ? remotes.find(remote => remote.name === chosen) : remotes.length === 1 ? remotes[0] : undefined;
  return { root, commonDir, remotes, current,
    branch: branchPath?.startsWith('refs/heads/') ? branchPath.slice('refs/heads/'.length) : undefined,
    headSha: gitlabSha(head) ? head : undefined };
}
