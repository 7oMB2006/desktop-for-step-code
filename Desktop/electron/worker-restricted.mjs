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
const customTools = () => tools.map(name => ({
  name, label: name, description: name === tools[0] ? 'Read a small UTF-8 file by relative path.'
    : name === 'dfsc_search_file'
      ? 'Find a case-sensitive literal in one UTF-8 file up to 64 KiB by relative path. Returns up to 20 matching lines with 1-based line numbers, clipped snippets and a truncation flag. No regex.'
    : name === 'dfsc_propose_edit'
      ? 'Propose one unique exact text replacement in an existing small source file. Relative path with / separators. Reviewed under the session policy after this turn.'
    : name === 'dfsc_run_cases'
      ? 'Isolated checkout only. Run a small standalone .mjs module against its adjacent <path>.cases.json array of {name,args,expected} scalar cases in QuickJS. No imports, async or host APIs. Not Node or the project test suite.'
    : name === 'dfsc_check_syntax'
      ? 'Check JavaScript syntax without executing code. .js/.mjs as module, .cjs as CommonJS. Exit 0 means syntax only, not a test pass. Up to 8 per turn.'
      : 'List entries of a relative directory. Use . for the project root.',
  parameters: { type: 'object', properties: { path: { type: 'string', maxLength: 4096 },
    ...(name === 'dfsc_search_file' && { query: { type: 'string', minLength: 1, maxLength: 128 } }),
    ...(name === 'dfsc_propose_edit' && { find: { type: 'string', maxLength: 4096 }, replacement: { type: 'string', maxLength: 4096 } }) },
    required: toolKeys(name), additionalProperties: false },
  async execute(_call, args, signal) {
    requireValid(turn && !turn.stopping && !signal?.aborted && pending.size < 4
      && exact(args, toolKeys(name))
      && Object.values(args).every(v => typeof v === 'string' && v.length <= 4096));
    const id = randomUUID();
    const result = await new Promise((resolve, reject) => {
      const abort = () => { pending.delete(id); reject(new Error('cancelled')); };
      signal?.addEventListener('abort', abort, { once: true });
      pending.set(id, text => {
        signal?.removeEventListener('abort', abort);
        pending.delete(id);
        resolve(text);
      });
      send({ type: 'tool', turn: turn.id, id, name, ...args });
    });
    return { content: [{ type: 'text', text: result }], details: {} };
  },
}));

async function open(packet) {
  requireValid(!opening && !session && exact(packet, ['type', 'model', 'baseUrl', 'token', 'tools', 'instructions'])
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
    models: [{ id: packet.model, name: packet.model, contextWindow: 65536, maxTokens: 4096,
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
      + (packet.instructions ? `\n\n${packet.instructions}` : ''),
    getSystemPromptSource: () => undefined, getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [],
    extendResources: () => requireValid(false), reload: async () => {},
  };
  ({ session } = await sdk.createAgentSession({ cwd, agentDir: cwd, modelRuntime, model, resourceLoader,
    settingsManager: sdk.SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
    sessionManager: sdk.SessionManager.inMemory(cwd), tools, customTools: customTools() }));
  const active = session.getActiveToolNames();
  requireValid(active.length === tools.length && tools.every(tool => active.includes(tool)));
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
    await session.prompt(packet.message, { expandPromptTemplates: false });
    requireValid(!pending.size);
    const reason = turn.stopping ? 'cancelled' : turn.reason === 'stop' ? 'end_turn'
      : turn.reason === 'length' ? 'max_tokens' : 'unconfirmed';
    turn = undefined;
    send({ type: 'end', turn: packet.turn, reason });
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
