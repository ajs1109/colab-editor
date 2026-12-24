#!/usr/bin/env node
// Rehearses the upgrade of an old database on this machine: preflight, fixes, migrations
// through the Supabase CLI as the role "postgres" (not a superuser), checks, and the way back.
//
//   node scripts/upgrade-test/run.mjs
//     uses the made-up old database in this directory and checks the outcome
//
//   node scripts/upgrade-test/run.mjs --schema schema.sql [--data data.sql] [--fixes fixes.sql]
//     uses a dump of a real one ("supabase db dump", see docs/LAUNCH.md). Prints the preflight
//     report and, if nothing in it says STOP, applies the migrations.
//
// Needs what scripts/local-stack needs, plus psql and pg_dump. The database is new, only on this
// machine, and removed at the end.
import { execFile } from 'node:child_process';
import { chmod, copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { getBinaries } from '../local-stack/lib/binaries.mjs';
import { PgClient } from '../local-stack/lib/pg.mjs';
import { authEnvironment, bootstrap, freePorts, startPostgres } from '../local-stack/lib/services.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const here = (name) => path.join(HERE, name);
const { values: options } = parseArgs({
  options: { schema: { type: 'string' }, data: { type: 'string' }, fixes: { type: 'string' } },
});
if (!options.schema && (options.data || options.fixes)) throw new Error('--data and --fixes need --schema');

const run = (command, args, env = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { env: { ...process.env, ...env }, maxBuffer: 1 << 28 }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout, output: stdout + stderr + (error && !stderr ? error.message : '') })
    );
  });

const step = (title) => console.log(`\n== ${title}`);
function expect(condition, message, output = '') {
  if (!condition) throw new Error(`${message}\n${output}`.trim());
  console.log(`ok  ${message}`);
}

