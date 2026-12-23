import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

// Staged beside the Step bundle. Only the desktop host speaks this private
// protocol; the project directory and file handles never enter this process.
const sdk = await import('./step/dist/bundle/index.js');
const send = event => process.stdout.write(JSON.stringify(event) + '\n');
const tools = ['dfsc_read_file', 'dfsc_list_files'];
const pending = new Map();
let session, turn, opening = false;
const requireValid = ok => { if (!ok) throw new Error('invalid'); };
const exact = (packet, keys) => packet && typeof packet === 'object' && !Array.isArray(packet)
  && Object.keys(packet).length === keys.length && keys.every(key => Object.hasOwn(packet, key));
const toolKeys = name => name === 'dfsc_propose_edit' ? ['path', 'find', 'replacement']
  : name === 'dfsc_search_file' ? ['path', 'query'] : ['path'];
const paged = name => name === 'dfsc_read_file' || name === 'dfsc_list_files';
function page(text, offset = 0, limit = 120) {
  const lines = text.split(/\r\n?|\n/u);
  const clipped = lines.slice(offset, offset + limit);
  let size = 0;
  const output = [];
  for (const line of clipped) {
    if (output.length && size + line.length > 6000) break;
    output.push(line.length > 6000 ? `${line.slice(0, 6000)} [line truncated]` : line);
    size += line.length + 1;
  }
  const next = offset + output.length;
  if (next < lines.length) output.push(`[More available: offset=${next}]`);
  return output.join('\n');
}
const customTools = () => tools.map(name => ({
  name, label: name, description: name === tools[0] ? 'Read a UTF-8 file up to 64 KiB by relative path. Pages use lines. Long lines may be clipped.'
    : name === 'dfsc_search_file'
      ? 'Find a case-sensitive literal in one UTF-8 file up to 64 KiB by relative path. Returns up to 20 matching lines with 1-based line numbers, clipped snippets and a truncation flag. No regex.'
    : name === 'dfsc_propose_edit'
      ? 'Propose one unique exact text replacement in an existing small source file. Relative path with / separators. Reviewed under the session policy after this turn.'
    : name === 'dfsc_run_cases'
      ? 'Isolated checkout only. Run a small standalone .mjs module against its adjacent <path>.cases.json array of {name,args,expected} scalar cases in QuickJS. No imports, async or host APIs. Not Node or the project test suite.'
    : name === 'dfsc_check_syntax'
      ? 'Check JavaScript syntax without executing code. .js/.mjs as module, .cjs as CommonJS. Exit 0 means syntax only, not a test pass. Up to 8 per turn.'
      : 'List entries of a relative directory. Use . for the project root. Pages use entries; the native list is capped at 512 entries or 24000 name characters.',
  parameters: { type: 'object', properties: { path: { type: 'string', maxLength: 4096 },
    ...(paged(name) && {
      offset: { type: 'integer', minimum: 0, maximum: 65536, description: 'Number of lines or entries to skip (default 0).' },
      limit: { type: 'integer', minimum: 1, maximum: 240, description: 'Maximum lines or entries (default 120). Follow returned offset for more.' },
    }),
    ...(name === 'dfsc_search_file' && { query: { type: 'string', minLength: 1, maxLength: 128 } }),
    ...(name === 'dfsc_propose_edit' && { find: { type: 'string', maxLength: 4096 }, replacement: { type: 'string', maxLength: 4096 } }) },
    required: toolKeys(name), additionalProperties: false },
  async execute(_call, args, signal) {
    const { offset, limit, ...required } = args;
    if (paged(name)) {
      if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || offset > 65536)
        || limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 240)) throw Error('Invalid page');
    } else requireValid(exact(args, toolKeys(name)));
    requireValid(turn && !turn.stopping && !signal?.aborted && pending.size < 4
      && exact(required, toolKeys(name))
      && Object.values(required).every(v => typeof v === 'string' && v.length <= 4096));
    const id = randomUUID();
    const result = await new Promise((resolve, reject) => {
      const abort = () => { pending.delete(id); reject(new Error('cancelled')); };
      signal?.addEventListener('abort', abort, { once: true });
      pending.set(id, text => {
        signal?.removeEventListener('abort', abort);
        pending.delete(id);
        resolve(text);
      });
      send({ type: 'tool', turn: turn.id, id, name, ...required });
    });
    const text = paged(name) && result !== 'File unavailable' ? page(result, offset, limit) : result;
    return { content: [{ type: 'text', text }], details: {} };
  },
}));

// Project only the outgoing request. Preserve tool call/result pairs and never
// rewrite the transcript, user instructions, or the original usage records.
function project(context, model) {
  const ceiling = model.contextWindow - 4096 - model.maxTokens;
  const messages = context.messages.slice();
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  let size = bytes([context.systemPrompt ?? '', context.tools ?? [], messages]);
  let removed = 0;
  for (let i = 0; size > ceiling && i < messages.length; i++) {
    const item = messages[i];
    if (item.role !== 'toolResult') continue;
    const prefix = item.content.find(part => part.type === 'text')?.text.slice(0, 160) ?? '';
    const short = { ...item, content: [{ type: 'text', text: `${prefix}\n[Earlier tool output clipped]` }] };
    const saved = bytes(item) - bytes(short);
    if (saved <= 0) continue;
    size -= saved;
    messages[i] = short;
    removed++;
  }
  if (removed) turn.projected = true;
  // Old assistant usage describes an unprojected prefix. Count the projected
  // bytes conservatively instead of letting that stale anchor clamp output to 1.
  return { ...context, messages, estimatedInputTokens: size };
}

