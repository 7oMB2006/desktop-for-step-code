import { createHash, randomUUID } from 'node:crypto';
import type { UIRequest } from '../src/contracts';
import { redactApprovalText } from '../src/approval-presentation';
import { planReview } from '../src/plan-review';
import { questionnaire } from '../src/questionnaire';
import type { WebRemoteDecision } from '../src/web-remote';
import { remoteAnswer, remoteDecision } from './remote-manager-core';
import type { SessionRuntime } from './session-runtimes';

const identities = new WeakMap<UIRequest, string>();
const controlText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export function webRemoteDecision(request: UIRequest, worker: SessionRuntime) {
  const native = remoteDecision(request, worker);
  if (!native) return;
  const kind: WebRemoteDecision['kind'] = planReview(request) ? 'plan' : questionnaire(request) ? 'question'
    : request.method === 'input' ? 'plan-feedback' : native.title.startsWith('允许 Agent 提问？') ? 'question-permission' : 'permission';
  const title = redactApprovalText(native.title);
  const text = redactApprovalText(native.text);
  // Never offer an approval against a masked operation or altered plan.
  if ((kind === 'permission' || kind === 'plan') && (text !== native.text || text.includes('[redacted]'))) return;
  const formText = native.form?.flatMap(field => [field.text, ...field.options]) ?? [];
  if ([title, text, ...formText].some(value => controlText.test(value))) return;
  let identity = identities.get(request);
  if (!identity) { identity = randomUUID(); identities.set(request, identity); }
  const id = createHash('sha256').update(JSON.stringify([identity, native.signature])).digest('base64url');
  const view: WebRemoteDecision = { id, kind, title, text, options: native.options, ...(native.form ? { form: native.form } : {}) };
  return { view, answer: (option: number, form: unknown) => {
    if (!Number.isSafeInteger(option) || !native.options[option]
      || ((!native.form || option !== 0) && form !== undefined)) return;
    try { return remoteAnswer(request, native, native.options[option], form); } catch { return; }
  } };
}
