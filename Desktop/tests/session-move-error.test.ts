import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sessionMoveError } from '../src/session-move-error';

test('wrapped image failures do not blame queued work or expose paths', () => {
  for (const [reason, label] of Object.entries({ missing: '缺失', corrupt: '损坏', scope: '归属', limit: '限制',
    storage: '写入', conflict: '变化', format: '格式', invalid: '格式' })) {
    const error = new Error(`Error invoking remote method: Session image: attachment-${reason} /private`);
    assert.ok(sessionMoveError(error, true).includes(label));
    assert.doesNotMatch(sessionMoveError(error, false), /private|queued/);
  }
});

test('Move errors distinguish live hosts, associated tasks and unavailable ownership', () => {
  const wrapped = (code: string) => new Error(`Error invoking remote method 'desktop': Error: ${code}`);
  assert.match(sessionMoveError(wrapped('MOVE_CRON_HOST: job-1, job_2'), true), /正在承载.*job-1, job_2/);
  assert.match(sessionMoveError(wrapped('MOVE_CRON_ASSOCIATED: owned'), true), /关联的持久.*owned/);
  assert.match(sessionMoveError(wrapped('MOVE_CRON_UNAVAILABLE'), true), /无需清空其他会话/);
  assert.match(sessionMoveError(wrapped('MOVE_CRON_HOST: task'), false), /hosting.*task/);
  assert.match(sessionMoveError(wrapped('MOVE_CRON_ASSOCIATED: task'), false), /owns saved.*task/);
  assert.match(sessionMoveError(wrapped('MOVE_CRON_UNAVAILABLE: runtime'), false), /isolation support/);
  assert.doesNotMatch(sessionMoveError(wrapped('MOVE_CRON_UNAVAILABLE: runtime'), false), /remote method/);
});

test('Move errors identify unavailable background verification without blaming the destination folder', () => {
  for (const message of ['Background agent output safety is unavailable', 'Background agent snapshot unavailable', 'Background ownership changed; try again']) {
    assert.match(sessionMoveError(new Error(message), false), /background.*verif|runtime/i);
    assert.doesNotMatch(sessionMoveError(new Error(message), false), /destination folder/i);
    assert.match(sessionMoveError(new Error(message), true), /后台.*核验|运行时/);
  }
});

test('Move errors retain existing busy, directory, goal and background guidance', () => {
  assert.match(sessionMoveError(new Error('Pause active goal'), false), /Pause/);
  assert.match(sessionMoveError(new Error('Wait for background agents'), false), /Background/);
  assert.match(sessionMoveError(new Error('ENOENT'), false), /folder/);
  assert.match(sessionMoveError(new Error('Session operation in progress'), false), /queued messages/);
  assert.match(sessionMoveError(undefined, true), /未能移动/);
});
