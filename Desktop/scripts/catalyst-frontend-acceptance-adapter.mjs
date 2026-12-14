// Appended to the pinned Catalyst preview page only in the isolated acceptance package.
import { connectFrontendHost } from './dfsc-frontend.mjs';

const panel = document.createElement('section');
panel.setAttribute('aria-label', 'DFSC frontend acceptance');
const fields = document.createElement('output');
fields.id = 'dfsc-catalyst-prefill';
const result = document.createElement('output');
result.id = 'dfsc-catalyst-models';
const submit = document.createElement('button');
submit.type = 'button';
submit.textContent = 'Return Catalyst result to Agent';
submit.disabled = true;
const send = document.createElement('button');
send.type = 'button';
send.textContent = 'Ask Agent to review the Catalyst setup';
send.disabled = true;
const response = document.createElement('output');
response.id = 'dfsc-catalyst-agent-result';
const progress = document.createElement('output');
progress.id = 'dfsc-catalyst-agent-progress';
panel.append(fields, result, submit, send, progress, response);
document.body.prepend(panel);

void connectFrontendHost().then(async host => {
  let job;
  const update = event => {
    if (event.status === 'invalidated') {
      fields.textContent = result.textContent = progress.textContent = response.textContent = '';
      submit.disabled = send.disabled = true;
    }
    if (event.status === 'request') {
      job = event.id;
      fields.textContent = String(event.fields.title ?? '');
      submit.disabled = false;
    }
  };
  host.subscribe(update);
  const { instruction } = await host.context();
  if (instruction) update(instruction);
  submit.addEventListener('click', async () => {
    submit.disabled = true;
    try {
      await host.begin('agent.frontend', { job, status: 'complete', text: fields.textContent,
        files: [{ name: 'catalyst-result.txt', text: 'Catalyst page returned this file.' }] }).result;
      submit.textContent = 'Sent to Agent';
    } catch (error) { submit.textContent = error.code ?? 'UNAVAILABLE'; }
  });
  const models = await host.begin('account.models').result;
  result.textContent = models.accountModels.join(', ');
  send.disabled = false;
  send.addEventListener('click', async () => {
    send.disabled = true;
    const operation = host.begin('agent.task', { title: 'Review the Catalyst setup', fields: { section: 'provider', count: 1 } });
    const events = [];
    const stop = host.subscribe(event => {
      if (event.id !== operation.id) return;
      events.push(event);
      progress.textContent = JSON.stringify(events);
    });
    try { response.textContent = JSON.stringify(await operation.result); }
    catch (error) { response.textContent = error.code ?? 'UNAVAILABLE'; }
    finally { stop(); }
  }, { once: true });
}).catch(error => { result.textContent = error.code ?? 'UNAVAILABLE'; });
