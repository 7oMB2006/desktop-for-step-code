import { randomUUID } from 'node:crypto';
import { appendFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const [events, expectedTeam, expectedRound] = process.argv.slice(2);
if (!events || !expectedTeam || !expectedRound) throw new Error('Missing isolated team fixture arguments');

const instanceId = randomUUID();
const identity = { instanceId, pid: process.pid, parent: process.ppid };
const state = { reports: [], completedBy: null };
let sequence = 0;
const record = entry => appendFile(events, JSON.stringify({ ...identity, ...entry }) + '\n');
const fields = {
  team: { type: 'string', minLength: 1 },
  round: { type: 'string', minLength: 1 },
  actor: { type: 'string', minLength: 1 },
  message: { type: 'string', minLength: 1 },
};
const tool = (name, required) => ({
  name,
  description: `Isolated team fixture ${name}`,
  inputSchema: {
    type: 'object',
    properties: Object.fromEntries(required.map(key => [key, fields[key]])),
    required,
    additionalProperties: false,
  },
});
const tools = [
  tool('team_report', ['team', 'round', 'actor', 'message']),
  tool('team_complete', ['team', 'round', 'actor']),
  tool('team_wait', ['team', 'round']),
];

function reply(payload, isError = false) {
  return { ...(isError ? { isError: true } : {}), content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

async function handle(request) {
  if (request.id === undefined) return;
  let result;
  if (request.method === 'initialize') {
    await record({ event: 'initialize' });
    result = {
      protocolVersion: request.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'synthetic-team-gate', version: '1' },
    };
  } else if (request.method === 'tools/list') {
    result = { tools };
  } else if (request.method === 'tools/call') {
    const { name, arguments: input } = request.params;
    const current = ++sequence;
    let error;
    if (!tools.some(item => item.name === name) || !input || typeof input !== 'object') {
      error = 'Unknown fixture tool or invalid input';
    } else if (input.team !== expectedTeam || input.round !== expectedRound) {
      error = 'Unknown team or round';
    } else if (name === 'team_report') {
      if (!['parent', 'reviewer'].includes(input.actor) || typeof input.message !== 'string' || !input.message
        || state.completedBy || (input.actor === 'reviewer' && !state.reports.some(item => item.actor === 'parent'))) {
        error = 'Invalid report order';
      } else {
        state.reports.push({ actor: input.actor, message: input.message });
      }
    } else if (name === 'team_complete') {
      if (input.actor !== 'reviewer' || state.completedBy || !state.reports.some(item => item.actor === 'reviewer')) {
        error = 'Invalid completion order';
      } else {
        state.completedBy = input.actor;
      }
    } else if (!state.completedBy) {
      error = 'Team round is not complete';
    }
    const snapshot = { ...identity, sequence: current, team: expectedTeam, round: expectedRound,
      reports: [...state.reports], completedBy: state.completedBy };
    await record({ event: 'call', name, input, accepted: !error, sequence: current, snapshot });
    result = error ? reply({ error }, true) : reply(snapshot);
  } else {
    result = {};
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
}

const input = createInterface({ input: process.stdin });
let pending = Promise.resolve();
input.on('line', line => {
  pending = pending.then(() => handle(JSON.parse(line))).catch(error => {
    process.stderr.write(`Synthetic team fixture failed: ${error.message}\n`);
    process.exitCode = 1;
    input.close();
    process.stdin.destroy();
  });
});
