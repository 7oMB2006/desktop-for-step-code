import { lstat, realpath } from 'node:fs/promises';
import type { GitHubHeadSource, GitHubRemote } from '../src/github-contract';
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
async function githubHeadSource(root: string, headRef: string, remoteCount: number,
  remotes: GitHubRemote[]): Promise<GitHubHeadSource | undefined> {
  const branch = headRef.slice('refs/heads/'.length);
  const [refInfo, branchPushRemote, defaultPushRemote] = await Promise.all([
    read(root, ['for-each-ref', '--format=%(refname)%00%(push:remotename)%00%(push:remoteref)%00%(upstream:remotename)%00%(upstream:remoteref)', headRef]),
    read(root, ['config', '--get', `branch.${branch}.pushRemote`]),
    read(root, ['config', '--get', 'remote.pushDefault']),
  ]);
  const fields = refInfo?.split('\n').map(line => line.split('\0')).find(([ref]) => ref === headRef);
  if (!fields) return;
  const [, pushRemote, pushRef, upstreamRemote, upstreamRef] = fields;
  const from = (remoteName: string, ref: string, push: boolean) => {
    const remote = remotes.find(item => item.name === remoteName);
    const repository = push ? remote?.pushRepository : remote?.repository;
    return repository && ref.startsWith('refs/heads/') && ref !== 'refs/heads/'
      ? { repository, ref: ref.slice('refs/heads/'.length) } : undefined;
  };
  if (pushRemote && pushRef) return from(pushRemote, pushRef, true);
  const explicitPushRemote = branchPushRemote || defaultPushRemote;
  if (explicitPushRemote) {
    // A triangular workflow can have no local tracking ref for its push target.
    const [mode, pushSpec, mirror] = await Promise.all([
      read(root, ['config', '--get', 'push.default']),
      read(root, ['config', '--get-all', `remote.${explicitPushRemote}.push`]),
      read(root, ['config', '--type=bool', '--get', `remote.${explicitPushRemote}.mirror`]),
    ]);
    if (mode === 'current' && pushSpec === undefined && mirror !== 'true')
      return from(explicitPushRemote, headRef, true);
    return;
  }
  if (upstreamRemote && upstreamRef) return from(upstreamRemote, upstreamRef, false);
  // With no configured target, only one GitHub repository for fetch and push is unambiguous.
  const [only] = remotes;
  return remoteCount === 1 && only && only.pushRepository?.toLowerCase() === only.repository.toLowerCase()
    ? { repository: only.repository, ref: branch } : undefined;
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
  const branch = headRef?.startsWith('refs/heads/') ? headRef.slice(11) : undefined;
  const headSource = branch && headRef ? await githubHeadSource(root, headRef, names.length, remotes) : undefined;
  const author = /^(.*) <([^<>\r\n]+)> \d+ [+-]\d{4}$/u.exec(identity ?? '');
  return {
    root, commonDir, branch, ...(headSource ? { headSource } : {}),
    headSha: head && githubSha.test(head) ? head : undefined, remotes, current,
    author: author ? { name: publicLabel(author[1]), email: publicLabel(author[2]) } : undefined,
  };
}
