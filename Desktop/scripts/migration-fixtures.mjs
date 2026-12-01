import { cp, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { constants, crc32, zstdCompressSync } from 'node:zlib';

export const migrationTime = 1796000000000;
const iso = new Date(migrationTime).toISOString();
export const linuxProject = '/home/fixture/workspace';
export const jsonl = values => values.map(value => JSON.stringify(value)).join('\n') + '\n';
export const nativeFixture = (id, cwd = linuxProject) => jsonl([
  { type: 'session', version: 3, id, cwd, timestamp: iso },
  { type: 'message', id: 'one', parentId: null, timestamp: iso, message: { role: 'user', content: 'Native v3 question' } },
  { type: 'model_change', id: 'two', parentId: 'one', timestamp: iso, provider: 'foreign-provider', modelId: 'must-not-load' },
  { type: 'message', id: 'dead-branch', parentId: 'two', timestamp: iso, message: { role: 'assistant', content: [{ type: 'text', text: 'Inactive branch' }] } },
  { type: 'message', id: 'three', parentId: 'two', timestamp: iso, message: { role: 'assistant', content: [
    { type: 'text', text: 'Native v3 answer' }, { type: 'toolCall', id: 'old-call', name: 'shell', arguments: { command: 'fixture only' } },
  ] } },
  { type: 'message', id: 'four', parentId: 'three', timestamp: iso, message: { role: 'toolResult', toolCallId: 'old-call', toolName: 'shell', content: [{ type: 'text', text: 'Historical output' }] } },
]);
const openCodeSessionId = 'ses_000000000001';
const openCodeUserId = 'msg_000000000001';
const openCodeAssistantId = 'msg_000000000002';
const openCodeModel = { providerID: 'fixture', modelID: 'fixture-model' };
export const openCodeFixture = {
  info: { id: openCodeSessionId, directory: linuxProject, title: 'OpenCode fixture', version: '1.18.4',
    slug: 'test', projectID: 'global', time: { created: migrationTime, updated: migrationTime } },
  messages: [
    { info: { role: 'user', id: openCodeUserId, sessionID: openCodeSessionId, time: { created: migrationTime },
      agent: 'build', model: openCodeModel },
      parts: [{ id: 'prt_000000000001', sessionID: openCodeSessionId, messageID: openCodeUserId,
        type: 'text', text: 'OpenCode fixture question' }] },
    { info: { role: 'assistant', id: openCodeAssistantId, sessionID: openCodeSessionId, time: { created: migrationTime + 1 },
      ...openCodeModel, parentID: openCodeUserId, agent: 'build', mode: 'build', path: { cwd: linuxProject, root: linuxProject },
      cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } },
      parts: [{ id: 'prt_000000000002', sessionID: openCodeSessionId, messageID: openCodeAssistantId,
        type: 'text', text: 'OpenCode fixture answer' }] },
  ],
};
const dshRecords = [
  { type: 'session', version: 0, id: 'dsh-fixture', createdAt: migrationTime, cwd: linuxProject, delegationDepth: 0 },
  { type: 'request/header', seq: 0, time: migrationTime, data: { header: { system: 'Must not import instructions' }, reason: 'initial' } },
  { type: 'user/message', seq: 1, time: migrationTime, surfaceOp: 'append', data: { id: 'user', role: 'user',
    source: { kind: 'user' }, content: [{ type: 'text', text: 'DSH fixture question' }] } },
  { type: 'assistant/message', seq: 2, time: migrationTime + 1, surfaceOp: 'append', data: { turn: 1, step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: 'DSH fixture answer' }] } } },
];
const dshLog = jsonl(dshRecords);

function localDshLog(child = false) {
  const [header, ...events] = dshRecords;
  const { time } = events[0];
  const records = [
    { ...header, version: 4, isSeeded: false, ...(child
      ? { id: 'dsh-child', delegationDepth: 1, parentSession: header.id, origin: 'subagent' } : {}) },
    ...events,
    { type: 'user/message', time, surfaceOp: 'append', data: { role: 'user',
      source: { kind: 'runtime-context' }, content: [{ type: 'text', text: 'Must not import runtime context' }] } },
    { type: 'session/title', time, data: { title: 'DSH v4 fixture', source: 'llm', messageSeqs: [1] } },
    { type: 'tool/call', time, data: { turn: 1, step: 1, callId: 'read', name: 'read', arguments: '{}' } },
    { type: 'tool/result', time, surfaceOp: 'append', data: { turn: 1, step: 1, message: {
      role: 'toolResult', toolCallId: 'read', isError: true, content: [{ type: 'text', text: 'DSH fixture tool output' }],
    } } },
  ];
  return Buffer.concat(records.map((record, index) => zstdCompressSync(Buffer.from(jsonl([
    index === 0 ? record : { ...record, seq: index - 1 },
  ])), { params: { [constants.ZSTD_c_checksumFlag]: 1, [constants.ZSTD_c_contentSizeFlag]: 0 } })));
}

