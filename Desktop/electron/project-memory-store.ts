import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { memoryLimits, type MemoryChange, type MemoryFact, type MemoryPolicy,
  type MemoryScope, type SessionMemoryPolicy } from '../src/project-memory';
import { memoryCues, memoryFact, obligation, personalTopic, type StoredMemory, type MemoryCues } from './memory-facts';
import { memoryProfile } from './memory-scopes';

const day = 86_400_000;
const applicationId = 0x4446534d; // DFSM
const validRef = (ref: unknown) => typeof ref === 'string' && /^[\da-f]{64}$/u.test(ref);
const fail = (reason: string): never => { throw new Error(`memory:${reason}`); };
const defaultPolicy: MemoryPolicy = { sources: [], learn: 'local' };
const defaultSession = { read: true, contribute: true };

export function memoryPolicy(input: MemoryPolicy): MemoryPolicy {
  if (!input || !Array.isArray(input.sources) || input.sources.length > 64
    || !input.sources.every(validRef) || new Set(input.sources).size !== input.sources.length
    || input.learn !== 'local' && (!input.sources.length || !validRef(input.learn))) fail('invalid');
  return { sources: [...input.sources], learn: input.learn };
}

export interface LearnedMemory {
  value: MemoryFact;
  cues?: MemoryCues;
  replace?: Pick<StoredMemory, 'id' | 'version'>;
}

