import { lstat, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConnectorJsonStore, directoryIdentity } from './external-connector-gateway';
import type { Attempt, WorkerTaskStore } from './worker-tasks';
import type { WorkerEdit } from './worker-edit';
import type { WorkerTimelineEvent, WorkerUsage } from '../src/worker-management';
import { workerLimits } from './worker-protocol';

type Cipher = { encrypt(text: string): Buffer; decrypt(value: Buffer): string };
const reservationBytes = 512 * 1024;
const hour = 3600000;
const day = 24 * hour;
type TimelineKind = WorkerTimelineEvent['kind'];
export type TimelineRecord = Pick<WorkerTimelineEvent, 'kind' | 'text' | 'identity'>;
const timelineBytes = `(SELECT coalesce(sum(length(t.payload)+64),0) FROM worker_timeline t WHERE t.attempt=a.id)`;
const logicalUsage = `SELECT a.id, json_extract(a.metadata,'$.worker') AS profile,
    coalesce(length(a.answer),0) + ${timelineBytes} AS history,
    length(CAST(a.metadata AS BLOB))
      + (SELECT coalesce(sum(length(t.payload)+64),0) FROM worker_timeline t WHERE t.attempt=a.id AND t.kind!='reply') AS records,
    coalesce(length(a.answer),0)
      + (SELECT coalesce(sum(length(t.payload)+64),0) FROM worker_timeline t WHERE t.attempt=a.id AND t.kind='reply') AS replies,
    length(CAST(a.metadata AS BLOB)) + coalesce(length(a.answer),0) + ${timelineBytes}
      + coalesce(length(local.payload),0) + coalesce(length(handoff.payload),0) + coalesce(length(edit.payload),0)
      + coalesce(length(checkpoint.payload),0) AS bytes
  FROM attempts a
  LEFT JOIN private_context edit ON edit.id='edit:' || a.id
  LEFT JOIN private_context local ON local.id='local:' || a.id
  LEFT JOIN private_context checkpoint ON checkpoint.id='native:' || coalesce(
    json_extract(a.metadata,'$.native.id'), json_extract(a.metadata,'$.nativeArchive'))
  LEFT JOIN private_context handoff ON handoff.id='handoff:' || json_extract(a.metadata,'$.generation')`;

// Keep the retry index independent of the encrypted result payload. A missing
// payload must never make the corresponding dispatch key reusable.
export class WorkerJournal implements WorkerTaskStore {
  private constructor(private db: DatabaseSync, private cipher: Cipher) {}

