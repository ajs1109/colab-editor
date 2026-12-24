// Starts PostgreSQL, GoTrue and PostgREST as child processes and applies the migrations.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chown, mkdir, readFile, readdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PgClient } from './pg.mjs';

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');

/** Ports the system says are free. All stay reserved until every one is known. */
export async function freePorts(count) {
  const servers = await Promise.all(
    Array.from({ length: count }, () => new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', reject).listen(0, '127.0.0.1', () => resolve(server));
    }))
  );
  const ports = servers.map((server) => server.address().port);
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  return ports;
}

export async function waitFor(what, check, child, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (child && child.exitCode !== null) throw new Error(`${what} exited with code ${child.exitCode}`);
    const ok = await check().catch(() => false);
    if (ok) return;
    if (Date.now() > deadline) throw new Error(`${what} did not start within ${timeoutMs / 1000} s`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Runs a long-lived process with its output in `<name>.log`. */
function start(name, command, args, { dir, ...options }) {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const log = createWriteStream(path.join(dir, `${name}.log`), { flags: 'a' });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.on('error', (error) => log.write(`${error.message}\n`));
  return child;
}

async function findPostgres() {
  const candidates = [process.env.PG_BIN];
  candidates.push(await run('pg_config', ['--bindir']).then((r) => r.stdout.trim(), () => null));
  const versions = await readdir('/usr/lib/postgresql').catch(() => []);
  candidates.push(...versions.sort((a, b) => b - a).map((v) => `/usr/lib/postgresql/${v}/bin`));
  for (const dir of candidates) {
    if (dir && (await access(path.join(dir, 'initdb')).then(() => true, () => false))) return dir;
  }
  throw new Error('local-stack: could not find the PostgreSQL programs (initdb). Set PG_BIN.');
}

/** PostgreSQL refuses to run as root, so as root it runs as the user `postgres`. */
async function unprivilegedUser() {
  if (process.getuid() !== 0) return {};
  const id = async (flag) => Number((await run('id', [flag, 'postgres'])).stdout);
  return { uid: await id('-u'), gid: await id('-g') };
}

export async function startPostgres(dir) {
  const bin = await findPostgres();
  const user = await unprivilegedUser();
  const [tcpPort] = await freePorts(1);
  const home = path.join(dir, 'pg');
  const data = path.join(home, 'data');
  await mkdir(home, { mode: 0o700 });
  if (user.uid !== undefined) await chown(home, user.uid, user.gid);

  const options = { ...user, cwd: home };
  await run(path.join(bin, 'initdb'), [
    '-D', data, '-U', 'supabase_admin', '--encoding=UTF8', '--locale=C.UTF-8', '--no-sync',
    // The socket is in a directory only we can open. GoTrue and PostgREST use TCP and a password.
    '--auth-local=trust', '--auth-host=scram-sha-256',
  ], options);
  const child = start('postgres', path.join(bin, 'postgres'), [
    '-D', data, '-k', home, '-p', String(tcpPort),
    '-c', 'listen_addresses=127.0.0.1', '-c', 'max_connections=60',
    '-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off',
  ], { dir, ...options });
  const db = { socketDir: home, port: tcpPort, user: 'supabase_admin' };
  await waitFor('PostgreSQL', async () => {
    (await PgClient.connect(db)).end();
    return true;
  }, child);
  return { child, db };
}

const password = randomBytes(24).toString('hex');
const databaseUrl = (db, user) => `postgres://${user}:${password}@127.0.0.1:${db.port}/postgres`;

/** Everything that exists in a Supabase project before our migrations. */
export async function bootstrap(db, authDir, authEnv, dir) {
  const admin = await PgClient.connect(db);
  try {
    await admin.query(await readFile(path.join(HERE, '../bootstrap.sql'), 'utf8'));
    for (const role of ['authenticator', 'supabase_auth_admin']) {
      await admin.query(`alter role ${role} password '${password}'`);
    }
    await run(path.join(authDir, 'auth'), ['migrate'], { cwd: authDir, env: authEnv, maxBuffer: 1 << 26 })
      .catch((error) => { throw new Error(`GoTrue migrations failed (see ${dir}): ${error.stderr || error.message}`); });
  } finally {
    admin.end();
  }
}

/** Applies supabase/migrations as the role `postgres`, each file in one transaction. */
export async function applyMigrations(db, dir = path.join(REPO, 'supabase/migrations')) {
  const files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort();
  const warnings = [];
  const client = await PgClient.connect({
    ...db,
    user: 'postgres',
    onNotice: (n) => { if (n.S === 'WARNING') warnings.push(n.M); },
  });
  try {
    for (const name of files) {
      const sql = await readFile(path.join(dir, name), 'utf8');
      try {
        await client.transaction(() => client.query(sql));
      } catch (error) {
        const line = error.position ? `, line ${sql.slice(0, Number(error.position)).split('\n').length}` : '';
        const extra = [error.detail, error.hint, error.where].filter(Boolean).join('\n');
        throw new Error(`migration ${name}${line}: ${error.message} (${error.code})\n${extra}`);
      }
      for (const warning of warnings.splice(0)) console.error(`local-stack: ${name}: ${warning}`);
    }
  } finally {
    client.end();
  }
  return files;
}

export function authEnvironment({ db, port, publicUrl, smtpPort, jwtSecret, siteUrl, redirectUrls }) {
  const verify = `${publicUrl}/auth/v1/verify`;
  return {
    PATH: process.env.PATH,
    GOTRUE_API_HOST: '127.0.0.1',
    PORT: String(port),
    API_EXTERNAL_URL: `${publicUrl}/auth/v1`,
    GOTRUE_DB_DRIVER: 'postgres',
    GOTRUE_DB_NAMESPACE: 'auth',
    GOTRUE_DB_DATABASE_URL: databaseUrl(db, 'supabase_auth_admin'),
    GOTRUE_DB_MAX_POOL_SIZE: '10',
    GOTRUE_SITE_URL: siteUrl,
    GOTRUE_URI_ALLOW_LIST: redirectUrls,
    GOTRUE_DISABLE_SIGNUP: 'false',
    GOTRUE_JWT_SECRET: jwtSecret,
    GOTRUE_JWT_AUD: 'authenticated',
    GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
    GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_JWT_EXP: '3600',
    GOTRUE_JWT_ISSUER: `${publicUrl}/auth/v1`,
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
    GOTRUE_EXTERNAL_PHONE_ENABLED: 'false',
    GOTRUE_MAILER_AUTOCONFIRM: 'false',
    GOTRUE_MAILER_OTP_EXP: '3600',
    GOTRUE_MAILER_URLPATHS_CONFIRMATION: verify,
    GOTRUE_MAILER_URLPATHS_RECOVERY: verify,
    GOTRUE_MAILER_URLPATHS_INVITE: verify,
    GOTRUE_MAILER_URLPATHS_EMAIL_CHANGE: verify,
    GOTRUE_PASSWORD_MIN_LENGTH: '6',
    GOTRUE_SMTP_HOST: '127.0.0.1',
    GOTRUE_SMTP_PORT: String(smtpPort),
    GOTRUE_SMTP_ADMIN_EMAIL: 'noreply@local-stack.test',
    GOTRUE_SMTP_SENDER_NAME: 'Local stack',
    GOTRUE_SMTP_MAX_FREQUENCY: '1ms', // 60 s on Supabase
    GOTRUE_RATE_LIMIT_EMAIL_SENT: '100000',
    GOTRUE_LOG_LEVEL: 'info',
  };
}

const answers = (url) => async () => (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;

export async function startAuth(authDir, env, dir) {
  const child = start('auth', path.join(authDir, 'auth'), ['serve'], { dir, cwd: authDir, env });
  await waitFor('GoTrue', answers(`http://127.0.0.1:${env.PORT}/health`), child);
  return child;
}

export async function startPostgrest(binary, { db, port, adminPort, jwtSecret, dir }) {
  const child = start('postgrest', binary, [], {
    dir,
    env: {
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
      PGRST_DB_URI: databaseUrl(db, 'authenticator'),
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_EXTRA_SEARCH_PATH: 'public, extensions',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_DB_MAX_ROWS: '1000', // as on Supabase
      PGRST_DB_POOL: '10',
      PGRST_JWT_SECRET: jwtSecret,
      PGRST_SERVER_HOST: '127.0.0.1',
      PGRST_SERVER_PORT: String(port),
      PGRST_ADMIN_SERVER_HOST: '127.0.0.1',
      PGRST_ADMIN_SERVER_PORT: String(adminPort),
    },
  });
  await waitFor('PostgREST', answers(`http://127.0.0.1:${adminPort}/ready`), child);
  return child;
}
