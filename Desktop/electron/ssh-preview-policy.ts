import { redactDiffText } from '../src/review-source';
import { createBoundedSecretRedactor } from './feedback-upstream/secret-redaction';

export function safePreviewText(text: unknown): text is string {
  if (typeof text !== 'string' || text.includes('\0') || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return false;
  // A match can cover only part of a multiline credential. Withhold the whole file.
  const scanned = createBoundedSecretRedactor().redact(text);
  return scanned.status === 'ready' && scanned.value === text && redactDiffText(text) === text;
}
