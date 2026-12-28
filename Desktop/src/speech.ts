export interface SpeechConfig {
  source: 'follow' | 'custom' | 'local';
  endpoint: string;
  model: string;
  language: string;
}
export interface SpeechSettings extends SpeechConfig {
  revision: string;
  hasKey: boolean;
  acknowledged: boolean;
  followAvailable: boolean;
  followChannel?: 'plan' | 'api';
  followRegion?: 'cn' | 'global';
}
export type VoiceRequest = { action: 'open'; voice: string; channel: 'plan' | 'api' }
  | { action: 'send'; session: string; pcm: string } | { action: 'read' | 'close' | 'interrupt'; session: string };
export interface SpeechBridge {
  realtimeVoice?(request: VoiceRequest): Promise<{ session: string; pcm: string; text: string; done: boolean }>;
  speechSettings(): Promise<SpeechSettings>;
  saveSpeech(config: SpeechConfig, revision: string, key?: string): Promise<SpeechSettings>;
  acknowledgeSpeech(revision: string): Promise<SpeechSettings>;
  beginSpeech(owner?: import('./worker-management').NativeRef): Promise<{ id: string }>;
  transcribeSpeech(id: string, audio: Uint8Array, sequence?: number): Promise<string>;
  finishSpeech(id: string): Promise<void>;
  cancelSpeech(id: string): Promise<void>;
}
