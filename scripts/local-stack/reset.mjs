#!/usr/bin/env node
// Empties a running local stack: accounts, projects, files, mails. Keeps the schema and the
// rows that migrations inserted.
//
//   node scripts/local-stack/reset.mjs [http://127.0.0.1:<port>]    default: $LOCAL_STACK_URL
const target = process.argv[2] ?? process.env.LOCAL_STACK_URL;
try {
  if (!target) throw new Error('pass the URL that start.mjs printed, or set LOCAL_STACK_URL');
  const { protocol, hostname } = new URL(target);
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(hostname)) {
    throw new Error(`refusing to reset ${hostname}: it is not on this machine`);
  }
  // Only the local stack has this route; it is not part of Supabase's API.
  const response = await fetch(new URL('/local/reset', target), { method: 'POST', headers: { 'x-local-stack': '1' } });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  console.log('local-stack: all data removed');
} catch (error) {
  console.error(`local-stack: ${error.cause?.message ?? error.message}`);
  process.exit(1);
}
