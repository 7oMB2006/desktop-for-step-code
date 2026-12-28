export function sessionMoveError(cause: unknown, zh: boolean): string {
  const message = cause instanceof Error ? cause.message : '';
  const t = (cn: string, en: string) => zh ? cn : en;
  switch (/attachment-([a-z]+)/.exec(message)?.[1]) {
    case 'recovery': return t('上次移动未能完成恢复。已暂停移动，请保留会话文件和备份并联系支持。',
      'Recovery from a previous move is incomplete. Moves are paused. Keep the conversation and backup files and contact support.');
    case 'missing': return t('历史图片缺失，请恢复原附件后重试。', 'A history image is missing. Restore the attachment and retry.');
    case 'corrupt': return t('历史图片已损坏，请从备份恢复附件后重试。', 'A history image is corrupt. Restore it from a backup and retry.');
    case 'scope': return t('无法验证历史图片的归属，请检查原项目目录和附件是否可访问。',
      'Could not verify image ownership. Check access to the original project and attachments.');
    case 'limit': return t('会话或历史图片超过安全迁移大小限制。', 'The conversation or its images exceed the safe move size limit.');
    case 'conflict': return t('移动期间会话文件发生变化，请检查会话历史后重试。', 'The conversation changed during the move. Check its history before retrying.');
    case 'storage': return t('无法写入会话或图片附件，请检查磁盘空间和写入权限。', 'Could not save the conversation or images. Check disk space and write access.');
    case 'format':
    case 'invalid': return t('会话或图片附件格式无效或不受支持，无法移动。', 'The conversation or image format is invalid or unsupported.');
  }
  const cron = /MOVE_CRON_(HOST|ASSOCIATED|UNAVAILABLE)(?:: ([\w, -]+))?/.exec(message);
  const ids = cron?.[2] && !['unavailable', 'runtime'].includes(cron[2]) ? ` (${cron[2]})` : '';
  if (cron?.[1] === 'HOST') return t(
    `此会话正在承载定时任务${ids}，移动会停止原目录的调度。请先在定时任务页处理这些任务。`,
    `This conversation is hosting scheduled tasks${ids}. Moving would stop their original host. Resolve these tasks in Scheduled Tasks first.`);
  if (cron?.[1] === 'ASSOCIATED') return t(
    `此会话有关联的持久定时任务${ids}，任务不会随会话迁移。请先在定时任务页处理这些任务。`,
    `This conversation owns saved scheduled tasks${ids}, which do not move with the chat. Resolve these tasks in Scheduled Tasks first.`);
  if (cron || /scheduled|cron/i.test(message)) return t(
    '暂时无法核验此会话的定时任务或运行时不支持隔离，请刷新后重试；无需清空其他会话的定时任务。',
    'Scheduled-task ownership cannot be verified, or the runtime lacks isolation support. Refresh and retry; unrelated tasks do not need to be deleted.');
  if (/Background agent (?:output safety|snapshot).*unavailable|Background ownership changed|Background agent output safety/i.test(message)) return t(
    '暂时无法核验后台任务，请刷新后重试；若运行时缺少安全能力，请更新应用或重新暂存运行时。',
    'Background activity could not be verified. Refresh and retry; update the app or restage its runtime if the required safety capability is missing.');
  if (/goal/.test(message)) return t('请先暂停当前目标，再移动会话。', 'Pause the active goal before moving.');
  if (/background agents/.test(message)) return t(
    '后台子代理尚未确认结束，请先处理后再移动。', 'Background agents have not settled. Resolve them before moving.');
  if (/ENOENT|ENOTDIR|directory|unavailable/.test(message)) return t(
    '目标目录不可用，请检查目录是否存在。', 'The destination folder is unavailable. Check that it exists.');
  return t('未能移动，请确认会话已停止、待发消息与审批已处理后重试。',
    'Could not move. Stop the session and resolve queued messages and approvals, then retry.');
}
