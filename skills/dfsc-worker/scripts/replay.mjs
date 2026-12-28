import { createHash } from 'node:crypto';

export class ReplayError extends Error {}
function check(ok, code) {
  if (!ok) throw new ReplayError(code);
}

// Only read an existing receipt. Never send a new prompt to replace a missing page.
export async function readReplay({ taskId, attemptId }, call) {
  const ids = { taskId, attemptId };
  const same = page => page?.taskId === taskId && page.attemptId === attemptId;
  const result = await call('result', ids);
  check(same(result), 'receipt-mismatch');
  const r = result.replay;
  check(result.phase === 'end_turn' && !result.checkpoint && !result.control && result.truncated === true
    && typeof result.summary === 'string' && result.summary.length > 0 && r?.cursor === 0
    && typeof r.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(r.sha256)
    && Number.isSafeInteger(r.end) && r.end > 0 && r.end <= 65536
    && Number.isSafeInteger(r.bytes) && r.bytes > 0 && r.bytes <= 512 * 1024, 'replay-unavailable');

  const deadline = performance.now() + 120000;
  let cursor = 0, text = '', pages = 0;
  while (cursor < r.end) {
    // Non-final pages carry at least 16K units of the 512 KiB stream.
    check(++pages <= 64 && performance.now() < deadline, 'replay-timeout');
    const page = await call('wait', { ...ids, cursor });
    check(same(page) && !page.checkpoint && !page.control && Array.isArray(page.chunks)
      && page.chunks.length && page.cursor === cursor + page.chunks.length && page.cursor <= r.end
      && (page.cursor === r.end ? page.stopReason === 'end_turn' : page.stopReason === undefined), 'incomplete-replay');
    text += page.chunks.filter(s => typeof s === 'string').join('');
    check(text.length <= r.bytes, 'replay-length');
    cursor = page.cursor;
  }
  check(text.startsWith(result.summary) && text.length > result.summary.length && Buffer.byteLength(text) === r.bytes
    && createHash('sha256').update(text).digest('hex') === r.sha256, 'replay-digest-mismatch');
  return { ...ids, bytes: r.bytes, sha256: r.sha256, streamVerified: true, text };
}
