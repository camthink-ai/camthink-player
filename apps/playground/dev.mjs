import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const logs = join(directory, 'logs');
mkdirSync(logs, { recursive: true });

const output = createWriteStream(join(logs, 'dev-output.log'), { flags: 'a' });
const errors = createWriteStream(join(logs, 'dev-error.log'), { flags: 'a' });
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error('Start the playground with pnpm.');

const child = spawn(process.execPath, [
  pnpm, '--filter', 'ck-player-playground-frontend',
  '--filter', 'ck-player-playground-backend', '--parallel', '--stream', 'dev',
], { cwd: directory, stdio: ['inherit', 'pipe', 'pipe'] });

child.stdout.pipe(process.stdout);
child.stdout.pipe(output);
child.stderr.pipe(process.stderr);
child.stderr.pipe(errors);
child.on('error', (error) => {
  console.error(error);
  process.exitCode = 1;
});
child.on('exit', (code, signal) => {
  if (signal) process.exitCode = 1;
  else process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
