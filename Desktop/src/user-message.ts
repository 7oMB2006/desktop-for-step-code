import type { Message } from './contracts';
import { isGuardRequest } from './auto-resume-message';

export function isUserMessage(message: Message): boolean {
  return message.display !== false && (message.role === 'user' && !isGuardRequest(message)
    || message.role === 'custom' && message.customType === 'desktop-goal-input');
}
