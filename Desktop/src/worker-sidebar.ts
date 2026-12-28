import type { WorkerIndex, WorkerRow, WorkerSource } from './worker-management';

export function workerRole(id: string, zh: boolean, directRepair = false) {
  if (id === 'repair' && directRepair) return zh ? '原项目修复' : 'Original project repair';
  const labels = new Map([
    ['default', zh ? '通用任务' : 'General task'], ['explorer', zh ? '代码探索' : 'Explore code'],
    ['reviewer', zh ? '代码审查' : 'Code review'], ['validator', zh ? '验证' : 'Validation'],
    ['repair', zh ? '隔离修复' : 'Isolated repair'],
  ]);
  return labels.get(id) ?? id;
}

export function workerContext(row: WorkerRow, zh: boolean) {
  const project = row.branch ? row.project : row.cwd.split(/[\\/]/u).filter(Boolean).at(-1) || row.project;
  return `${row.caller} · ${workerRole(row.worker, zh, row.directRepair)} · ${project}`;
}

export function workerTitle(row: WorkerRow, zh: boolean) {
  if (row.title) return row.title;
  if (!row.topic) return workerContext(row, zh);
  const topic = { ci: 'CI', tests: zh ? '测试' : 'Tests', review: zh ? '代码审查' : 'Code review', build: zh ? '构建' : 'Build' }[row.topic];
  return `${topic} · ${row.caller}`;
}

export const needsReview = (row: WorkerRow) => row.phase === 'unconfirmed' || row.release === 'unknown'
  || row.edit?.state === 'unknown' || row.edit?.state === 'applying'
  || !row.authorizationStale && (row.edit?.state === 'pending'
  || row.control === 'frozen' || row.control === 'local' || row.control === 'converting'
  || !row.decision && (row.disposition === 'retain' || row.disposition === 'recycle'));
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll('\\', '/');
export const awaitsDecision = (r: WorkerRow) => !r.authorizationStale && (r.edit?.state === 'pending'
  || !r.decision && (r.disposition === 'retain' || r.disposition === 'recycle'));
export function approvalBlock(detail: { release?: string; phase: string; summary?: string }, zh: boolean) {
  if (detail.release !== 'confirmed') return zh ? '运行资源尚未确认释放。' : 'Runtime release has not been confirmed.';
  if (detail.phase !== 'end_turn') return zh ? '本轮没有正常结束。' : 'This turn did not finish normally.';
  if (!detail.summary) return zh ? '本轮没有可处理的公开回答。' : 'This turn has no public reply.';
}
export function projectWorkerRows(index: WorkerIndex, source: WorkerSource, query: string, label: string) {
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  const rows = index.rows.filter(r => needsReview(r) || (!r.purged && r.disposition !== 'archive'
    && !(r.cleanup?.purgeAt && r.release === 'confirmed')));
  const pending = rows.filter(awaitsDecision).length;
  const running = rows.filter(r => r.phase === 'running' && !needsReview(r)).length;
  const active = rows.filter(r => r.phase === 'running' || awaitsDecision(r)
    || needsReview(r) && r.dailyNotice !== 'dismissed');
  const ranked = source === 'daily' ? active : rows;
  const attention = (r: WorkerRow) => needsReview(r) && r.dailyNotice !== 'dismissed';
  ranked.sort((a, b) => Number(awaitsDecision(b)) - Number(awaitsDecision(a)) || Number(attention(b)) - Number(attention(a))
    || Number(b.phase === 'running') - Number(a.phase === 'running')
    || b.createdAt - a.createdAt || a.taskId.localeCompare(b.taskId));
  const matches = ranked.filter(row => {
    if (label && row.label !== label) return false;
    const fields = [row.caller, row.worker, row.project, row.cwd, row.model, row.taskId, workerTitle(row, true), workerTitle(row, false),
      workerRole(row.worker, true, row.directRepair), workerRole(row.worker, false, row.directRepair)].map(normalize);
    return terms.every(term => fields.some(field => field.includes(term)));
  });
  return { pending, running, active: active.length,
    rows: source === 'daily' ? matches.slice(0, index.summaries ? 3 : 0) : matches };
}
