import { redactApprovalText } from '../src/approval-presentation';
import type { Content, Message, UIRequest } from '../src/contracts';
import { isFullAccessRisk } from '../src/full-access-risk';
import { questionnaire, serializeAnswers } from '../src/questionnaire';

const exposedText = (value: unknown, limit = 64 * 1024) => typeof value === 'string'
  ? redactApprovalText(value).replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, '[redacted]').slice(0, limit)
  : undefined;

function projectBlock(block: Content): Content | undefined {
  if (block.type === 'text') return { type: 'text', text: exposedText(block.text) ?? '' };
  if (block.type === 'thinking') return { type: 'thinking', thinking: exposedText(block.thinking, 16 * 1024) ?? '' };
  if (block.type !== 'toolCall') return;
  const args = exposedText(JSON.stringify(block.arguments), 24 * 1024);
  let projected: unknown;
  try { if (args) projected = JSON.parse(args); } catch {}
  return { type: 'toolCall', id: typeof block.id === 'string' ? block.id.slice(0, 256) : undefined,
    name: exposedText(block.name, 128), arguments: projected, historical: block.historical === true };
}

export function projectSshMessages(messages: readonly Message[]) {
  // A snapshot is bounded; the authoritative transcript remains on the host.
  const output: Message[] = [];
  let bytes = 0;
  let truncated = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.display === false) continue;
    if (output.length >= 256) { truncated = true; break; }
    const content = typeof m.content === 'string' ? exposedText(m.content) ?? ''
      : Array.isArray(m.content) ? m.content.slice(0, 64).flatMap(block => projectBlock(block) ?? []) : [];
    const projected: Message = { role: m.role, content, timestamp: m.timestamp, entryId: m.entryId,
      customType: exposedText(m.customType, 128), isError: m.isError, stopReason: exposedText(m.stopReason, 64),
      errorMessage: m.isError || m.stopReason === 'error' ? 'Step Code reported an error on the host.' : undefined,
      toolCallId: m.toolCallId, toolName: exposedText(m.toolName, 128),
      command: exposedText(m.command), output: exposedText(m.output), summary: exposedText(m.summary),
    };
    if (m.toolName === 'exit_plan_mode' && m.details) projected.details = {
      planFilePath: exposedText(m.details.planFilePath, 4096),
      planContents: exposedText(m.details.planContents),
      outcome: exposedText(m.details.outcome, 128),
    };
    bytes += Buffer.byteLength(JSON.stringify(projected));
    if (bytes > 4 * 1024 * 1024) { truncated = true; break; }
    output.push(projected);
  }
  return { messages: output.reverse(), truncated };
}

export function projectSshRequest(request: UIRequest, id: string, expiresAt: number): UIRequest | undefined {
  if (request.projectTrust || isFullAccessRisk(request)) return;
  const options = request.options?.map(option => exposedText(option, 4096) ?? '');
  if (options && (options.length > 64 || options.some(option => !option) || new Set(options).size !== options.length)) return;
  return {
    type: 'extension_ui_request', id, method: request.method,
    title: exposedText(request.title),
    message: exposedText(request.message),
    messageStyle: request.messageStyle,
    options,
    placeholder: exposedText(request.placeholder, 2048),
    prefill: exposedText(request.prefill),
    timeout: Math.max(0, expiresAt - Date.now()),
    text: exposedText(request.text),
  };
}

export function nativeSshAnswer(request: UIRequest, projection: UIRequest, answer: Record<string, unknown>) {
  if (Object.keys(answer).length !== 1) return;
  if (answer.cancelled === true) return { id: request.id, cancelled: true };
  if (request.method === 'confirm') return typeof answer.confirmed === 'boolean' ? { id: request.id, confirmed: answer.confirmed } : undefined;
  if (typeof answer.value !== 'string' || answer.value.length > 65536) return;
  if (request.method === 'select') {
    const slot = projection.options?.indexOf(answer.value) ?? -1;
    if (slot >= 0 && request.options?.[slot]) return { id: request.id, value: request.options[slot] };
    return;
  }
  if (request.method !== 'input' && request.method !== 'editor') return;
  const question = questionnaire(request);
  try { return { id: request.id, value: question ? serializeAnswers(question, JSON.parse(answer.value)) : answer.value }; }
  catch { return undefined; }
}
