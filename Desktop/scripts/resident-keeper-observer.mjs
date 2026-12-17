// Preloaded only by the acceptance harness. Observe the actual packaged helper
// without replacing its executable, consuming stdout, or extending host RPC.
import { subscribe } from 'node:diagnostics_channel';
import { normalize } from 'node:path';

const image = normalize(process.env.DFSC_RESIDENT_JOB_EXE).toLowerCase();
subscribe('tracing:child_process.spawn:end', ({ process: child }) => {
  const [executable, verb, job, ...rest] = child.spawnargs;
  if (verb !== 'hold' || rest.length || !/^Local\\DFSC-[a-f0-9-]{36}$/.test(job)
    || normalize(executable).toLowerCase() !== image) return;
  child.once('spawn', () => {
    // The runtime's own listener still receives and validates the same bytes.
    let pending = '';
    function receive(chunk) {
      pending += chunk;
      const end = pending.indexOf('\n');
      if (end < 0 && pending.length <= 512) return;
      child.stdout.off('data', receive);
      let receipt;
      try { receipt = end >= 0 && end <= 512 ? JSON.parse(pending.slice(0, end)) : null; }
      catch { receipt = null; }
      process.send?.({ job, pid: child.pid, receipt }, () => {});
    }
    child.stdout.on('data', receive);
  });
});
