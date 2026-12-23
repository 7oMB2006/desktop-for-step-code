import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Windows launchers can exit before every inherited Playwright pipe reaches EOF.
const processExists = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code !== 'ESRCH'; }
};

export function fixtureBrowserPort(value) {
  if (typeof value !== 'string' || value.length > 256) return undefined;
  const match = /^([1-9][0-9]{0,4})\r?\n\/devtools\/browser\/[a-f0-9-]{36}(?:\r?\n)?$/i.exec(value);
  const port = match ? Number(match[1]) : 0;
  return port > 0 && port <= 65535 ? port : undefined;
}

// Node and Chromium use separate inspector connections. Capture only this
// launch's unique loopback endpoints before shutdown, never arbitrary handles.
export function releaseExitedFixtureInspector(app, identity, handles = process._getActiveHandles(), alive = processExists) {
  if (!Number.isSafeInteger(identity?.pid) || identity.pid <= 0
    || !Number.isSafeInteger(identity.debugPort) || identity.debugPort <= 0 || identity.debugPort > 65535) return () => {};
  const ports = new Set([identity.debugPort, identity.browserPort]
    .filter(port => Number.isSafeInteger(port) && port > 0 && port <= 65535));
  const sockets = [...ports].flatMap(port => {
    const matches = handles.filter(socket => socket.remoteAddress === '127.0.0.1'
      && socket.remotePort === port && typeof socket.destroy === 'function' && !socket.destroyed);
    return matches.length === 1 ? matches : [];
  });
  if (!sockets.length) return () => {};
  const child = app.process();
  const timer = setInterval(() => {
    if (sockets.every(socket => socket.destroyed)) { clearInterval(timer); return; }
    if (child.exitCode !== 0 || app.windows().some(page => !page.isClosed()) || alive(identity.pid)) return;
    clearInterval(timer);
    for (const socket of sockets) if (!socket.destroyed) socket.destroy();
  }, 25);
  timer.unref();
  return () => clearInterval(timer);
}

export function releaseExitedFixturePipes(app) {
  const child = app.process();
  const pages = app.windows();
  let pendingRelease;
  const ready = () => child.exitCode === 0 && !app.windows().some(page => !page.isClosed());
  const release = () => {
    if (!ready() || pendingRelease) return;
    // Finish forwarding page/exit events before disposal. Context closure can
    // itself wait for launcher pipe EOF, so it cannot gate releasing these pipes.
    pendingRelease = setImmediate(() => {
      pendingRelease = undefined;
      if (ready()) for (const pipe of child.stdio ?? [child.stdout, child.stderr]) pipe?.destroy();
    });
  };
  child.on('exit', release);
  for (const page of pages) page.on('close', release);
  release();
  return () => {
    clearImmediate(pendingRelease);
    child.off('exit', release);
    for (const page of pages) page.off('close', release);
  };
}

// Both the launcher and controller must finish; an exit event cannot abandon app.close().
export async function closeDesktopFixtureAndWait(app, timeout = 30000) {
  const child = app.process();
  const context = app.context();
  const trace = process.env.CI_DFSC_QUIT_TRACE === '1';
  const callsite = trace ? new Error('Fixture shutdown requested here') : undefined;
  let fixtureStage = 'starting';
  let hostStage = 'not-observed';
  let partialLine = '';
  const onHostTrace = chunk => {
    const lines = (partialLine + chunk.toString()).split(/\r?\n/);
    partialLine = lines.pop();
    // Do not retain or print unrelated application stderr.
    if (partialLine.length > 64) partialLine = '!';
    for (const line of lines) {
      const match = /^DFSC fixture quit stage: ([a-z-]{1,32})$/.exec(line);
      if (!match) continue;
      if (match[1] !== 'failed') hostStage = match[1];
      console.error(line);
    }
  };
  if (trace) child.stderr?.on('data', onHostTrace);
  let contextFinished = false;
  let launcherFinished = child.exitCode !== null;
  let controllerFinished = false;
  let onContextClose;
  const contextClosed = new Promise(resolve => {
    onContextClose = () => { contextFinished = true; resolve(); };
    context.once('close', onContextClose);
  });
  let onExit;
  const exited = new Promise(resolve => {
    if (launcherFinished) resolve();
    else {
      onExit = () => { launcherFinished = true; resolve(); };
      child.once('exit', onExit);
    }
  });
  let timer;
  let timeoutMessage;
  try {
    await Promise.race([
      Promise.all([closeDesktopFixture(app, stage => { fixtureStage = stage; })
        .then(() => { controllerFinished = true; }), exited, contextClosed]),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timeoutMessage = `Fixture shutdown timed out after ${timeout}ms `
            + `(controllerClosed=${controllerFinished}, launcherExited=${launcherFinished}, contextClosed=${contextFinished}, `
            + `fixtureStage=${fixtureStage}, hostStage=${hostStage})`;
          reject(new Error(timeoutMessage));
        }, timeout);
      }),
    ]);
  } catch (error) {
    // The market verifier may make another close attempt in its finally block.
    if (callsite) console.error(timeoutMessage ?? `Fixture shutdown failed (${fixtureStage}, ${hostStage})`, callsite.stack);
    throw error;
  } finally {
    if (trace) child.stderr?.off('data', onHostTrace);
    clearTimeout(timer);
    context.off('close', onContextClose);
    if (onExit) child.off('exit', onExit);
  }
}

// Isolated fixtures must still exercise orderly shutdown and flush their saved state.
export async function closeDesktopFixture(app, onStage = () => {}) {
  onStage('inspector');
  const inspector = process.platform === 'win32' && typeof app.evaluate === 'function'
    ? await app.evaluate(({ app }) => ({ pid: process.pid, debugPort: process.debugPort,
      userData: app.getPath('userData') })).catch(() => undefined) : undefined;
  if (typeof inspector?.userData === 'string') {
    const activePort = await readFile(join(inspector.userData, 'DevToolsActivePort'), 'utf8').catch(() => undefined);
    inspector.browserPort = fixtureBrowserPort(activePort);
  }
  const disposeInspector = inspector ? releaseExitedFixtureInspector(app, inspector) : () => {};
  const pages = app.windows();
  onStage('quit-review-setup');
  for (const page of pages) {
    await page.evaluate(() => {
      if (!window.desktop) return;
      const answer = state => {
        if (state?.request?.phase === 'review') {
          void window.desktop.quitRespond(state.request.id, true).catch(() => {});
        }
      };
      window.desktop.onEvent(event => {
        if (event.type === 'desktop_quit_review') answer(event.state);
      });
      void window.desktop.snapshot().then(value => answer(value.quitReview)).catch(() => {});
    }).catch(() => {});
  }
  const dispose = releaseExitedFixturePipes(app);
  onStage('app-close');
  try { await app.close(); }
  finally { dispose(); disposeInspector(); }
}
