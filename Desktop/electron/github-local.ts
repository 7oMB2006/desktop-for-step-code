import { lstat, realpath } from 'node:fs/promises';
import type { GitHubRemote } from '../src/github-contract';
import { fail, githubSha, validRepo } from './github-rest';
import { git, remoteNames, remoteUrls } from './git-workbench-repo';

// Use the workbench's no-network Git environment and the same effective
// author identity it uses to create its exact index commit.
const read = (cwd: string, args: string[]) => git(cwd, args).then(value => value.endsWith('\n') ? value.slice(0, -1) : value,
  () => undefined);
const publicLabel = (value: string) => value.replace(/(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{16,}/gu, '[redacted]').slice(0, 300);

export function githubRemote(value?: string): { repository: string; transport: 'https' | 'ssh' } | undefined {
  if (!value || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return undefined;
  const scp = /^git@github\.com:([^:]+)$/iu.exec(value);
  const url = /^(https:\/\/|ssh:\/\/git@)github\.com\/([^?#]+)$/iu.exec(value);
  const candidate = scp?.[1] ?? url?.[2];
  if (!candidate) return undefined;
  const repository = candidate.replace(/\.git$/iu, '');
  if (!validRepo(repository)) return undefined;
  return { repository, transport: scp || url?.[1].startsWith('ssh') ? 'ssh' : 'https' };
}
export async function githubLocal(worktree: string, chosen?: string) {
  const rawRoot = await read(worktree, ['rev-parse', '--show-toplevel']);
  if (!rawRoot) return undefined;
  let root: string;
  try {
    root = await realpath(rawRoot, { encoding: 'utf8' });
    if (!(await lstat(root)).isDirectory()) return undefined;
  } catch { return undefined; }
  const [headRef, head, common, names, identity] = await Promise.all([
    read(root, ['symbolic-ref', '--quiet', 'HEAD']), read(root, ['rev-parse', '--verify', 'HEAD^{commit}']),
    read(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), remoteNames(root).catch(() => []),
    read(root, ['var', 'GIT_AUTHOR_IDENT']),
  ]);
  if (!common) return undefined;
  const commonDir = await realpath(common, { encoding: 'utf8' }).catch(() => undefined);
  if (!commonDir) return undefined;
  const list = names.filter(name => name && !name.startsWith('-') && name.length <= 200);
  if (list.length > 50) return fail('TOO_MANY_REMOTES');
  const available = await Promise.all(list.map(async (name): Promise<GitHubRemote | undefined> => {
    const [fetch, push] = await Promise.all([
      remoteUrls(root, name, false).catch(() => []), remoteUrls(root, name, true).catch(() => []),
    ]);
    const fetchRepo = fetch.length === 1 ? githubRemote(fetch[0]) : undefined;
    if (!fetchRepo) return undefined;
    const pushed = push.length === 1 ? githubRemote(push[0]) : undefined;
    return { name, repository: fetchRepo.repository, pushIdentity: pushed?.transport ?? 'unknown', pushRepository: pushed?.repository };
  }));
  const remotes = available.filter((remote): remote is GitHubRemote => Boolean(remote));
  const current = chosen ? remotes.find(remote => remote.name === chosen)
    : remotes.length === 1 ? remotes[0] : undefined;
  const author = /^(.*) <([^<>\r\n]+)> \d+ [+-]\d{4}$/u.exec(identity ?? '');
  return {
    root, commonDir, branch: headRef?.startsWith('refs/heads/') ? headRef.slice(11) : undefined,
    headSha: head && githubSha.test(head) ? head : undefined, remotes, current,
    author: author ? { name: publicLabel(author[1]), email: publicLabel(author[2]) } : undefined,
  };
}
