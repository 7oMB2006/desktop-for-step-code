import type { WorkerIndex, WorkerRow, WorkerSource } from './worker-management';

export const needsReview = (row: WorkerRow) => row.phase === 'unconfirmed' || row.release === 'unknown'
  || row.edit?.state === 'pending' || row.edit?.state === 'unknown' || row.edit?.state === 'applying'
  || row.control === 'frozen' || row.control === 'local' || row.control === 'converting'
  || !row.decision && (row.disposition === 'retain' || row.disposition === 'recycle');
const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll('\\', '/');
export function projectWorkerRows(index: WorkerIndex, source: WorkerSource, query: string, label: string) {
  const terms = normalize(query).trim().split(/\s+/u).filter(Boolean);
  const rows = index.rows.filter(r => needsReview(r) || (!r.purged && r.disposition !== 'archive'
    && !(r.cleanup?.purgeAt && r.release === 'confirmed')));
  const pending = rows.filter(needsReview).length;
  const active = rows.filter(r => needsReview(r) || r.phase === 'running');
  const ranked = source === 'daily' ? active : rows;
  ranked.sort((a, b) => Number(needsReview(b)) - Number(needsReview(a))
    || Number(b.phase === 'running') - Number(a.phase === 'running')
    || b.createdAt - a.createdAt || a.taskId.localeCompare(b.taskId));
  const matches = ranked.filter(row => {
    if (label && row.label !== label) return false;
    const fields = [row.caller, row.worker, row.project, row.cwd, row.model, row.taskId].map(normalize);
    return terms.every(term => fields.some(field => field.includes(term)));
  });
  return { pending, active: active.length,
    rows: source === 'daily' ? matches.slice(0, index.summaries ? 3 : 0) : matches };
}
