import type { Message } from './contracts';

export function isGuardRequest(message: Message): boolean {
  return message.role === 'user' && !message.desktopImported && message.desktopGuardRequest?.version === 1
    && message.desktopGuardRequest.source === 'local-guard-action';
}

export function isAutoResumeMessage(message: Message): boolean {
  return message.role === 'custom' && message.customType === 'step-auto-resume'
    && message.details?.version === 1 && message.details.kind === 'resume' && message.details.source === 'autopilot';
}