export async function defaultMigrationFixtures(profile, archivePaths) {
  const dsh = join(profile, '.dsh', 'sessions', 'project');
  const zcode = join(profile, '.zcode', 'cli', 'db');
  const opencode = join(profile, '.local', 'share', 'opencode');
  const stepCli = join(profile, '.stepcode', 'agent', 'sessions');
  for (const path of [dsh, zcode, opencode, stepCli]) await mkdir(path, { recursive: true });
  const dshFile = join(dsh, 'session.jsonl.zstd');
  await writeFile(dshFile, localDshLog());
  await writeFile(join(dsh, 'child.jsonl.zstd'), localDshLog(true));
  const zcodeFile = join(zcode, 'db.sqlite');
  await cp(archivePaths.zcode, zcodeFile);
  await cp(archivePaths['step-cli'], join(stepCli, 'session.jsonl'));
  const openCodeDb = join(opencode, 'opencode.db');
  const db = new DatabaseSync(openCodeDb);
  try {
    db.exec(`CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY);
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, version TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, revert TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);`);
    const { info, messages } = openCodeFixture;
    const session = db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)');
    session.run(info.id, info.directory, info.title, info.version, null, info.time.created, info.time.updated);
    session.run('child', info.directory, 'Excluded child', info.version, info.id, info.time.created, info.time.updated);
    const message = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?)');
    const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)');
    for (const item of messages) {
      message.run(item.info.id, info.id, item.info.time.created, JSON.stringify(item.info));
      for (const entry of item.parts) part.run(entry.id, item.info.id, info.id, item.info.time.created, JSON.stringify(entry));
    }
  } finally { db.close(); }
  return { dsh: dshFile, opencode: openCodeDb, zcode: zcodeFile, 'step-cli': stepCli };
}
function zip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [file, data] of entries) {
    const name = Buffer.from(file), checksum = crc32(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(20, 6); index.writeUInt32LE(checksum, 16);
    index.writeUInt32LE(data.length, 20); index.writeUInt32LE(data.length, 24); index.writeUInt16LE(name.length, 28);
    index.writeUInt32LE(offset, 42);
    local.push(header, name, data); central.push(index, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
export async function migrationFixtures(root) {
  const archive = join(root, 'old-profile', 'step-runtime', 'sessions', 'project');
  await mkdir(archive, { recursive: true });
  const paths = {
    dfsc: join(archive, 'old-conversation.jsonl'), 'step-cli': join(root, 'step-export.jsonl'),
    opencode: join(root, 'opencode-export.json'), dsh: join(root, 'dsh-session.zip'), zcode: join(root, 'db.sqlite'),
  };
  await writeFile(paths.dfsc, nativeFixture('dfsc-old'));
  await writeFile(paths['step-cli'], nativeFixture('step-standalone'));
  await writeFile(paths.opencode, JSON.stringify(openCodeFixture));
  const lines = dshLog.split(/(?<=\n)/u);
  const frames = Buffer.concat(lines.filter(Boolean).map(line => zstdCompressSync(Buffer.from(line))));
  await writeFile(paths.dsh, zip([
    ['session.jsonl.zstd', frames], ['subagents/child/session.jsonl', Buffer.from('ignored child')],
    ['media/image.png', Buffer.from('ignored attachment')],
  ]));
  const db = new DatabaseSync(paths.zcode);
  try {
    db.exec(`CREATE TABLE schema_migration (id TEXT PRIMARY KEY, checksum TEXT, app_version TEXT, time_applied INTEGER);
      INSERT INTO schema_migration VALUES ('0001_base_session_store', 'fixture', '0.2.0', 0);
      CREATE TABLE session_entry (id TEXT PRIMARY KEY);
      CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, version TEXT, parent_id TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, revert TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, sequence INTEGER, time_created INTEGER, data TEXT);`);
    db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, NULL)')
      .run('zcode-fixture', linuxProject, 'ZCode fixture', '3.14.3', migrationTime, migrationTime);
    const message = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)');
    const part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)');
    for (const [sequence, role] of ['user', 'assistant'].entries()) {
      message.run(`m-${sequence}`, 'zcode-fixture', sequence, migrationTime + sequence, JSON.stringify({ role }));
      part.run(`p-${sequence}`, `m-${sequence}`, 'zcode-fixture', 0, migrationTime + sequence,
        JSON.stringify({ type: 'text', text: `ZCode fixture ${role === 'user' ? 'question' : 'answer'}` }));
    }
  } finally { db.close(); }
  return { paths, dfscRoot: join(root, 'old-profile') };
}
