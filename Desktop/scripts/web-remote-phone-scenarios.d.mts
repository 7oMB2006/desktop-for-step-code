interface ProviderMessage {
  role: string;
  content?: string | { type: string; text?: string }[] | null;
}

interface ScenarioResponse {
  writeHead(statusCode: number, headers: Record<string, string>): void;
  write(text: string): void;
  end(text: string): void;
  once(event: 'close', listener: () => void): void;
}

export const phonePrompts: Record<'inspect' | 'question' | 'plan' | 'stop', string>;
export const phoneNote: { path: string; before: string; after: string };
export const phoneModel: { id: string; name: string; contextWindow: number; maxTokens: number };
export function latestPhoneInput(messages: ProviderMessage[]): string;
export function replyPhoneScenario(payload: { messages: ProviderMessage[] }, response: ScenarioResponse, workspace: string): boolean;