export class ProjectMemoryStore {
  private db?: DatabaseSync;
  private empty = new Map<string, string>();
  private drafts = new Map<string, { owner: string; policy: SessionMemoryPolicy }>();
  private readonly path: string;
  constructor(root: string, private now: () => number = Date.now) {
    this.path = join(root, 'project-memory.sqlite');
  }
  close() { this.db?.close(); this.db = undefined; this.empty.clear(); this.drafts.clear(); }
  private initial(ref: string) {
    if (!this.empty.has(ref)) this.empty.set(ref, randomUUID());
    return this.empty.get(ref)!;
  }
  private open(create: boolean) {
    if (this.db) return this.db;
    let existing = false;
    for (const ext of ['', '-journal', '-wal', '-shm']) {
      const file = lstatSync(this.path + ext, { throwIfNoEntry: false });
      if (!ext) {
        existing = !!file;
        if (!existing && !create) return;
      }
      if (file && (!existing || !file.isFile() || file.isSymbolicLink() || file.nlink !== 1)) fail('storage');
    }
    const db = new DatabaseSync(this.path, { allowExtension: false, timeout: 40 });
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;');
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      const id = db.prepare('PRAGMA application_id').get()?.application_id;
      if (existing ? version !== 1 && version !== 2 || id !== applicationId : version !== 0 || id !== 0) fail('storage');
      // Retain old worktree-private records for inspection/deletion. Neither
      // their permissions nor their keys can become a new profile/project key.
      if (version === 1) db.exec(`BEGIN IMMEDIATE;
        ALTER TABLE entries ADD COLUMN cues TEXT;
        ALTER TABLE libraries RENAME COLUMN recall TO sources;
        PRAGMA user_version=2; COMMIT;`);
      if (!existing) db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE libraries (
          ref TEXT PRIMARY KEY, owner TEXT NOT NULL, label TEXT NOT NULL, directory TEXT NOT NULL,
          revision TEXT NOT NULL, authority TEXT NOT NULL, sources TEXT NOT NULL, learn TEXT NOT NULL
        ) STRICT;
        CREATE TABLE entries (
          ref TEXT NOT NULL REFERENCES libraries(ref) ON DELETE CASCADE,
          id TEXT NOT NULL, status TEXT NOT NULL, kind TEXT NOT NULL,
          title TEXT NOT NULL, fact TEXT NOT NULL, applicable TEXT NOT NULL,
          source TEXT NOT NULL, session TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL,
          expires INTEGER, version INTEGER NOT NULL, cues TEXT, PRIMARY KEY(ref,id)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE muted (
          ref TEXT NOT NULL REFERENCES libraries(ref) ON DELETE CASCADE,
          session TEXT NOT NULL, may_read INTEGER NOT NULL, may_write INTEGER NOT NULL,
          PRIMARY KEY(ref,session)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE extraction_requests (at INTEGER NOT NULL) STRICT;
        PRAGMA application_id=${applicationId}; PRAGMA user_version=2; COMMIT;`);
      return this.db = db;
    } catch (error) { db.close(); throw error; }
  }

  libraries(owner: string): MemoryScope[] {
    return (this.open(false)?.prepare('SELECT ref,label,directory FROM libraries WHERE owner=? ORDER BY label').all(owner)
      ?? []).map(row => ({ ref: String(row.ref), label: String(row.label), directory: String(row.directory) }));
  }
  snapshot(owner: string, sessionId?: string) {
    const { ref } = memoryProfile(owner);
    const db = this.open(false);
    const row = db?.prepare('SELECT revision,authority,sources,learn FROM libraries WHERE ref=? AND owner=?').get(ref, owner);
    // History can reopen under another account. Do not expose the old
    // account's choices or silently turn a restricted conversation back on.
    const muted = sessionId ? db?.prepare(`SELECT ref,may_read,may_write FROM muted
      WHERE session=? AND (ref=? OR may_read!=1 OR may_write!=1) ORDER BY ref=? DESC LIMIT 1`)
      .get(sessionId, ref, ref) : undefined;
    return { ref, revision: row ? String(row.revision) : this.initial(ref),
      authority: row ? String(row.authority) : this.initial(ref),
      policy: row ? memoryPolicy({ sources: JSON.parse(String(row.sources)), learn: String(row.learn) }) : memoryPolicy(defaultPolicy),
      session: muted ? { read: muted.ref === ref && muted.may_read === 1,
        contribute: muted.ref === ref && muted.may_write === 1 } : { ...defaultSession } };
  }
  hasLiveEntries(ref: string) {
    return !!this.open(false)?.prepare("SELECT 1 FROM entries WHERE ref=? AND status='approved' AND (expires IS NULL OR expires>?) LIMIT 1")
      .get(ref, this.now());
  }
  hasException(sessionId: string) {
    return !!this.open(false)?.prepare('SELECT 1 FROM muted WHERE session=? LIMIT 1').get(sessionId);
  }
  hasDraft(id: string) { return this.drafts.has(id); }
  draft(owner: string, id: string) {
    const draft = this.drafts.get(id);
    if (!draft) return { ...defaultSession };
    return draft.owner === owner ? { ...draft.policy } : { read: false, contribute: false };
  }
  bindDraft(owner: string, id: string, sessionId: string) {
    const draft = this.drafts.get(id);
    if (!draft) return;
    if (!sessionId || draft.owner !== owner || this.hasException(sessionId)) fail('changed');
    const { ref, revision } = this.snapshot(owner);
    this.change(owner, { ref, revision, action: 'session', sessionId, policy: draft.policy }, sessionId);
  }
  finishDraft(id: string) { this.drafts.delete(id); }
  entries(ref: string, hits?: readonly Pick<StoredMemory, 'id' | 'version'>[]): StoredMemory[] {
    const db = this.open(false);
    if (!db) return [];
    // Preserve the ranking without caching text. A missing or expired item
    // must invalidate the entire set, never shift another fact into its slot.
    let rows;
    if (hits) {
      const read = db.prepare("SELECT * FROM entries WHERE ref=? AND id=? AND version=? AND status='approved' AND (expires IS NULL OR expires>?)");
      const now = this.now();
      rows = hits.flatMap(hit => read.all(ref, hit.id, hit.version, now));
      if (rows.length !== hits.length) return [];
    } else {
      rows = db.prepare('SELECT * FROM entries WHERE ref=? ORDER BY updated DESC,id LIMIT ?').all(ref, memoryLimits.entries + 1);
    }
    if (rows.length > memoryLimits.entries) fail('storage');
    const entries = rows.map((row): StoredMemory => {
      const { status, source } = row;
      if (status !== 'pending' && status !== 'approved' || source !== 'manual' && source !== 'local' && source !== 'model')
        return fail('storage');
      const metadata = { id: String(row.id), created: Number(row.created), updated: Number(row.updated), version: Number(row.version) };
      try {
        return { ...memoryFact({ ...row, when: row.applicable }), ...metadata, status, source,
          ...(typeof row.cues === 'string' && { cues: memoryCues(JSON.parse(row.cues)) }),
          ...(typeof row.session === 'string' && { sessionId: row.session }),
          ...(row.expires !== null && { expires: Number(row.expires) }) };
      } catch (error) {
        // A stricter filter after an upgrade must not reveal the old text
        // or prevent deletion of that entry and management of the others.
        if (!(error instanceof SyntaxError || error instanceof Error && /^memory:(?:invalid|sensitive)$/u.test(error.message))) throw error;
        return { ...metadata, status: 'blocked', source, kind: 'decision', title: '', fact: '', when: '' };
      }
    });
    return hits && entries.some(item => item.status !== 'approved') ? [] : entries;
  }

  // The first component changes on manual edits, the second on learning.
  // A newly learned fact must not invalidate an open privacy switch. Content
  // edits, deletions and clears still require the exact revision.
  private write(owner: string, revision: string, update: (db: DatabaseSync) => boolean,
    mode: 'content' | 'privacy' | 'automatic' = 'content') {
    if (!validRef(owner)) fail('invalid');
    const automatic = mode === 'automatic';
    const scope = memoryProfile(owner);
    const db = this.open(true)!;
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT revision,authority,owner FROM libraries WHERE ref=?').get(scope.ref);
      const manualRevision = (value: string) => value.split(':', 1)[0];
      if (row) {
        const matches = automatic ? row.authority === revision : mode === 'privacy'
          ? manualRevision(String(row.revision)) === manualRevision(revision) : row.revision === revision;
        if (!matches || row.owner !== owner) fail('conflict');
      } else if (automatic || revision !== this.initial(scope.ref)) fail('conflict');
      if (!row) db.prepare("INSERT INTO libraries VALUES(?,?,?,?,?,?,'[]','local')")
        .run(scope.ref, owner, scope.label, scope.directory, revision, revision);
      const changed = update(db);
      if (changed) db.prepare('UPDATE libraries SET revision=?,authority=? WHERE ref=?')
        .run(automatic ? `${manualRevision(String(row!.revision))}:${randomUUID()}` : randomUUID(),
          automatic ? revision : randomUUID(), scope.ref);
      db.exec(changed ? 'COMMIT' : 'ROLLBACK');
      if (changed) this.empty.delete(scope.ref);
      return changed;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  change(owner: string, change: MemoryChange, sessionId?: string, draftId?: string) {
    const { ref, revision } = change;
    if (memoryProfile(owner).ref !== ref) fail('invalid');
    const changed = this.write(owner, revision, db => {
      const now = this.now();
      if (change.action === 'clear') {
        db.prepare('DELETE FROM libraries WHERE owner=?').run(owner);
      } else if (change.action === 'policy') {
        const { sources, learn } = memoryPolicy(change.policy);
        db.prepare('UPDATE libraries SET sources=?, learn=? WHERE ref=?').run(JSON.stringify(sources), learn, ref);
      } else if (change.action === 'draft' || change.action === 'session') {
        const input: SessionMemoryPolicy = change.policy;
        if (typeof input?.read !== 'boolean' || typeof input.contribute !== 'boolean') return fail('invalid');
        // Drafts are ephemeral. Only the revision fence is durable until the
        // runtime has a real session ID. Update RAM after the commit succeeds.
        if (change.action === 'draft') return draftId && draftId === change.draftId ? true : fail('invalid');
        if (!sessionId || sessionId !== change.sessionId) return fail('invalid');
        if (input.read && input.contribute && !db.prepare(`SELECT 1 FROM muted WHERE session=? AND ref!=?
          AND (may_read!=1 OR may_write!=1) LIMIT 1`).get(sessionId, ref))
          db.prepare('DELETE FROM muted WHERE ref=? AND session=?').run(ref, sessionId);
        else db.prepare('INSERT OR REPLACE INTO muted VALUES(?,?,?,?)').run(ref, sessionId, +input.read, +input.contribute);
      } else if (change.action === 'delete' || change.action === 'save') {
        const { id, target } = change;
        if (typeof id !== 'string' || !validRef(target)
          || !db.prepare('SELECT 1 FROM libraries WHERE ref=? AND owner=?').get(target, owner)) fail('invalid');
        if (change.action === 'delete') {
          if (!db.prepare('DELETE FROM entries WHERE ref=? AND id=?').run(target, id).changes) fail('conflict');
          if (target !== ref) db.prepare('DELETE FROM libraries WHERE ref=? AND NOT EXISTS(SELECT 1 FROM entries WHERE ref=?)')
            .run(target, target);
          return true;
        }
        const value = memoryFact(change.value);
        const entries = this.entries(target);
        const old = entries.find(item => item.id === id);
        if (!old || old.status !== 'approved' || ![0, 30, 90].includes(change.days)
          || ref === target && personalTopic(value) !== personalTopic(old)) return fail('invalid');
        if (entries.some(item => item !== old && item.title === value.title)) fail('duplicate');
        const expires = change.days ? now + change.days * day : null;
        db.prepare(`UPDATE entries SET kind=?, title=?, fact=?, applicable=?, source='manual',
          updated=?, expires=?, version=version+1, cues=NULL WHERE ref=? AND id=?`)
          .run(value.kind, value.title, value.fact, value.when, now, expires, target, id);
      } else fail('invalid');
      return true;
    }, change.action === 'policy' || change.action === 'session' || change.action === 'draft' ? 'privacy' : 'content');
    if (changed && change.action === 'draft') {
      const { read, contribute } = change.policy;
      if (read && contribute) this.drafts.delete(change.draftId);
      else this.drafts.set(change.draftId, { owner, policy: { read, contribute } });
    }
    if (changed && change.action === 'clear') {
      for (const [id, draft] of this.drafts) if (draft.owner === owner) this.drafts.delete(id);
    }
    return changed;
  }

  // Reserve before submitting, even for requests that later time out. This
  // profile-wide budget stores no project, account, conversation or content.
  reserveExtraction(owner: string, authority: string, target: string) {
    const db = this.open(false);
    if (!db) return false;
    const now = this.now();
    if (this.entries(target).filter(entry => !entry.expires || entry.expires > now).length >= memoryLimits.entries) return false;
    db.prepare('DELETE FROM extraction_requests WHERE at<=?').run(now - 3_600_000);
    return db.prepare(`INSERT INTO extraction_requests(at) SELECT ?
      WHERE (SELECT count(*) FROM extraction_requests) < ?
        AND EXISTS(SELECT 1 FROM libraries WHERE ref=? AND authority=? AND learn!='local')`)
      .run(now, memoryLimits.requestsPerHour, memoryProfile(owner).ref, authority).changes === 1;
  }

  remember(scope: MemoryScope, owner: string, authority: string, sessionId: string, input: LearnedMemory, source: string) {
    const value = memoryFact(input.value);
    const { ref } = scope;
    const personal = memoryProfile(owner).ref === ref;
    if (!validRef(ref) || personal && (input.cues || !personalTopic(value))) return fail('invalid');
    const cues = input.cues ? JSON.stringify(memoryCues(input.cues)) : null;
    return this.write(owner, authority, db => {
      const current = this.snapshot(owner, sessionId);
      if (!current.policy.sources.includes(source) || !current.session.contribute
        || cues && current.policy.learn === 'local') return false;
      const now = this.now();
      const existing = db.prepare('SELECT owner FROM libraries WHERE ref=?').get(ref);
      if (existing && existing.owner !== owner) return false;
      if (!existing) db.prepare("INSERT INTO libraries VALUES(?,?,?,?,?,?,'[]','local')")
        .run(ref, owner, scope.label, scope.directory, randomUUID(), randomUUID());
      db.prepare('DELETE FROM entries WHERE ref=? AND expires<=?').run(ref, now);
      const entries = this.entries(ref);
      const old = entries.find(e => input.replace ? e.id === input.replace.id : e.title === value.title);
      if (entries.some(e => e !== old && (e.title === value.title || e.fact === value.fact))) return false;
      const directive = obligation(value.fact);
      if (directive && entries.some(e => e !== old && !e.when && obligation(e.fact)?.title === directive.title)) return false;
      if (old || input.replace) {
        if (!old || old.status !== 'approved' || old.source === 'manual' || old.id !== input.replace?.id
          || personal && old.title !== value.title
          || old.version !== input.replace.version || old.fact === value.fact) return false;
        if (cues && (!directive || directive.title !== old.title || obligation(old.fact)?.title !== old.title)) return false;
      } else if (entries.length >= memoryLimits.entries) return false;
      db.prepare("INSERT OR REPLACE INTO entries VALUES(?,?,'approved',?,?,?,?,?,?,?,?,?,?,?)")
        .run(ref, old?.id ?? randomUUID(), value.kind, value.title, value.fact, value.when, cues ? 'model' : 'local',
          sessionId, old?.created ?? now, now, personal ? null : now + 90 * day, (old?.version ?? 0) + 1, cues);
      return true;
    }, 'automatic');
  }
}