  static async open(root: string, cipher: Cipher) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await directoryIdentity(root);
    const path = join(root, 'tasks.sqlite');
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const stat = await lstat(path + suffix).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) throw new Error('worker:storage');
    }
    const db = new DatabaseSync(path, { allowExtension: false });
    try {
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (version !== 0 && version !== 1 && version !== 2 && version !== 3 && version !== 4)
        throw new Error('worker:storage');
      db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA max_page_count=32768;
        CREATE TABLE IF NOT EXISTS request_budget (
          id TEXT PRIMARY KEY, caller TEXT NOT NULL, worker TEXT NOT NULL,
          started INTEGER NOT NULL, requests INTEGER NOT NULL CHECK(requests BETWEEN 0 AND 32)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS daily_budget (
          id TEXT PRIMARY KEY, caller TEXT NOT NULL, touched INTEGER NOT NULL,
          requests INTEGER NOT NULL CHECK(requests BETWEEN 0 AND 64)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS private_context (
          id TEXT PRIMARY KEY, payload BLOB NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS worker_timeline (
          attempt TEXT NOT NULL, seq INTEGER NOT NULL, kind TEXT NOT NULL,
          payload BLOB NOT NULL, PRIMARY KEY(attempt,seq)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS attempts (
          id TEXT PRIMARY KEY, caller TEXT NOT NULL, request TEXT NOT NULL, metadata TEXT NOT NULL,
          answer BLOB, UNIQUE(caller,request)
        ) STRICT;`);
      const journal = new WorkerJournal(db, cipher);
      if (version !== 4) {
        const legacy = version === 0 ? await new ConnectorJsonStore(root, 'tasks.json').load() : undefined;
        journal.accountBudget(() => {
          if (legacy !== undefined) {
            if (!legacy || typeof legacy !== 'object' || !('version' in legacy) || legacy.version !== 1
              || !('attempts' in legacy) || !Array.isArray(legacy.attempts) || legacy.attempts.length > 500)
              throw new Error('worker:storage');
            for (const a of legacy.attempts) journal.write(a, undefined, true);
          }
          db.exec(`CREATE TABLE connection_usage (
            caller TEXT PRIMARY KEY, charged INTEGER NOT NULL CHECK(charged BETWEEN 0 AND 9007199254740991)
          ) STRICT;`);
          if (version !== 0) {
            // Preserve legacy charges, including any outstanding or forfeited reservation.
            db.exec(`INSERT INTO connection_usage SELECT caller, ceiling-remaining FROM connection_limits;`);
            // For previously uncapped connections, retain the known rolling usage.
            // Older requests that were never recorded cannot be reconstructed.
            const now = Date.now();
            db.prepare(`INSERT INTO daily_budget
              SELECT CASE WHEN substr(id,-6)=':extra' THEN substr(id,1,length(id)-6) ELSE id END AS turn,
                caller, max(started), sum(requests)
              FROM request_budget WHERE started>=? GROUP BY turn, caller
              ON CONFLICT(id) DO NOTHING`).run(now - day);
            db.prepare(`INSERT INTO connection_usage
              SELECT caller, sum(requests) FROM daily_budget WHERE touched>=? GROUP BY caller
              ON CONFLICT(caller) DO NOTHING`).run(now - day);
          }
          db.exec('PRAGMA user_version=4');
        });
      }
      db.prepare('SELECT charged FROM connection_usage WHERE caller=?');
      return journal;
    } catch (error) { db.close(); throw error; }
  }

  async load() {
    const rows = this.db.prepare('SELECT id,caller,request,metadata FROM attempts ORDER BY rowid LIMIT 20001').all();
    return { version: 1, attempts: rows.map(row => {
      const a = JSON.parse(String(row.metadata));
      if (a.attemptId !== row.id || a.caller !== row.caller || a.keyHash !== row.request) throw new Error('worker:storage');
      return a;
    }) };
  }

  capacity(reservations: number) {
    const pages = Number(this.db.prepare('PRAGMA page_count').get()?.page_count);
    const reusable = Number(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count);
    const ceiling = Number(this.db.prepare('PRAGMA max_page_count').get()?.max_page_count);
    const pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size);
    // Recycled payloads release database pages without shrinking the file.
    // Include room for the largest encrypted private branch and journal metadata.
    return (Math.min(ceiling, 32768) - pages + reusable) * pageSize >= (reservations + 1) * reservationBytes;
  }

  // Scoped admission counts logical bytes, not SQLite pages or repository
  // contents. Never decrypt private turns or reassign them after key rotation.
  scopedCapacity(caller: string, worker: string, callerSlots: number, workerSlots: number) {
    const usage = this.db.prepare(`WITH owned AS (${logicalUsage} WHERE a.caller=?)
      SELECT sum(bytes) AS total, sum(bytes) FILTER (WHERE profile=?) AS scoped FROM owned`).get(caller, worker)!;
    return Number(usage.total) + (callerSlots + 1) * reservationBytes <= 64 * 1024 * 1024
      && Number(usage.scoped) + (workerSlots + 1) * reservationBytes <= workerLimits.ledgerBytesPerProfile;
  }

  createLimit(caller: string, _ceiling: number) {
    this.db.prepare('INSERT INTO connection_usage VALUES(?,0)').run(caller);
  }

  remaining(caller: string, ceiling: number) {
    const row = this.db.prepare('SELECT charged FROM connection_usage WHERE caller=?').get(caller);
    return Math.max(0, ceiling - Number(row?.charged ?? 0));
  }

  private accountBudget<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  dailyRemaining(caller: string, daily: number) {
    const used = this.db.prepare('SELECT sum(requests) AS total FROM daily_budget WHERE caller=? AND touched>=?')
      .get(caller, Date.now() - day)!;
    return Math.max(0, daily - Number(used.total));
  }

  reserveBudget(id: string, caller: string, worker: string, ceiling?: number, daily?: number) {
    const extra = `${id}:extra`;
    const reserved = this.accountBudget(() => {
      const now = Date.now();
      // Interrupted reservations expire from rolling limits only. Their lifetime charge remains.
      this.db.prepare('DELETE FROM request_budget WHERE started < ?').run(now - hour);
      this.db.prepare('DELETE FROM daily_budget WHERE touched < ?').run(now - day);
      const usage = this.db.prepare(`SELECT sum(requests) AS total,
        sum(requests) FILTER (WHERE caller=?) AS scoped,
        sum(requests) FILTER (WHERE caller=? AND worker=?) AS profile FROM request_budget`).get(caller, caller, worker)!;
      const count = Math.min(workerLimits.modelRequestsPerTurn, 1024 - Number(usage.total),
        512 - Number(usage.scoped), workerLimits.hourlyRequestsPerProfile - Number(usage.profile),
        daily === undefined ? Infinity : this.dailyRemaining(caller, daily),
        ceiling === undefined ? Infinity : this.remaining(caller, ceiling));
      if (count <= 0) throw new Error('worker:limit');
      // The existing hourly table caps each row at 32.
      if (count <= 32) this.db.prepare('INSERT INTO request_budget VALUES(?,?,?,?,?)').run(id, caller, worker, now, count);
      else this.db.prepare('INSERT INTO request_budget VALUES(?,?,?,?,32),(?,?,?,?,?)')
        .run(id, caller, worker, now, extra, caller, worker, now, count - 32);
      this.db.prepare('INSERT INTO daily_budget VALUES(?,?,?,?)').run(id, caller, now, count);
      this.db.prepare(`INSERT INTO connection_usage VALUES(?,?)
        ON CONFLICT(caller) DO UPDATE SET charged=charged+excluded.charged`).run(caller, count);
      return count;
    });
    // A long turn must not spend credits already released to a different turn.
    const touch = () => this.accountBudget(() => {
      const at = Date.now();
      if (this.db.prepare('UPDATE request_budget SET started=max(started,?) WHERE id IN (?,?)')
        .run(at, id, extra).changes !== (reserved > 32 ? 2 : 1)) throw new Error('worker:limit');
      if (this.db.prepare('UPDATE daily_budget SET touched=max(touched,?) WHERE id=?')
        .run(at, id).changes !== 1) throw new Error('worker:limit');
    });
    let settled = false;
    const finish = (requests: number) => {
      if (settled || !Number.isInteger(requests) || requests < 0 || requests > reserved) throw new Error('worker:storage');
      this.accountBudget(() => {
        this.db.prepare(`UPDATE request_budget SET requests=CASE WHEN id=? THEN ? ELSE ? END WHERE id IN (?,?)`)
          .run(id, Math.min(requests, 32), Math.max(0, requests - 32), id, extra);
        this.db.prepare('DELETE FROM request_budget WHERE id IN (?,?) AND requests=0').run(id, extra);
        if (requests) this.db.prepare('UPDATE daily_budget SET requests=? WHERE id=?').run(requests, id);
        else this.db.prepare('DELETE FROM daily_budget WHERE id=?').run(id);
        const refund = reserved - requests;
        if (this.db.prepare('UPDATE connection_usage SET charged=charged-? WHERE caller=? AND charged>=?')
          .run(refund, caller, refund).changes !== 1) throw new Error('worker:storage');
      });
      settled = true;
    };
    return { count: reserved, finish, touch };
  }

  private write(a: Attempt, answer?: string, importing = false) {
    const sealed = answer === undefined ? null : this.cipher.encrypt(JSON.stringify([a.attemptId, answer]));
    this.db.prepare(`INSERT INTO attempts(id,caller,request,metadata,answer) VALUES(?,?,?,?,?)
      ${importing ? '' : `ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata,
        answer=coalesce(excluded.answer,attempts.answer)`}`)
      .run(a.attemptId, a.caller, a.keyHash, JSON.stringify(a), sealed);
  }

  async save(_state: unknown, changed: Attempt, answer?: string, material?: WorkerEdit | string,
    events: readonly TimelineRecord[] = []) {
    if (material === undefined && !events.length && !changed.recorded && !changed.native) return this.write(changed, answer);
    // The usage ledger joins material to its owner. Neither may commit alone.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (typeof material === 'string') {
        if (changed.control !== 'returning' || !changed.generation) throw new Error('worker:stale');
        this.savePrivate(`handoff:${changed.generation}`, material);
      } else if (material) this.savePrivate(`edit:${changed.attemptId}`, JSON.stringify(material));
      const old = changed.recorded && this.db.prepare('SELECT metadata FROM attempts WHERE id=?').get(changed.attemptId);
      this.write(changed, answer);
      for (const event of events) this.appendEvent(changed.attemptId, event);
      if (old) {
        const prior: Attempt = JSON.parse(String(old.metadata));
        const state = (text: string) => this.appendEvent(changed.attemptId, { kind: 'state', text });
        if (prior.phase !== changed.phase) state(changed.phase);
        if (changed.policy && prior.policy?.version !== changed.policy.version)
          state(`policy:${changed.policy.preset}:${changed.policy.reviewer}`);
        if (changed.reviewedBy && prior.reviewedBy !== changed.reviewedBy) state(`review:${changed.reviewedBy}`);
        if (changed.edit && prior.edit?.state !== changed.edit.state) state(`edit:${changed.edit.state}`);
        if (changed.control && prior.control !== changed.control) state(`control:${changed.control}`);
        if (!prior.accepted && changed.accepted) state('accepted');
        if (changed.disposition && prior.disposition !== changed.disposition) state(changed.disposition);
        if (changed.decision && prior.decision !== changed.decision) state(`decision:${changed.decision}`);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  appendEvent(id: string, event: TimelineRecord) {
    const owner = this.db.prepare(`SELECT json_extract(metadata,'$.decision') AS decision,
      json_extract(metadata,'$.timelineCleared') AS cleared
      FROM attempts WHERE id=?`).get(id);
    if (!owner || owner.cleared || owner.decision === 'approved' && event.kind === 'reply') throw new Error('worker:stale');
    const row = this.db.prepare(`SELECT coalesce(max(seq),0)+1 AS next,
      coalesce(sum(length(payload)+64),0) AS used FROM worker_timeline WHERE attempt=?`).get(id)!;
    const seq = Number(row.next);
    if ((seq === 1) !== (event.kind === 'request')) throw new Error('worker:stale');
    const payload = this.cipher.encrypt(JSON.stringify([id, seq, event.kind, Date.now(), event.text,
      ...(event.kind === 'request' && event.identity ? [event.identity] : [])]));
    if (Number(row.used) + payload.length + 64 > (event.kind === 'state' ? 480 : 384) * 1024) throw new Error('worker:limit');
    this.db.prepare('INSERT INTO worker_timeline VALUES(?,?,?,?)').run(id, seq, event.kind, payload);
  }

  timeline(id: string, after: number) {
    if (!Number.isSafeInteger(after) || after < 0) throw new Error('worker:invalid-input');
    return this.db.prepare(`SELECT seq,kind,payload FROM worker_timeline
      WHERE attempt=? AND seq>? ORDER BY seq LIMIT 64`).all(id, after).map(row => {
      if (!(row.payload instanceof Uint8Array)) throw new Error('worker:storage');
      const [bound, seq, kind, time, text, identity] = JSON.parse(this.cipher.decrypt(Buffer.from(row.payload)));
      if (bound !== id || seq !== row.seq || kind !== row.kind || !Number.isSafeInteger(time)
        || typeof text !== 'string' || !['request', 'reply', 'tool', 'state'].includes(kind)) throw new Error('worker:storage');
      return { seq: Number(seq), kind: kind as TimelineKind, time: Number(time), text,
        ...(kind === 'request' && identity ? { identity } : {}) };
    });
  }

  clearTimeline(a: Attempt) {
    if (!a.timelineCleared || a.recorded) throw new Error('worker:stale');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`UPDATE attempts SET metadata=? WHERE id=? AND caller=? AND request=?
        AND json_extract(metadata,'$.recorded')=1 AND json_extract(metadata,'$.release')='confirmed'`)
        .run(JSON.stringify(a), a.attemptId, a.caller, a.keyHash);
      if (result.changes !== 1) throw new Error('worker:stale');
      this.db.prepare('DELETE FROM worker_timeline WHERE attempt=?').run(a.attemptId);
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  purgeHistory(changes: { before: Attempt; after: Attempt }[]) {
    const last = changes.at(-1)?.before;
    if (!last?.cleanup?.purgeAt || last.cleanup.purgeAt > Date.now() || !last.accepted
      || last.release !== 'confirmed' || !last.ownerTag) throw new Error('worker:stale');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // Compare the entire consent snapshot, not just the task id: a late label,
      // cancellation or handoff must invalidate all turns in the transaction.
      const update = this.db.prepare(`UPDATE attempts SET metadata=?,answer=NULL
        WHERE id=? AND caller=? AND request=? AND metadata=?`);
      const remove = this.db.prepare('DELETE FROM worker_timeline WHERE attempt=?');
      for (const { before, after } of changes) {
        if (before.taskId !== last.taskId || before.ownerTag !== last.ownerTag || before.caller !== last.caller
          || before.revision !== last.revision || before.control || before.label || before.retained || before.edit
          || before.disposition || before.phase !== 'end_turn' || !after.purged || after.recorded
          || update.run(JSON.stringify(after), before.attemptId, before.caller, before.keyHash,
            JSON.stringify(before)).changes !== 1) throw new Error('worker:stale');
        remove.run(before.attemptId);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  recycle(a: Attempt, due?: number) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.recycleAnswer(a, due);
      const last = this.db.prepare('SELECT max(seq) AS seq FROM worker_timeline WHERE attempt=?').get(a.attemptId);
      this.db.prepare("DELETE FROM worker_timeline WHERE attempt=? AND kind='reply'").run(a.attemptId);
      if (last?.seq) {
        const seq = Number(last.seq) + 1;
        const payload = this.cipher.encrypt(JSON.stringify([a.attemptId, seq, 'state', Date.now(), 'recycled']));
        this.db.prepare("INSERT INTO worker_timeline VALUES(?,?,'state',?)").run(a.attemptId, seq, payload);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private recycleAnswer(a: Attempt, due?: number) {
    const result = this.db.prepare(`UPDATE attempts SET metadata=?,answer=NULL
      WHERE id=? AND caller=? AND request=? AND answer IS NOT NULL
      AND ${due === undefined ? "json_extract(metadata,'$.disposition')='recycle'" : `json_extract(metadata,'$.disposition') IS NULL
        AND json_extract(metadata,'$.recycleAfter')=? AND json_extract(metadata,'$.ownerTag')=?
        AND json_extract(metadata,'$.phase')='end_turn' AND json_extract(metadata,'$.control') IS NULL
        AND json_extract(metadata,'$.label') IS NULL AND coalesce(json_extract(metadata,'$.retained'),0)=0`}
      AND json_extract(metadata,'$.release')='confirmed'
      AND json_extract(metadata,'$.accepted')=1 AND json_extract(metadata,'$.decision') IS NULL`)
      .run(JSON.stringify(a), a.attemptId, a.caller, a.keyHash, ...due === undefined ? [] : [due, a.ownerTag!]);
    if (result.changes !== 1) throw new Error('worker:stale');
  }

  savePrivate(id: string, text: string) {
    if (text.length > 96000) throw new Error('worker:limit');
    const payload = this.cipher.encrypt(JSON.stringify([id, text]));
    this.db.prepare('INSERT OR REPLACE INTO private_context(id,payload) VALUES(?,?)').run(id, payload);
  }

  readPrivate(id: string): string | undefined {
    const bytes = this.db.prepare('SELECT payload FROM private_context WHERE id=?').get(id)?.payload;
    if (bytes === undefined) return;
    if (!(bytes instanceof Uint8Array)) throw new Error('worker:storage');
    const [bound, text] = JSON.parse(this.cipher.decrypt(Buffer.from(bytes)));
    if (bound !== id || typeof text !== 'string' || text.length > 96000) throw new Error('worker:storage');
    return text;
  }

  answer(id: string): string | undefined {
    const bytes = this.db.prepare('SELECT answer FROM attempts WHERE id=?').get(id)?.answer;
    if (!(bytes instanceof Uint8Array)) return;
    try {
      const [bound, text] = JSON.parse(this.cipher.decrypt(Buffer.from(bytes)));
      if (bound === id && typeof text === 'string' && text.length <= 16000) return text;
    } catch { /* No inference from later answers when the key is unavailable. */ }
  }

  answerBytes(id: string) {
    const size = this.db.prepare('SELECT length(answer) AS size FROM attempts WHERE id=?').get(id)?.size;
    return typeof size === 'number' ? size : undefined;
  }

  privateBytes(id: string) {
    const size = this.db.prepare('SELECT length(payload) AS size FROM private_context WHERE id=?').get(id)?.size;
    return typeof size === 'number' ? size : undefined;
  }

  private measured?: { version: string; sizes: ReadonlyMap<string, WorkerUsage> };
  inventoryBytes() {
    // Reuse only sizes between pages, never account filtering or permissions.
    const local = this.db.prepare('SELECT total_changes() AS n').get()!.n;
    const external = this.db.prepare('PRAGMA data_version').get()!.data_version;
    const version = `${local}:${external}`;
    if (this.measured?.version !== version) {
      const sizes = new Map<string, WorkerUsage>();
      for (const row of this.db.prepare(logicalUsage).iterate()) {
        const bytes = Number(row.bytes), replies = Number(row.replies);
        sizes.set(String(row.id), { bytes, replies, history: Number(row.history), privateBytes: bytes - replies - Number(row.records) });
      }
      this.measured = { version, sizes };
    }
    return this.measured.sizes;
  }

  close() { this.db.close(); }
}
