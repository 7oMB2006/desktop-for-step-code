import { redactApprovalText } from '../src/approval-presentation';
import type { Content, Message, UIRequest } from '../src/contracts';
import { isFullAccessRisk } from '../src/full-access-risk';
import { questionnaire, serializeAnswers } from '../src/questionnaire';
import { decodeImageUrl } from './attachment-utils';
import { isReviewInput, reviewResult } from '../src/completion-review';
import { originalTemplateInput } from '../src/template-input';
import { desktopCommands, type ComposerCommand } from '../src/composer-commands';
import { sessionSummary } from './session-summary';
import type { SshSummary } from '../src/ssh-workspace';

const exposedText = (value: unknown, limit = 64 * 1024) => typeof value === 'string'
  ? redactApprovalText(value).replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?:-----END \1-----|$)/g, '[redacted]').slice(0, limit)
  : undefined;

// Extension handlers take precedence over templates in Step. Never treat a
// shadowed prompt (or an internal command) as an ordinary agent turn.
const reserved = new Set([...desktopCommands([]).map(c => c.name), 'permissions', 'model', 'plan', 'review',
  'goal', 'ultracode', 'ultraloop', 'new', 'exit', 'quit', 'clear', 'theme', 'llama', 'login', 'logout',
  'subagents', 'usage', 'cron', 'feedback', 'workflows', 'ps', 'constructor', 'prototype']);
export function projectSshCommands(raw: ComposerCommand[], projectRules: boolean) {
  const extensions = new Set(raw.filter(c => c.source === 'extension').map(c => c.name));
  const result = desktopCommands([]).filter(c => c.name === 'compact' || c.name === 'skills'
    || c.name === 'init' && projectRules || ['mcp', 'status', 'todos'].includes(c.name) && extensions.has(c.name));
  for (const name of ['subagents', 'usage']) if (extensions.has(name)) result.push({ name, source: 'desktop' });
  const seen = new Set([...reserved, ...extensions]);
  for (const { name, source, description } of raw) {
    if (result.length >= 1024) break;
    if (typeof name !== 'string' || seen.has(name) || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_.:-]{0,127}$/u.test(name)
      || (source !== 'prompt' && source !== 'skill') || (source === 'skill') !== name.startsWith('skill:')
      || name === 'skill:' || name.startsWith('skill:_')) continue;
    seen.add(name);
    result.push({ name, source, description: exposedText(description, 240)?.replace(/\s+/gu, ' ') });
  }
  return result;
}

export function projectSshSummary(raw: unknown, id: string, total?: number): SshSummary {
  const { tasks, plan, archivedPlans, mcp, skillCount, status } = sessionSummary(raw, id);
  const safe = (text: string, limit = 256) => exposedText(text, limit) ?? '';
  const taskList = (rows: typeof tasks) => rows.slice(0, 128).map(row => ({
    ...row, id: safe(row.id), subject: safe(row.subject, 512), description: safe(row.description, 1024),
  }));
  return { sessionId: id, tasks: taskList(tasks), skillCount,
    plan: plan && { id: safe(plan.id), title: safe(plan.title) },
    archivedPlans: archivedPlans?.slice(-12).map(row => ({ id: safe(row.id), title: safe(row.title), tasks: taskList(row.tasks) })),
    mcp: mcp.slice(0, 256).map(server => ({ ...server, name: safe(server.name, 128) })),
    status: { trusted: status?.trusted, collaboration: status?.collaboration, version: exposedText(status?.version, 64) },
    ...(Number.isSafeInteger(total) && total! >= 0 ? { totalTokens: total } : {}) };
}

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
  let imageBudget = 2 * 1024 * 1024;
  let truncated = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.display === false) continue;
    if (output.length >= 256) { truncated = true; break; }
    const original = exposedText(originalTemplateInput(m));
    const content = typeof m.content === 'string' ? original ?? exposedText(m.content) ?? ''
      : Array.isArray(m.content) ? m.content.slice(0, 64).flatMap(block => {
        if (original && block.type === 'text') return [];
        if (m.role !== 'user' || block.type !== 'image') return projectBlock(block) ?? [];
        if (typeof block.data !== 'string' || block.data.length > imageBudget) { truncated = true; return []; }
        try {
          const { mimeType } = decodeImageUrl(`data:${block.mimeType};base64,${block.data}`);
          imageBudget -= block.data.length;
          return { type: 'image', mimeType, data: block.data };
        } catch { return []; }
      }) : [];
    if (original && Array.isArray(content)) content.unshift({ type: 'text', text: original });
    const projected: Message = { role: m.role, content, timestamp: m.timestamp, entryId: m.entryId,
      ...(original ? { desktopInput: { version: 1, text: original } } : {}),
      customType: exposedText(m.customType, 128), isError: m.isError, stopReason: exposedText(m.stopReason, 64),
      errorMessage: m.isError || m.stopReason === 'error' ? 'Step Code reported an error on the host.' : undefined,
      toolCallId: m.toolCallId, toolName: exposedText(m.toolName, 128),
      command: exposedText(m.command), output: exposedText(m.output), summary: exposedText(m.summary),
    };
    const review = reviewResult(m);
    if (review) projected.details = { ...review, reason: exposedText(review.reason, 128) };
    if (isReviewInput(m)) projected.details = { version: 1, source: 'completion-review', reviewId: exposedText(m.details?.reviewId, 128) };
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
