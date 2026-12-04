import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

const demoDir = path.resolve(import.meta.dirname, '..');
const rootDir = path.resolve(demoDir, '..');

const sdkBuild = spawnSync('npm', ['run', 'build', '-w', '@pairmyapp/sdk'], {
  cwd: rootDir,
  stdio: 'inherit',
});

if (sdkBuild.status !== 0) {
  process.exit(sdkBuild.status ?? 1);
}

const viteBin = path.resolve(rootDir, 'node_modules', '.bin', 'vite');

const children = [
  spawn(viteBin, ['--config', 'desktop/vite.config.ts'], {
    cwd: demoDir,
    stdio: 'inherit',
  }),
  spawn(viteBin, ['--config', 'mobile/vite.config.ts'], {
    cwd: demoDir,
    stdio: 'inherit',
  }),
];

let shuttingDown = false;

function shutdown(exitCode = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      child.kill('SIGTERM');
    }
  }

  process.exitCode = exitCode;
}

for (const child of children) {
  child.on('exit', (code) => {
    if (!shuttingDown) {
      shutdown(code ?? 0);
    }
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
