import type { Content, Message, RuntimeEvent } from './contracts';
import { applyElapsedTimings } from './elapsed-time';
import { preserveWorkflow } from './workflow-state';
import { isUserMessage } from './user-message';
import { cronMessage } from './cron-message';

// A new run is already stoppable before its prompt reaches the transcript.
// Review and recovery continuations still own the existing response.
export function awaitingTurnMessage(event: RuntimeEvent): boolean | undefined {
  if (event.type === 'agent_start') return !event.desktopReviewContinuation && !event.desktopRecoveryContinuation;
  if (event.type === 'agent_end' || event.type === 'desktop_exit' || event.type === 'tool_execution_start') return false;
  if (event.type !== 'message_start' && event.type !== 'message_update' && event.type !== 'message_end') return;
  const message = event.message;
  if (!message) return event.assistantMessageEvent ? false : undefined;
  if (message.display !== false && (isUserMessage(message) || message.role === 'assistant' || cronMessage(message))) return false;
}

export function applyMessageEvent(messages: Message[], event: RuntimeEvent): Message[] {
  messages = applyElapsedTimings(messages, event);
  // Execution progress and persisted message events describe the same tool result.
  // Match by call ID rather than role: concurrent calls can finish out of order.
  if (['message_start', 'message_update', 'message_end'].includes(event.type)
    && event.message?.role === 'toolResult' && event.message.toolCallId) {
    const existing = messages.findIndex(message =>
      message.role === 'toolResult' && message.toolCallId === event.message!.toolCallId);
    if (existing >= 0) {
      const next = [...messages];
      next[existing] = preserveWorkflow(messages[existing], event.message);
      return next;
    }
    return [...messages, preserveWorkflow(undefined, event.message)];
  }
  if (event.type === 'message_start') return event.message ? [...messages, event.message] : messages;
  if (event.type === 'message_end' || (event.type === 'message_update' && event.message)) {
    if (!event.message) return messages;
    const next = [...messages];
    if (next.at(-1)?.role === event.message.role) next[next.length - 1] = event.message;
    else next.push(event.message);
    return next;
  }
  if (event.type !== 'message_update') return messages;
  const delta = event.assistantMessageEvent;
  const index = delta?.contentIndex;
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant' || !Number.isInteger(index) || index < 0 || index > 10000) return messages;
  const content: Content[] = Array.isArray(last.content) ? [...last.content] : [];
  const previous = content[index];
  switch (delta.type) {
    case 'text_start': content[index] = { type: 'text', text: '' }; break;
    case 'text_delta': content[index] = { type: 'text', text: (previous?.text ?? '') + (delta.delta ?? '') }; break;
    case 'text_end': content[index] = { type: 'text', text: delta.content ?? '' }; break;
    case 'thinking_start': content[index] = { type: 'thinking', thinking: '' }; break;
    case 'thinking_delta': content[index] = { type: 'thinking', thinking: (previous?.thinking ?? '') + (delta.delta ?? '') }; break;
    case 'thinking_end': content[index] = { type: 'thinking', thinking: delta.content ?? '' }; break;
    case 'toolcall_start': content[index] = { type: 'toolCall', id: delta.id, name: delta.toolName, arguments: {} }; break;
    case 'toolcall_end': content[index] = delta.toolCall; break;
    // Tool argument deltas are incomplete JSON. Render the authoritative object at toolcall_end.
    default: return messages;
  }
  return [...messages.slice(0, -1), { ...last, content }];
}

/**
 * A tool's result arrives as its own runtime event, not as a message delta, so without this the
 * caller sees the tool as unfinished until the turn ends and the whole history is refetched.
 * Partial results are attached too and replaced by the final one, which is what lets a long
 * subagent run show progress instead of a frozen running state.
 */
export function applyToolResult(messages: Message[], event: RuntimeEvent): Message[] {
  if (event.type !== 'tool_execution_end' && event.type !== 'tool_execution_update') return messages;
  const toolCallId = typeof event.toolCallId === 'string' ? event.toolCallId : '';
  if (!toolCallId) return messages;
  const source = event.type === 'tool_execution_end' ? event.result : event.partialResult;
  if (!source || typeof source !== 'object') return messages;
  const result: Message = {
    role: 'toolResult',
    toolCallId,
    toolName: typeof event.toolName === 'string' ? event.toolName : undefined,
    content: Array.isArray(source.content) ? source.content : typeof source.content === 'string' ? source.content : '',
    isError: event.type === 'tool_execution_end' ? Boolean(event.isError) : false,
    desktopToolPending: event.type === 'tool_execution_update',
    timestamp: Date.now(),
    ...(source.details && typeof source.details === 'object' ? { details: source.details as Message['details'] } : {}),
  };
  // Replace the result already attached to this call, otherwise a repeat event orphans the old one.
  // The final event is authoritative, so a result without details clears whatever a partial left.
  const existing = messages.findIndex(message => message.role === 'toolResult' && message.toolCallId === toolCallId);
  if (existing >= 0) {
    const next = [...messages];
    next[existing] = preserveWorkflow(next[existing], { ...next[existing], ...result, details: result.details });
    return next;
  }
  return [...messages, preserveWorkflow(undefined, result)];
}