async function open(packet) {
  requireValid(!opening && !session && exact(packet, ['type', 'model', 'baseUrl', 'token', 'tools', 'instructions', 'contextWindow', 'maxTokens'])
    && Number.isSafeInteger(packet.contextWindow) && packet.contextWindow > 4096
    && Number.isSafeInteger(packet.maxTokens) && packet.maxTokens > 0 && packet.maxTokens < packet.contextWindow
    && typeof packet.instructions === 'string' && packet.instructions.length <= 12100 && !packet.instructions.includes('\0')
    && Array.isArray(packet.tools)
    && typeof packet.model === 'string' && typeof packet.token === 'string'
    && /^http:\/\/127\.0\.0\.1:\d+\/v1$/u.test(packet.baseUrl));
  opening = true;
  if (packet.tools.includes('dfsc_search_file')) tools.push('dfsc_search_file');
  if (packet.tools.includes('dfsc_check_syntax')) tools.push('dfsc_check_syntax');
  if (packet.tools.includes('dfsc_run_cases')) tools.push('dfsc_run_cases');
  if (packet.tools.includes('dfsc_propose_edit')) tools.push('dfsc_propose_edit');
  const cwd = process.cwd();
  const modelRuntime = await sdk.ModelRuntime.create({ modelsPath: null, authPath: join(cwd, 'auth.json'),
    includeDefaultBuiltins: false, allowModelNetwork: false });
  modelRuntime.registerProvider('dfsc-worker', {
    api: 'openai-completions', baseUrl: packet.baseUrl, apiKey: packet.token,
    models: [{ id: packet.model, name: packet.model, contextWindow: packet.contextWindow, maxTokens: packet.maxTokens,
      reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
  const model = modelRuntime.getModel('dfsc-worker', packet.model);
  requireValid(model);
  const extensions = { extensions: [], errors: [], runtime: sdk.createExtensionRuntime() };
  const resourceLoader = {
    getExtensions: () => extensions, getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }), getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () =>
      'Inspect authorized project files using the supplied tools. Cite evidence and distinguish unverified claims.'
      + ' When tools are disabled, finish now with available evidence and report gaps.'
      + ' Read selectively. If evidence is incomplete, deliver partial findings, limitations and next steps. Do not treat clipped results as complete.'
      + (packet.instructions ? `\n\n${packet.instructions}` : ''),
    getSystemPromptSource: () => undefined, getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources: () => requireValid(false), reload: async () => {},
  };
  ({ session } = await sdk.createAgentSession({ cwd, agentDir: cwd, modelRuntime, model, resourceLoader,
    settingsManager: sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
    sessionManager: sdk.SessionManager.inMemory(cwd), tools, customTools: customTools() }));
  const active = session.getActiveToolNames();
  requireValid(active.length === tools.length && tools.every(tool => active.includes(tool)));
  const stream = session.agent.streamFunction.bind(session.agent);
  session.agent.streamFunction = (model, context, options) => {
    const projected = project(context, model);
    if (model.contextWindow - 4096 - projected.estimatedInputTokens < Math.min(model.maxTokens, 1024)) {
      turn.limit = 'context';
      throw Error('Insufficient answer space');
    }
    return stream(model, projected, options);
  };
  session.subscribe(event => {
    if (!turn || turn.stopping) return;
    if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta')
      send({ type: 'text', turn: turn.id, text: event.assistantMessageEvent.delta });
    if (event.type === 'message_end' && event.message.role === 'assistant') turn.reason = event.message.stopReason;
  });
  send({ type: 'ready', version: 1, tools: active });
}

async function receive(packet) {
  if (packet.type === 'open') return open(packet);
  requireValid(session && typeof packet.turn === 'string' && packet.turn.length > 0 && packet.turn.length <= 128);
  if (packet.type === 'prompt') {
    requireValid(!turn && exact(packet, ['type', 'turn', 'message']) && typeof packet.message === 'string'
      && packet.message.trim() && packet.message.length <= 32000 && !packet.message.trimStart().startsWith('/'));
    turn = { id: packet.turn };
    try { await session.prompt(packet.message, { expandPromptTemplates: false }); }
    catch (error) { if (!turn.limit) throw error; }
    requireValid(!pending.size);
    const reason = turn.stopping ? 'cancelled' : turn.limit ? 'max_tokens' : turn.reason === 'stop' ? 'end_turn'
      : turn.reason === 'length' ? 'max_tokens' : 'unconfirmed';
    send({ type: 'end', turn: packet.turn, reason, projected: !!turn.projected, limit: turn.limit });
    turn = undefined;
    return;
  }
  if (packet.type === 'cancel' && exact(packet, ['type', 'turn'])) {
    if (packet.turn === turn?.id) { turn.stopping = true; await session.abort(); }
    return;
  }
  requireValid(packet.type === 'tool_result' && exact(packet, ['type', 'turn', 'id', 'text'])
    && typeof packet.text === 'string' && packet.text.length <= 65536);
  if (packet.turn === turn?.id) pending.get(packet.id)?.(packet.text);
}

const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  void Promise.resolve().then(() => receive(JSON.parse(line))).catch(() => process.exit(1));
});
lines.on('close', () => process.exit(0));