// In /tmp because unix socket paths must be short.
const dir = await mkdtemp('/tmp/colab-upgrade-');
await chmod(dir, 0o711);
let postgres;
try {
  const { authDir } = await getBinaries();
  postgres = await startPostgres(dir);
  const { db } = postgres;
  const [unusedPort] = await freePorts(1);
  await bootstrap(db, authDir, authEnvironment({
    db, port: unusedPort, publicUrl: 'http://127.0.0.1:1', smtpPort: 1, jwtSecret: 'unused-0123456789-0123456789-0123',
    siteUrl: 'http://127.0.0.1:3000', redirectUrls: '',
  }), dir);
  const admin = await PgClient.connect(db);
  // Supabase lets "postgres" set this parameter; restoring data needs it.
  await admin.query("alter role postgres password 'local'; grant set on parameter session_replication_role to postgres");
  // Two more empty projects
  await admin.query('create database staging template postgres owner postgres');
  await admin.query('create database recovery template postgres owner postgres');
  admin.end();

  const pgEnv = { PGHOST: db.socketDir, PGPORT: String(db.port), PGUSER: 'postgres', PGDATABASE: 'postgres' };
  const psql = (...args) => run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], pgEnv);
  const query = async (sql, database = 'postgres') => {
    const result = await psql('-At', '-c', sql, database);
    if (!result.ok) throw new Error(result.output);
    return result.stdout.trim();
  };
  const mustRun = async (title, ...args) => {
    const result = await psql(...args);
    expect(result.ok, title, result.output);
  };
  const preflight = async () => {
    const result = await run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-P', 'pager=off', '-At', '-F', ' | ', '-f', path.join(REPO, 'scripts/preflight.sql')],
      { ...pgEnv, PGOPTIONS: '-c default_transaction_read_only=on' });
    if (!result.ok) throw new Error(`preflight.sql failed\n${result.output}`);
    return result.stdout.trim().split('\n');
  };
  // --workdir points at links to the migrations, so the CLI writes nothing into the repository.
  const work = path.join(dir, 'cli');
  await run('mkdir', ['-p', path.join(work, 'supabase/migrations')]);
  const migrations = (await readdir(path.join(REPO, 'supabase/migrations'))).filter((f) => f.endsWith('.sql')).sort();
  for (const file of migrations) await copyFile(path.join(REPO, 'supabase/migrations', file), path.join(work, 'supabase/migrations', file));
  const cliOn = (database, ...args) =>
    run(path.join(REPO, 'node_modules/.bin/supabase'), [
      '--agent', 'no', '--workdir', work, ...args,
      '--db-url', `postgresql://postgres:local@127.0.0.1:${db.port}/${database}?sslmode=disable`,
    ], { SUPABASE_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' });
  const cli = (...args) => cliOn('postgres', ...args);

  step('Old database');
  if (options.schema) {
    await mustRun('schema loaded', '-1', '-f', options.schema);
    if (options.data) await mustRun('data loaded', '-1', '-c', 'set session_replication_role = replica', '-f', options.data);
  } else {
    await mustRun('old-schema.sql', '-1', '-f', here('old-schema.sql'));
    await mustRun('old-data.sql', '-1', '-f', here('old-data.sql'));
  }

  step('Preflight');
  let report = await preflight();
  if (options.schema) {
    console.log(report.join('\n'));
    if (options.fixes) {
      await mustRun('fixes applied', '-1', '-f', options.fixes);
      report = await preflight();
      console.log(report.join('\n'));
    }
    if (report[0].startsWith('STOP')) throw new Error('Fix the lines marked STOP (put the statements in a file and pass --fixes) and run this again.');
  } else {
    expect(report[0].startsWith('STOP | Result | 9 to fix, 11 to check'), 'finds everything that is wrong with the made-up data', report.join('\n'));

    const early = await cli('db', 'push', '--yes');
    expect(!early.ok && /file_tree_path_commit_id_key/.test(early.output), 'without fixes, 0001 stops', early.output);
    expect((await query("select count(*) from information_schema.columns where column_name = 'is_deleted'")) === '0', 'and leaves nothing behind');

    await mustRun('fixes.sql', '-1', '-f', here('fixes.sql'));
    report = await preflight();
    expect(report[0].startsWith('OK | Result | 0 to fix'), 'nothing left to fix', report.join('\n'));
  }

  step('Backup');
  // What "supabase db dump" runs, taken from its --dry-run, but with the pg_dump on this machine
  // instead of one in Docker.
  const dump = async (file, ...args) => {
    const script = await cli('db', 'dump', '--dry-run', ...args);
    const body = script.stdout.slice(script.stdout.indexOf('#!'));
    if (!script.ok || !body.includes('pg_dump')) throw new Error(`db dump --dry-run failed\n${script.output}`);
    const result = await run('bash', ['-c', body]);
    if (!result.ok) throw new Error(`dump failed\n${result.output}`);
    await writeFile(path.join(dir, file), result.stdout);
    return path.join(dir, file);
  };
  const schemaDump = await dump('schema.sql');
  const dataDump = await dump('public-data.sql', '--data-only', '--use-copy', '--schema', 'public');
  const allData = await dump('data.sql', '--data-only', '--use-copy', '-x', 'storage.buckets_vectors', '-x', 'storage.vector_indexes');
  const fingerprint = (database) => query(`
    select md5(string_agg(t.x, '' order by t.x)) from (
      select c.relname || (query_to_xml(format('select md5(coalesce(string_agg(r::text, '''' order by r::text), '''')) from public.%I r', c.relname), true, false, ''))::text as x
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r') t`, database);
  const before = await fingerprint();
  expect(before.length === 32, 'schema and data saved');
  const restore = (database, schema, data) =>
    mustRun('restored into an empty project', '-1', '-f', schema, '-c', 'set session_replication_role = replica', '-f', data, database);
  const accounts = 'select count(*) from auth.users';
  await restore('staging', schemaDump, allData);
  expect((await fingerprint('staging')) === before && (await query(accounts, 'staging')) === (await query(accounts)), 'with the same rows and accounts');

  step('Migrations');
  // The way to skip 0003: record it as applied.
  const skipped = await cli('migration', 'repair', '--status', 'applied', '0003');
  expect(skipped.ok, '0003 marked as applied, so that it is skipped', skipped.output);
  const push = await cli('db', 'push', '--yes', '--include-all');
  expect(push.ok, '0000 to 0009 applied', push.output);
  expect((await query('select count(*) from supabase_migrations.schema_migrations')) === String(migrations.length), 'all are recorded');
  report = await preflight();
  if (options.schema) console.log(report.join('\n'));
  expect(!report[0].startsWith('STOP'), 'preflight.sql finds nothing to fix afterwards', report.join('\n'));
  if (!options.schema) {
    expect((await query('select count(*) from public.tasks')) === '1', 'the task board is still there');
    await mustRun('checks.sql', '-c', 'begin', '-f', here('checks.sql'), '-c', 'rollback');
  }

  step('A backup of the new version, restored into an empty project');
  await restore('recovery', await dump('schema-new.sql'), await dump('data-new.sql', '--data-only', '--use-copy'));
  expect((await fingerprint('recovery')) === (await fingerprint()), 'with the same rows');
  // Triggers on auth.users and policies in "storage" and "realtime" are not in the dump.
  await cliOn('recovery', 'migration', 'repair', '--status', 'applied', '0003');
  const repeated = await cliOn('recovery', 'db', 'push', '--yes', '--include-all');
  expect(repeated.ok, 'running all migrations again adds what a dump leaves out', repeated.output);
  expect((await fingerprint('recovery')) === (await fingerprint()), 'and changes no rows');
  const outside = `select count(*) filter (where tgname = 'zz_create_public_user') || ' ' ||
    (select count(*) from pg_policies where schemaname in ('storage', 'realtime') and policyname like 'colab%') from pg_trigger`;
  expect((await query(outside, 'recovery')) === (await query(outside)) && !(await query(outside)).startsWith('0'), 'sign-up trigger and channel policies are back');
  if (!options.schema) await mustRun('checks.sql', '-c', 'begin', '-f', here('checks.sql'), '-c', 'rollback', 'recovery');

  step('The way back');
  await mustRun('schema "public" replaced by the backup', '-1', '-f', path.join(REPO, 'scripts/reset-public.sql'),
    '-f', schemaDump, '-c', 'set session_replication_role = replica', '-f', dataDump);
  expect((await fingerprint()) === before, 'all rows are as before');
  const reverted = await cli('migration', 'repair', '--status', 'reverted', ...migrations.map((f) => f.split('_')[0]));
  expect(reverted.ok, 'migration history cleared', reverted.output);

  step('And forward again');
  await cli('migration', 'repair', '--status', 'applied', '0003');
  const again = await cli('db', 'push', '--yes', '--include-all');
  expect(again.ok, 'migrations applied to the restored database', again.output);
  if (!options.schema) await mustRun('checks.sql', '-c', 'begin', '-f', here('checks.sql'), '-c', 'rollback');

  console.log('\nupgrade-test: all steps passed');
} catch (error) {
  console.error(`\nupgrade-test: FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (postgres) {
    const stopped = new Promise((resolve) => postgres.child.once('exit', resolve));
    postgres.child.kill('SIGQUIT');
    await stopped;
  }
  await rm(dir, { recursive: true, force: true });
}
