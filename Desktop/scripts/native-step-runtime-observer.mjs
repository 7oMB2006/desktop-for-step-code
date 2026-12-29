// Playwright serializes this function. It must run without transpiler helpers
// or bindings from the fixture process.
export function installNativeStepRuntimeObserver({ app }, cwd) {
  const cp = process.getBuiltinModule('node:child_process');
  const path = process.getBuiltinModule('node:path');
  const spawn = cp.spawn;
  const starts = [];
  const routeStarts = { resident: 0, workspaceCLI: 0, observerFailures: 0 };
  Reflect.set(app, Symbol.for('native-step-smoke-processes'), starts);
  Reflect.set(app, Symbol.for('native-step-smoke-route-starts'), routeStarts);
  cp.spawn = function (...args) {
    const child = Reflect.apply(spawn, this, args);
    try {
      if (child.pid && Array.isArray(args[1]) && args[1].includes('--desktop-resident-stdio')) routeStarts.resident++;
      if (!Array.isArray(args[1]) || typeof args[2]?.cwd !== 'string' || path.relative(cwd, args[2].cwd) !== '' || !child.pid) return child;
      let command = args[1];
      let job;
      const spec = command.indexOf('-Spec');
      if (spec !== -1) {
        const frame = JSON.parse(Buffer.from(command[spec + 1], 'base64').toString('utf8'));
        command = frame.args ?? [];
        job = frame.job;
      }
      if (!command.includes('--mode') || !command.some(arg => /[\\/]step[\\/]dist[\\/]bundle[\\/]step\.js$/.test(arg))) return child;
      routeStarts.workspaceCLI++;
      const start = { launcherPid: child.pid, cliPid: job ? undefined : child.pid, job,
        native: command.some(arg => /[\\/](?:revisions|native-step-market)[\\/]/.test(arg)) };
      starts.push(start);
      if (job) {
        const stdout = child.stdout;
        if (!stdout) throw new Error('Fixture cannot observe a Windows Job without stdout');
        let prefix = '';
        const onData = chunk => {
          try {
            prefix += chunk.toString('utf8');
            const end = prefix.indexOf('\n');
            if (end < 0 && prefix.length < 512) return;
            stdout.off('data', onData);
            if (end < 0 || end >= 512) { routeStarts.observerFailures++; return; }
            const value = JSON.parse(prefix.slice(0, end));
            if (value.type === 'dfsc_runtime_job' && value.job === job && Number.isSafeInteger(value.pid) && value.pid > 0)
              start.cliPid = value.pid;
            else routeStarts.observerFailures++;
          } catch { routeStarts.observerFailures++; }
        };
        stdout.on('data', onData);
      }
      try { Reflect.get(app, Symbol.for('native-step-first-send-worker'))?.(child, job); } catch {}
    } catch {
      // Observation failure is asserted at fixture shutdown. Never change
      // spawn's result after the application already owns a live process.
      routeStarts.observerFailures++;
    }
    return child;
  };
}
