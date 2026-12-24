// Puts the services together. Everything lives in one temporary directory.
import { appendFileSync } from 'node:fs';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { getBinaries } from './binaries.mjs';
import { createGateway } from './gateway.mjs';
import { sign } from './jwt.mjs';
import { PgClient, PgPool } from './pg.mjs';
import { RealtimeServer } from './realtime.mjs';
import {
  applyMigrations, authEnvironment, bootstrap, freePorts, startAuth, startPostgres, startPostgrest,
} from './services.mjs';
import { Mailbox, startSmtp } from './smtp.mjs';
import { Storage } from './storage.mjs';

// Not a secret: it only signs tokens for throwaway databases on this machine. It is constant so
// that a production build of the app, which contains the anon key, keeps working.
const JWT_SECRET = 'local-stack-for-tests-only-not-a-secret-0123456789';
const KEY_DATES = { iat: 1767225600, exp: 2082758400 }; // 2026 to 2036
const apiKey = (role) => sign({ iss: 'local-stack', ref: 'local', role, ...KEY_DATES }, JWT_SECRET);

const DATA_SCHEMAS = ['public', 'auth', 'storage', 'realtime'];

const tablesWithRows = async (client) => {
  const tables = await client.query(
    `select format('%I.%I', n.nspname, c.relname) as name
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p') and not c.relispartition
        and n.nspname in (select jsonb_array_elements_text($1::jsonb))`,
    [DATA_SCHEMAS]
  );
  if (!tables.length) return [];
  const counts = await client.query(
    tables.map(({ name }) => `select '${name}' as name, exists (select from ${name}) as filled`).join(' union all '),
    []
  );
  return counts.filter((t) => t.filled).map((t) => t.name);
};

/**
 * @param {{ port?: number, siteUrl?: string, redirectUrls?: string, log?: (line: string) => void }} options
 * @returns {Promise<{ env: Record<string, string>, dir: string, failure: Promise<Error>, reset(): Promise<void>, stop(): Promise<void> }>}
 */
export async function startStack({ port, siteUrl, redirectUrls, log = () => {} } = {}) {
  const undo = [];
  const stop = async () => {
    for (const step of undo.splice(0).reverse()) await step().catch((error) => log(`stop: ${error.message}`));
  };
  const stopChild = (child, signal) => () =>
    new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.stopping = true;
      child.once('exit', resolve);
      child.kill(signal);
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
    });

  try {
    const { postgrest, authDir } = await getBinaries();
    // In /tmp because unix socket paths must be short, and PostgreSQL may run as another user.
    const dir = await mkdtemp('/tmp/colab-stack-');
    await chmod(dir, 0o711);
    if (process.env.LOCAL_STACK_KEEP !== '1') undo.push(() => rm(dir, { recursive: true, force: true }));
    const writeLog = (line) => {
      log(line);
      try {
        appendFileSync(path.join(dir, 'gateway.log'), `${new Date().toISOString()} ${line}\n`);
      } catch {} // the directory is already gone
    };

    const [authPort, restPort, restAdminPort, freePort] = await freePorts(4);
    const gatewayPort = port || freePort;
    const publicUrl = `http://127.0.0.1:${gatewayPort}`;

    const postgres = await startPostgres(dir);
    undo.push(stopChild(postgres.child, 'SIGQUIT')); // immediate: the data is thrown away
    const { db } = postgres;

    const mailbox = new Mailbox();
    const smtp = await startSmtp(mailbox);
    undo.push(async () => smtp.close());

    const authEnv = authEnvironment({
      db, port: authPort, publicUrl, smtpPort: smtp.address().port, jwtSecret: JWT_SECRET,
      siteUrl: siteUrl ?? 'http://127.0.0.1:3000',
      redirectUrls: redirectUrls ?? 'http://127.0.0.1:*/**,http://localhost:*/**',
    });
    await bootstrap(db, authDir, authEnv, dir);
    const migrations = await applyMigrations(db);

    const services = [postgres.child];
    for (const child of await Promise.allSettled([
      startAuth(authDir, authEnv, dir),
      startPostgrest(postgrest, { db, port: restPort, adminPort: restAdminPort, jwtSecret: JWT_SECRET, dir }),
    ]).then((results) => {
      for (const r of results) if (r.status === 'fulfilled') undo.push(stopChild(r.value, 'SIGTERM'));
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      return results.map((r) => r.value);
    })) services.push(child);

    const pool = new PgPool(db, 6);
    undo.push(async () => pool.end());
    const storage = new Storage(pool, path.join(dir, 'storage'));
    const realtime = new RealtimeServer({
      db, pool, jwtSecret: JWT_SECRET, log: writeLog,
      maxBytes: Number(process.env.LOCAL_STACK_REALTIME_MAX_BYTES) || undefined,
    });
    await realtime.listen();
    undo.push(async () => realtime.close());

    // Rows that exist now come from the migrations (reserved names, buckets): reset keeps them.
    const admin = await PgClient.connect(db);
    undo.push(async () => admin.end());
    const seeded = new Set(await tablesWithRows(admin));
    const reset = async () => {
      const dirty = (await tablesWithRows(admin)).filter((name) => !seeded.has(name));
      if (dirty.length) await admin.query(`truncate ${dirty.join(', ')} cascade`);
      await storage.clear();
      mailbox.clear();
      realtime.faults.clear();
      realtime.accepting = true;
    };

    const gateway = createGateway({
      rest: restPort, auth: authPort, storage, realtime, mailbox, jwtSecret: JWT_SECRET, reset, log: writeLog,
    });
    await new Promise((resolve, reject) => gateway.once('error', reject).listen(gatewayPort, '127.0.0.1', resolve));
    undo.push(async () => {
      gateway.close();
      gateway.closeAllConnections();
    });

    const failure = Promise.race(services.map((child) => new Promise((resolve) => {
      child.once('exit', (code, signal) => {
        if (!child.stopping) resolve(new Error(`${path.basename(child.spawnfile)} stopped unexpectedly (${signal ?? code}); logs are in ${dir}`));
      });
    })));

    return {
      dir, migrations, failure, reset, stop,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: publicUrl,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: apiKey('anon'),
        NEXT_PUBLIC_SUPABASE_STORAGE_URL: `${publicUrl}/storage/v1/object/public`,
        SUPABASE_SERVICE_ROLE_KEY: apiKey('service_role'),
        LOCAL_STACK_URL: publicUrl,
        LOCAL_STACK_PG_DIR: db.socketDir,
        LOCAL_STACK_PG_PORT: String(db.port),
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
