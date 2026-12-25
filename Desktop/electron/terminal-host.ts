import { spawn, type IPty } from 'node-pty';
import { createInterface } from 'node:readline';
import { lstatSync, realpathSync } from 'node:fs';

let pty: IPty | undefined;
let sequence = 0;
const pending = new Map<number, number>();
let outstanding = 0;
let paused = false;
const job = !process.send && process.argv.includes('--terminal-job');
let directory: { path: string; dev: string; ino: string } | undefined;
function checkDirectory() {
  if (!job) return;
  if (!directory || realpathSync.native(directory.path) !== directory.path) throw new Error('Directory changed');
  const info = lstatSync(directory.path, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink() || String(info.dev) !== directory.dev || String(info.ino) !== directory.ino)
    throw new Error('Directory changed');
}
const send = (message: unknown) => {
  if (job) process.stdout.write(JSON.stringify(message) + '\n');
  else if (process.connected) process.send?.(message);
};
const disconnect = () => job ? process.stdin.destroy() : process.disconnect();
function receive(message: any) {
  try {
    if (message.type === 'start' && !pty) {
      directory = message.directory;
      if (job && directory?.path !== message.cwd) throw new Error('Directory changed');
      checkDirectory();
      const initialize = "if (Get-Module -ListAvailable PSReadLine) { Import-Module PSReadLine; Set-PSReadLineOption -HistorySaveStyle SaveNothing; if ((Get-Command Set-PSReadLineOption).Parameters.ContainsKey('PredictionSource')) { Set-PSReadLineOption -PredictionSource None } }";
      const args = process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-NoExit', '-Command', initialize]
        : !message.isolated ? ['-l']
        : process.platform === 'darwin' ? ['-f', '-i']
        : message.shell === '/bin/bash' ? ['--noprofile', '--norc', '-i'] : ['-i'];
      pty = spawn(message.shell, args, {
        name: 'xterm-256color', cwd: message.cwd, env: message.isolated ? { ...process.env, HISTFILE: '/dev/null' } : process.env,
        cols: message.cols, rows: message.rows, useConpty: true,
      });
      checkDirectory();
      send({ type: 'ready' });
      pty.onData(data => {
        const seq = ++sequence;
        const bytes = Buffer.byteLength(data);
        pending.set(seq, bytes); outstanding += bytes;
        send({ type: 'data', seq, data });
        if (outstanding >= 256 * 1024 && !paused) { paused = true; pty!.pause(); }
      });
      pty.onExit(({ exitCode }) => { send({ type: 'exit', exitCode }); process.exitCode = 0; disconnect(); });
    } else if (message.type === 'write') { checkDirectory(); pty?.write(message.data); }
    else if (message.type === 'resize') pty?.resize(message.cols, message.rows);
    else if (message.type === 'ack') {
      for (const [seq, bytes] of pending) {
        if (seq > message.seq) break;
        outstanding -= bytes; pending.delete(seq);
      }
      if (paused && outstanding <= 64 * 1024) { paused = false; pty?.resume(); }
    }
  } catch {
    send({ type: 'failed' });
    pty?.kill();
    disconnect();
  }
}
if (job) {
  const input = createInterface({ input: process.stdin });
  input.on('line', line => receive(JSON.parse(line)));
  input.on('close', () => pty?.kill());
} else process.on('message', receive);
process.on('SIGTERM', () => { try { pty?.kill(); } catch {} process.exit(0); });
process.on('disconnect', () => { try { pty?.kill(); } catch {} process.exit(0); });
