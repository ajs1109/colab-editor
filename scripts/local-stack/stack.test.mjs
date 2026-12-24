// Checks the stand-in itself, with the installed supabase-js. Run it with
//   node scripts/local-stack/start.mjs -- node --test scripts/local-stack/stack.test.mjs
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { PgClient } from './lib/pg.mjs';

const url = process.env.LOCAL_STACK_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const socket = { socketDir: process.env.LOCAL_STACK_PG_DIR, port: Number(process.env.LOCAL_STACK_PG_PORT) };
const run = randomBytes(4).toString('hex'); // keeps repeated runs on one stack apart

const local = (method, path, body) =>
  fetch(`${url}/local${path}`, { method, headers: { 'x-local-stack': '1' }, body: body && JSON.stringify(body) });

const clients = [];
function client(options = {}) {
  const c = createClient(url, anonKey, { ...options, auth: { persistSession: false, autoRefreshToken: false } });
  clients.push(c);
  return c;
}

async function user(name, options) {
  const email = `${name}-${run}@example.test`;
  const created = await fetch(`${url}/auth/v1/admin/users`, {
    method: 'POST',
    headers: {
      apikey: process.env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email, password: 'password', email_confirm: true }),
  });
  assert.equal(created.status, 200, await created.clone().text());
  const c = client(options);
  const { data, error } = await c.auth.signInWithPassword({ email, password: 'password' });
  assert.ifError(error);
  await c.realtime.setAuth(data.session.access_token);
  return Object.assign(c, { id: data.user.id, session: data.session });
}

const subscribe = (channel) =>
  new Promise((resolve) => channel.subscribe((status, error) => resolve({ status, message: error?.message })));

/** Collects what a callback receives and lets a test wait for the nth item. */
function inbox() {
  const items = [];
  let wake = () => {};
  return {
    items,
    push: (item) => { items.push(item); wake(); },
    async wait(count) {
      const deadline = AbortSignal.timeout(5000);
      while (items.length < count) {
        await new Promise((resolve, reject) => {
          wake = resolve;
          deadline.onabort = () => reject(new Error(`got ${items.length} of ${count}`));
        });
      }
      return items;
    },
  };
}

let db; // connected as `postgres`, like our migrations
let admin;
let ada;
let bob;
const room = (name) => `selftest:${run}:${name}`;

before(async () => {
  db = await PgClient.connect({ ...socket, user: 'postgres' });
  admin = await PgClient.connect({ ...socket, user: 'supabase_admin' });
  [ada, bob] = await Promise.all([user('ada'), user('bob', { realtime: { vsn: '1.0.0' } })]);
  // Everyone signed in may read; only ada may send. A topic ending in ":broken" hits a bad cast.
  await db.query(`
    drop policy if exists selftest_read on realtime.messages;
    drop policy if exists selftest_write on realtime.messages;
    create policy selftest_read on realtime.messages for select to authenticated
      using (realtime.topic() like 'selftest:${run}:%' and realtime.topic() not like '%:secret'
             and (realtime.topic() not like '%:broken' or realtime.topic()::uuid is not null));
    create policy selftest_write on realtime.messages for insert to authenticated
      with check (realtime.topic() like 'selftest:${run}:%' and (select auth.uid()) = '${ada.id}');
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('selftest', 'selftest', true, 1000, '{image/png}') on conflict do nothing;
    drop policy if exists selftest_objects_insert on storage.objects;
    drop policy if exists selftest_objects_rest on storage.objects;
    create policy selftest_objects_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'selftest' and (storage.foldername(name))[1] = (select auth.uid())::text);
  `);
});

after(async () => {
  for (const c of clients) c.realtime.disconnect();
  db?.end();
  admin?.end();
});

test('migrations run without the rights that Supabase withholds', async () => {
  await assert.rejects(db.query('alter table realtime.messages enable row level security'), /must be owner/);
  await assert.rejects(db.query('create function auth.mine() returns int language sql as $$ select 1 $$'), /permission denied|must be owner/);
  await assert.rejects(db.query('drop table storage.objects cascade'), /must be owner/);
  await assert.rejects(db.query('delete from storage.objects'), /Direct deletion/);
  const [role] = await db.query('select rolsuper from pg_roles where rolname = current_user', []);
  assert.equal(role.rolsuper, false);
});

test('the gateway wants an API key', async () => {
  assert.equal((await fetch(`${url}/rest/v1/users`)).status, 401);
  assert.equal((await fetch(`${url}/rest/v1/users`, { headers: { apikey: 'wrong' } })).status, 401);
  assert.equal((await fetch(`${url}/local/health`)).status, 403);
});

