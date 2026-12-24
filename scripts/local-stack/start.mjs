#!/usr/bin/env node
// Starts the local stand-in for Supabase. See README.md.
//
//   node scripts/local-stack/start.mjs              run until Ctrl-C; prints the app's variables
//   node scripts/local-stack/start.mjs -- <command> run the command with those variables, then stop
import { spawn } from 'node:child_process';
import { startStack } from './lib/stack.mjs';

const separator = process.argv.indexOf('--');
const command = separator < 0 ? [] : process.argv.slice(separator + 1);

let stack;
let child;
let stopping = false;

async function finish(code) {
  if (stopping) return;
  stopping = true;
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  }
  await stack?.stop();
  process.exit(code);
}

let interrupted = 0;
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  process.on(signal, () => {
    interrupted = code;
    if (stack) finish(code); // otherwise as soon as it has started
  });
}

try {
  const began = Date.now();
  stack = await startStack({
    port: Number(process.env.LOCAL_STACK_PORT) || undefined,
    siteUrl: process.env.LOCAL_STACK_SITE_URL,
    redirectUrls: process.env.LOCAL_STACK_REDIRECT_URLS,
    log: (line) => console.error(`local-stack: ${line}`),
  });
  if (interrupted) await finish(interrupted);
  console.error(
    `local-stack: ready in ${((Date.now() - began) / 1000).toFixed(1)} s, ` +
      `${stack.migrations.length} migrations applied, logs in ${stack.dir}`
  );
  stack.failure.then((error) => {
    if (stopping) return;
    console.error(`local-stack: ${error.message}`);
    finish(1);
  });

  if (command.length) {
    child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: { ...process.env, ...stack.env } });
    child.once('error', (error) => {
      console.error(`local-stack: ${error.message}`);
      finish(127);
    });
    child.once('exit', (code, signal) => finish(signal ? 1 : code));
  } else {
    for (const [name, value] of Object.entries(stack.env)) console.log(`${name}=${value}`);
  }
} catch (error) {
  console.error(`local-stack: ${error.message}`);
  process.exit(1);
}
