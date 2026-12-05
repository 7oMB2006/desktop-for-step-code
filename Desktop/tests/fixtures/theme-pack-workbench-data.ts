import type { CronHistoryEntry, CronOverview, CronTask, Session } from '../../src/contracts';
import { emptyUsageOverview } from '../../src/usage-overview';

export function workbenchCronSample(sessions: Session[], projects: string[]): CronOverview {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const hosts = sessions.filter(session => ['theme-preview', 'components', 'release'].includes(session.id))
    .map(session => ({ runtimeId: `preview-${session.id}`, sessionId: session.id, workspace: session.cwd,
      name: session.name!, trusted: true, busy: false, permission: 'ask' as const }));
  const samples = [
    ['整理项目待办', '检查尚未完成的事项，汇总阻塞和可能的下一步。不修改项目文件。'],
    ['发布前检查', '核对发布清单、测试结果和未解决的问题。'],
    ['同步设计记录', '整理本次组件状态与样式变更，标记还需要复核的设计。'],
    ['时区与日期验收', '检查列表里的本地时间、跨日文本和日期筛选。'],
    ['检查文档链接', '列出失效链接、重复章节和最近变更的文档。'],
    ['汇总每周改动', '按模块整理本周的变更、验证结果和后续事项。'],
    ['核对站点部署', '对照版本列表确认最近发布的内容与时间。'],
    ['检查资源大小', '列出体积最大的构建资源与上一次的差异。'],
    ['整理客户反馈', '把同类建议归并，列出仍需确认的问题。'],
    ['归档上月记录', '整理已处理的事项与出处，保留原始记录。'],
  ];
  const tasks: CronTask[] = samples.map(([name, prompt], index) => {
    const id = `sample-${index + 1}`;
    const host = hosts[index];
    const once = index === 1 || index === 9;
    const nextFireAt = now + (index === 9 ? -day : (index + 1) * 3600000);
    return { id, key: id, workspace: host?.workspace ?? projects[(index - hosts.length) % projects.length],
      runtimeId: host?.runtimeId, hostName: host?.name, prompt: `${name}\n${prompt}`,
      cron: index % 2 ? '0 18 * * 5' : '0 9 * * *',
      recurring: !once, durable: index !== 1, createdAt: now - day, nextFireAt,
      ...(once ? { runAt: nextFireAt } : { autoExpireAt: now + 6 * day }),
      scheduling: index === 2 ? 'paused' : index === 9 ? 'completed' : undefined };
  });
  const entries: CronHistoryEntry[] = [
    { id: 'sample-completed', sessionId: hosts[0].sessionId, jobId: tasks[0].id, at: now - day, updatedAt: now - day + 60000, state: 'completed' },
    { id: 'sample-triggered', sessionId: hosts[0].sessionId, jobId: tasks[0].id, at: now - 2 * day, updatedAt: now - 2 * day, state: 'triggered' },
  ];
  tasks[0].history = entries;
  return { sessionOwned: true, tasks, hosts, issues: [], history: [{ workspace: hosts[0].workspace, entries }] };
}

export function workbenchUsageSample() {
  const overview = emptyUsageOverview();
  for (const [index, day] of overview.days.entries()) {
    if (index * 17 % 53 < 8) continue;
    day.official = (index * 29 % 81) * 4400;
    day.custom = index % 3 === 0 ? (index * 17 % 46) * 2300 : 0;
    day.officialChats = index % 6 + 1;
    day.customChats = day.custom ? 1 : 0;
    day.chats = day.officialChats + day.customChats;
    for (const [source, total] of [['official', day.official], ['custom', day.custom]] as const) {
      if (!total) continue;
      const output = Math.round(total / 8);
      day.samples.push({ source, model: source === 'official' ? 'Step · 样例' : 'Provider · 样例',
        hour: 8 + index % 12, input: total - output, output, cached: 0, written: 0, total });
    }
    overview.chats.all += day.chats;
    overview.chats.official += day.officialChats;
    overview.chats.custom += day.customChats;
  }
  overview.scannedAt = Date.now();
  return overview;
}