test('sign-up needs the emailed link', async () => {
  const c = client();
  const email = `new-${run}@example.test`;
  const { data, error } = await c.auth.signUp({ email, password: 'password' });
  assert.ifError(error);
  assert.equal(data.session, null);
  const mail = await (await local('GET', `/mail?wait=5000&to=${encodeURIComponent(email)}`)).json();
  assert.match(mail.links[0], new RegExp(`^${url}/auth/v1/verify\\?`));
  assert.equal((await fetch(mail.links[0], { redirect: 'manual' })).status, 303);
  assert.ifError((await c.auth.signInWithPassword({ email, password: 'password' })).error);
});

test('broadcast between protocol 2.0.0 and 1.0.0, public channel', async () => {
  const [got, back] = [inbox(), inbox()];
  const a = ada.channel(room('public'), { config: { broadcast: { ack: true } } }).on('broadcast', { event: '*' }, back.push);
  const b = bob.channel(room('public')).on('broadcast', { event: 'hi' }, got.push);
  assert.equal((await subscribe(a)).status, 'SUBSCRIBED');
  assert.equal((await subscribe(b)).status, 'SUBSCRIBED');
  assert.equal(await a.send({ type: 'broadcast', event: 'hi', payload: { text: 'żółć 🙂' } }), 'ok');
  assert.deepEqual((await got.wait(1))[0].payload, { text: 'żółć 🙂' });
  await b.send({ type: 'broadcast', event: 're', payload: { n: 1 } });
  assert.deepEqual((await back.wait(1))[0].payload, { n: 1 });
  assert.equal(back.items.length, 1, 'no echo without self: true');
});

test('binary broadcast', async () => {
  const eve = await user('eve');
  const got = inbox();
  const a = ada.channel(room('binary'));
  const e = eve.channel(room('binary')).on('broadcast', { event: 'bytes' }, got.push);
  await subscribe(a);
  await subscribe(e);
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  await a.send({ type: 'broadcast', event: 'bytes', payload: bytes.buffer });
  const [message] = await got.wait(1);
  assert.deepEqual(new Uint8Array(message.payload), bytes);
});

test('private channels obey the policies on realtime.messages', async () => {
  const options = { config: { private: true, broadcast: { ack: true } } };
  const denied = await subscribe(ada.channel(room('secret'), options));
  assert.equal(denied.status, 'CHANNEL_ERROR');
  assert.match(denied.message, /do not have permissions to read/);
  assert.equal((await subscribe(client().channel(room('p'), options))).status, 'CHANNEL_ERROR', 'signed out');
  assert.match((await subscribe(ada.channel(room('broken'), options))).message, /Policy error: invalid input syntax/);

  const [atAda, atBob] = [inbox(), inbox()];
  const a = ada.channel(room('p'), options).on('broadcast', { event: '*' }, atAda.push);
  const b = bob.channel(room('p'), options).on('broadcast', { event: '*' }, atBob.push);
  assert.equal((await subscribe(a)).status, 'SUBSCRIBED');
  assert.equal((await subscribe(b)).status, 'SUBSCRIBED');
  assert.equal(await b.send({ type: 'broadcast', event: 'x', payload: { from: 'bob' } }, { timeout: 300 }), 'timed out');
  assert.equal(await a.send({ type: 'broadcast', event: 'x', payload: { from: 'ada' } }), 'ok');
  assert.deepEqual((await atBob.wait(1))[0].payload, { from: 'ada' });
  assert.equal(await b.track({ x: 1 }), 'error');

  // The same name without `private` is another channel.
  const open = inbox();
  const eve = await user('eve2');
  await subscribe(eve.channel(room('p')).on('broadcast', { event: '*' }, open.push));

  // realtime.send(), delivered on commit only
  await assert.rejects(db.transaction(async () => {
    await db.query('select realtime.send($1, $2, $3)', [{ n: 0 }, 'db', room('p')]);
    throw new Error('rolled back');
  }), /rolled back/);
  await db.query('select realtime.send($1, $2, $3)', [{ n: 1 }, 'db', room('p')]);
  const message = (await atBob.wait(2))[1];
  assert.equal(message.event, 'db');
  assert.equal(message.payload.n, 1);
  assert.ok(message.payload.id);
  assert.equal(open.items.length, 0);
});

