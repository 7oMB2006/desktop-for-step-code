import type { GuardStopReason, Message } from '../src/contracts';
import type { SessionRuntime } from './session-runtimes';
import { hasBackgroundWork } from './background-work';

export function guardPrompt(reason: GuardStopReason, zh: boolean, lastTool?: Message) {
  const cause = {
    repeated_tool_calls: ['重复调用工具没有取得实质进展', 'repeated tool calls made no progress'],
    repeated_reasoning_no_progress: ['反复推理没有取得实质进展', 'repeated reasoning made no progress'],
    single_turn_loop: ['本轮陷入重复循环', 'the turn got stuck in a loop'],
  }[reason];
  const prompt = zh
    ? `上一轮因${cause[0]}而自动停止。请先分析此前操作未能取得进展的原因，检查已有成果，保留已完成的工作。不要原样重复此前失败的操作，尝试其他可行路径继续完成原始任务。遵守原有授权范围，不要重复执行结果不明的写入或外部操作。如果需要我提供信息或作出决策，请明确说明阻塞原因并询问我。`
    : `The previous turn stopped automatically because ${cause[1]}. Identify why the previous approach stalled, check existing results and preserve completed work. Try a different approach to finish the original task instead of repeating failed steps. Stay within the original authorization. Do not repeat writes or external actions with uncertain outcomes. Explain any blocker and ask me for missing information or decisions.`;
  if (reason !== 'repeated_tool_calls' || lastTool?.role !== 'assistant' || lastTool.desktopImported
    || !Array.isArray(lastTool.content)) return prompt;
  const call = [...lastTool.content].reverse().find(block => block.type === 'toolCall');
  if (call?.name !== 'desktop_session_attachments' || call.historical) return prompt;
  // Use a fixed hint, never copy model-supplied arguments or tool output into a user turn.
  return prompt + (zh
    ? '\n如果仍需使用 desktop_session_attachments，取最近一组原图只传 {}。查看清单用 {"operation":"list"}。指定旧图时用 operation "export" 和清单中的真实 messageId，不要填空字符串或 "latest"。'
    : '\nIf desktop_session_attachments is still needed, send {} for the latest group of original images. Use {"operation":"list"} to inspect images. For older images use operation "export" with an exact messageId from the list, never an empty string or "latest".');
}

export function guardInput(message: Message) {
  if (message.role !== 'user' || message.desktopImported) return;
  if (typeof message.content === 'string') return message.content;
  if (message.content.length === 1 && message.content[0].type === 'text') return message.content[0].text;
}

export function canResumeGuard(worker: SessionRuntime, submissions: number) {
  const launch = worker.launch;
  return worker.status === 'connected' && !worker.busy && !worker.runActive && !worker.stopping
    && !worker.state?.isStreaming && !worker.state?.isCompacting && !worker.state?.pendingMessageCount
    && worker.submissions === submissions && !worker.queued && !worker.pendingUI.size && !worker.btwActive
    && !worker.remoteAttached && !worker.cronGated && !worker.mobileProposal && !hasBackgroundWork(worker)
    && !worker.pendingModel && !worker.modelUnavailable && !worker.providerRecoveryPending
    && !launch?.planArmed && !launch?.reviewArmed && !launch?.goalArmed && !launch?.ultracodeArmed
    && launch?.goal?.status !== 'active';
}
