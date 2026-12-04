import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronPath = require('electron');

const args = process.argv.slice(2);
const child = spawn(electronPath, args.length ? args : ['.'], {
  stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  windowsHide: false
});

let shuttingDown = false;
let forceTimer = null;

function requestShutdown(signal) {
  if (child.exitCode !== null || child.killed) return;
  if (shuttingDown) {
    // Second Ctrl+C force-kills immediately so the developer is never stuck.
    child.kill();
    return;
  }
  shuttingDown = true;
  if (child.connected) {
    try { child.send({ type: 'dev-shutdown', signal }); }
    catch { child.kill(); return; }
    forceTimer = setTimeout(() => {
      if (child.exitCode === null && !child.killed) child.kill();
    }, 8000);
    forceTimer.unref();
  } else {
    child.kill(signal);
  }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  process.on(signal, () => requestShutdown(signal));
}

child.on('close', (code, signal) => {
  if (forceTimer) clearTimeout(forceTimer);
  if (shuttingDown && (code === 0 || code === null)) process.exit(0);
  if (code === null) {
    console.error(electronPath, 'exited with signal', signal);
    process.exit(1);
  }
  process.exit(code);
});