test('a new token is checked, and a lost right ends the subscription', async () => {
  const c = await user('mallory');
  const status = inbox();
  c.channel(room('renew'), { config: { private: true } }).subscribe(status.push);
  assert.deepEqual(await status.wait(1), ['SUBSCRIBED']);
  await db.query(`alter policy selftest_read on realtime.messages using
    (realtime.topic() like 'selftest:${run}:%' and realtime.topic() not like '%:secret' and (select auth.uid()) <> '${c.id}'
     and (realtime.topic() not like '%:broken' or realtime.topic()::uuid is not null))`);
  await new Promise((resolve) => setTimeout(resolve, 1100)); // a token issued in the same second is identical
  const { data } = await c.auth.refreshSession({ refresh_token: c.session.refresh_token });
  await c.realtime.setAuth(data.session.access_token);
  assert.deepEqual(await status.wait(2), ['SUBSCRIBED', 'CLOSED']);
});

test('presence: state, update, leave', async () => {
  const seen = inbox();
  const a = ada.channel(room('presence'), { config: { presence: { key: 'ada' } } });
  a.on('presence', { event: 'sync' }, () => seen.push(structuredClone(a.presenceState())));
  const b = bob.channel(room('presence'), { config: { presence: { key: 'bob' } } }).on('presence', { event: 'sync' }, () => {});
  await subscribe(a);
  await a.track({ cursor: 1 });
  await subscribe(b);
  await b.track({ cursor: 2 });
  await b.track({ cursor: 3 });
  const until = async (check) => {
    for (let n = 1; ; n++) if (check((await seen.wait(n))[n - 1])) return;
  };
  await until((s) => s.ada?.length === 1 && s.bob?.length === 1 && s.bob[0].cursor === 3);
  await bob.removeChannel(b);
  await until((s) => s.ada && !s.bob && seen.items.some((i) => i.bob));
});

test('faults: drop, and reconnecting after a lost connection', async () => {
  const topic = room('faults');
  const [got, status] = [inbox(), inbox()];
  const c = client({ realtime: { reconnectAfterMs: () => 50 } });
  c.channel(topic).on('broadcast', { event: '*' }, got.push).subscribe(status.push);
  await status.wait(1);
  const a = ada.channel(topic, { config: { broadcast: { ack: true } } });
  await subscribe(a);
  await local('POST', '/realtime/faults', { topic, drop: 1 });
  await a.send({ type: 'broadcast', event: 'lost', payload: {} });
  await local('DELETE', `/realtime/faults?topic=${encodeURIComponent(topic)}`);
  await a.send({ type: 'broadcast', event: 'kept', payload: {} });
  assert.equal((await got.wait(1))[0].event, 'kept');

  await local('POST', '/realtime/disconnect', { topic });
  const history = await status.wait(3);
  assert.equal(history[1], 'CHANNEL_ERROR');
  assert.equal(history.at(-1), 'SUBSCRIBED');
});

test('storage obeys the bucket and the policies on storage.objects', async () => {
  const bucket = ada.storage.from('selftest');
  const png = (text) => new Blob([text], { type: 'image/png' });
  const mine = `${ada.id}/${randomUUID()}.png`;

  assert.ifError((await bucket.upload(mine, png('one'))).error);
  assert.equal((await bucket.upload(mine, png('two'))).error.message, 'The resource already exists');
  assert.match((await bucket.upload(`${bob.id}/x.png`, png('x'))).error.message, /row-level security/);
  assert.match((await bucket.upload(`${ada.id}/x.txt`, new Blob(['x'], { type: 'text/plain' }))).error.message, /mime type/);
  assert.match((await bucket.upload(`${ada.id}/big.png`, png('x'.repeat(1001)))).error.message, /maximum allowed size/);

  const publicUrl = bucket.getPublicUrl(mine).data.publicUrl;
  const response = await fetch(publicUrl);
  assert.equal(await response.text(), 'one');
  assert.equal(response.headers.get('content-type'), 'image/png');

  // Without select and delete policies a removal reports success and removes nothing.
  assert.deepEqual((await bucket.remove([mine])).data, []);
  assert.equal((await fetch(publicUrl)).status, 200);
  await db.query(`create policy selftest_objects_rest on storage.objects for all to authenticated
    using (bucket_id = 'selftest' and owner_id = (select auth.uid())::text)`);
  assert.ifError((await bucket.upload(mine, png('three'), { upsert: true })).error);
  assert.equal(await (await fetch(publicUrl)).text(), 'three');
  assert.equal((await bucket.list(ada.id)).data.length, 1);
  assert.deepEqual((await bob.storage.from('selftest').remove([mine])).data, [], "someone else's file");
  assert.equal((await bucket.remove([mine])).data.length, 1);
  assert.equal((await fetch(publicUrl)).status, 404);
});
