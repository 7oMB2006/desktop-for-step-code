import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const text = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';

export const durationInput = 'DFSC fixture duration';
export const upgradeDurationInput = 'DFSC fixture duration after upgrade';
export const rollbackDurationInput = 'DFSC fixture duration after rollback';
export const nextInput = 'DFSC fixture next turn';
export const ordinaryInput = 'DFSC fixture ordinary conversation';
export const writeInput = 'DFSC fixture approval';
export const approvedWriteInput = 'DFSC fixture approved write';

export async function startNativeStepProvider() {
  const observations = new Map();
  const errors = [];
  const counts = { modelList: 0, completions: 0, rejected: 0 };
  let sequence = 0;
  const server = createServer(async (request, response) => {
    try {
      if (request.method === 'GET' && request.url === '/v1/models') {
        counts.modelList++;
        response.writeHead(200, { 'content-type': 'application/json' });
        return response.end(JSON.stringify({ data: [{ id: 'fixture', object: 'model' }] }));
      }
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.method, 'POST');
      counts.completions++;
      assert.ok(request.headers.authorization === 'Bearer local-fixture-only', 'Mock provider received unexpected authorization');
      let body = '';
      for await (const part of request) {
        body += part;
        assert.ok(body.length < 2 * 1024 * 1024, 'Fixture request exceeds its size limit');
      }
      const { messages, tools, model } = JSON.parse(body);
      assert.ok(model === 'fixture', 'Mock provider received an unexpected model');
      const from = messages.findLastIndex(message => message.role === 'user' && text(message.content).startsWith('DFSC fixture '));
      const input = from < 0 ? '' : text(messages[from].content);
      const result = messages.slice(from + 1).find(message => message.role === 'tool');
      const available = (tools ?? []).map(tool => tool.function.name);
      observations.set(input, { available, result: result && text(result.content) });
      const call = [durationInput, upgradeDurationInput, rollbackDurationInput].includes(input) ? { name: 'parse_duration', arguments: '{"duration":"1.5s"}' }
        : input === writeInput || input === approvedWriteInput ? { name: 'write_file', arguments: '{"path":"approval.txt","content":"fixture only"}' } : undefined;
      const tool = call && !result && available.includes(call.name);
      const id = `fixture-${++sequence}`;
      const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: call }] }
        : { role: 'assistant', content: `${input || 'DFSC fixture'} done` };
      const chunk = { id, object: 'chat.completion.chunk', model: 'fixture',
        choices: [{ index: 0, delta, finish_reason: tool ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 52, completion_tokens: 8, total_tokens: 60 } };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    } catch (error) {
      counts.rejected++;
      errors.push(error instanceof SyntaxError ? new Error('Mock provider received malformed JSON') : error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  return {
    observations,
    counts: () => ({ ...counts }),
    assertHealthy: () => assert.deepEqual(errors, []),
    async setup(root, config = '') {
      await mkdir(root, { recursive: true });
      await writeFile(join(root, 'config.toml'), `defaultProvider = "fixture"\ndefaultModel = "fixture"\npermissionPreset = "ask"\n[telemetry]\nenabled = false\n[mcp_servers.steppage__steppage]\nenabled = false\n${config}`);
      await writeFile(join(root, 'models.json'), JSON.stringify({ providers: { fixture: {
        baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'local-fixture-only',
        models: [{ id: 'fixture', name: 'Offline fixture', contextWindow: 32768, maxTokens: 2048 }],
      } } }));
      await mkdir(join(root, 'plugins'), { recursive: true });
      await writeFile(join(root, 'plugins', '.stepcode-preinstalled'), '["steppage","playwright"]');
    },
    async close() {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
