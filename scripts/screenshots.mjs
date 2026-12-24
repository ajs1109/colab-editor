#!/usr/bin/env node
// Takes the pictures on the landing page, in the README and in link previews: seeds a small
// demo repository on the local stack and photographs the real app.
//
//   LOCAL_STACK_PORT=23391 node scripts/local-stack/start.mjs -- node scripts/screenshots.mjs
//
// Writes screenshots/{editor,commit,repo}-{light,dark}.webp and src/app/opengraph-image.png.
// The landing page imports the files, so rebuild the app afterwards.
//
//   SCREENSHOTS_PORT=23390         port of the app while this runs
//   SCREENSHOTS_SKIP_BUILD=1       use .next from an earlier run with the same LOCAL_STACK_PORT
//
// When the editor changes, only what is marked EDITOR below may need a change.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp'; // comes with Next.js

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const stackUrl = process.env.LOCAL_STACK_URL;
if (!stackUrl?.startsWith('http://127.0.0.1:') || process.env.NEXT_PUBLIC_SUPABASE_URL !== stackUrl) {
  console.error('Run this with: LOCAL_STACK_PORT=23391 node scripts/local-stack/start.mjs -- node scripts/screenshots.mjs');
  process.exit(1);
}
const port = Number(process.env.SCREENSHOTS_PORT) || 23390;
const appUrl = `http://localhost:${port}`;
const password = 'correct horse';
const log = (text) => console.error(`screenshots: ${text}`);

// The demo repository -------------------------------------------------------------------

const README = `# tidewatch

Prints the next high and low tides for a harbour, from the tables your harbour office publishes.

\`\`\`sh
npx tidewatch cuxhaven --days 2
\`\`\`

| Option | Default | |
|---|---|---|
| \`--days\` | 1 | How far to look ahead |
| \`--unit\` | m | \`m\` or \`ft\` |

Heights are relative to the harbour's own chart datum. **Not for navigation.**
`;

const TIDES = `import { readTable, type TideTable } from './table';

export interface Tide {
  kind: 'high' | 'low';
  at: Date;
  /** In metres above chart datum. */
  height: number;
}

/** The tides of a harbour between two moments, earliest first. */
export async function tidesBetween(harbour: string, from: Date, to: Date): Promise<Tide[]> {
  const table: TideTable = await readTable(harbour);
  return table.entries
    .filter(({ at }) => at >= from && at < to)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

export function nextTide(tides: Tide[], kind: Tide['kind'], now = new Date()) {
  return tides.find((tide) => tide.kind === kind && tide.at > now);
}
`;

const FORMAT = `import type { Tide } from './tides';

const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' });

export function formatTide(tide: Tide): string {
  const arrow = tide.kind === 'high' ? '▲' : '▼';
  return \`\${arrow} \${time.format(tide.at)}  \${tide.height.toFixed(1)} m\`;
}

export function formatDay(day: Date, tides: Tide[]): string {
  const title = day.toDateString();
  return [title, ...tides.map(formatTide)].join('\\n');
}
`;

const FORMAT_WITH_UNITS = `import type { Tide } from './tides';

export type Unit = 'm' | 'ft';

const FEET_PER_METRE = 3.28084;
const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short' });

export function formatHeight(metres: number, unit: Unit): string {
  const height = unit === 'ft' ? metres * FEET_PER_METRE : metres;
  return \`\${height.toFixed(1)} \${unit}\`;
}

export function formatTide(tide: Tide, unit: Unit = 'm'): string {
  const arrow = tide.kind === 'high' ? '▲' : '▼';
  return \`\${arrow} \${time.format(tide.at)}  \${formatHeight(tide.height, unit)}\`;
}

export function formatDay(day: Date, tides: Tide[], unit: Unit = 'm'): string {
  const title = day.toDateString();
  return [title, ...tides.map((tide) => formatTide(tide, unit))].join('\\n');
}
`;

const TABLE = `import { readFile } from 'node:fs/promises';
import type { Tide } from './tides';

export interface TideTable {
  harbour: string;
  entries: Tide[];
}

export async function readTable(harbour: string): Promise<TideTable> {
  const lines = (await readFile(\`tables/\${harbour}.csv\`, 'utf8')).trim().split('\\n');
  const entries = lines.slice(1).map((line) => {
    const [at, kind, height] = line.split(',');
    return { at: new Date(at), kind: kind as Tide['kind'], height: Number(height) };
  });
  return { harbour, entries };
}
`;

const CLI = `import { formatDay } from './format';
import { tidesBetween } from './tides';

const [harbour = 'cuxhaven'] = process.argv.slice(2);
const from = new Date();
const to = new Date(from.getTime() + 86_400_000);
console.log(formatDay(from, await tidesBetween(harbour, from, to)));
`;

const TEST = `import { expect, test } from 'vitest';
import { formatTide } from '../src/format';

test('shows the height in metres', () => {
  const at = new Date(2026, 5, 1, 6, 42);
  expect(formatTide({ kind: 'high', at, height: 3.24 })).toBe('▲ 06:42  3.2 m');
});
`;

const PACKAGE = `${JSON.stringify(
  { name: 'tidewatch', version: '0.3.0', type: 'module', bin: 'src/cli.ts', scripts: { test: 'vitest run' } }, null, 2
)}\n`;

const create = (files) =>
  Object.entries(files).map(([file, content]) => ({ action: 'create', type: 'file', path: file, content }));

// Oldest first. "hours": how long ago.
const COMMITS = [
  { by: 'mira', hours: 220, message: 'Read tide tables', changes: create({ 'package.json': PACKAGE, 'src/table.ts': TABLE, 'src/tides.ts': TIDES }) },
  { by: 'mira', hours: 196, message: 'Print the tides of the next day', changes: create({ 'src/format.ts': FORMAT, 'src/cli.ts': CLI }) },
  { by: 'jonas', hours: 74, message: 'Add the table for Cuxhaven', changes: create({ 'tables/cuxhaven.csv': 'at,kind,height\n2026-06-01T06:42:00,high,3.24\n2026-06-01T13:05:00,low,0.41\n' }) },
  { by: 'jonas', hours: 50, message: 'Test the output format', changes: create({ 'test/format.test.ts': TEST }) },
  { by: 'jonas', hours: 3, message: 'Show heights in feet as well', changes: [{ action: 'update', path: 'src/format.ts', content: FORMAT_WITH_UNITS }], shown: true },
];

// Data ----------------------------------------------------------------------------------

const admin = createClient(stackUrl, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

/** Throws on an error; the clients here only return it. */
async function ok(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

/** An id for which the app picks (nearly) this hue: see colorForUser. */
function idWithHue(hue) {
  for (;;) {
    const id = randomUUID();
    let hash = 0;
    for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    if (Math.abs((Math.abs(hash) % 360) - hue) < 3) return id;
  }
}

async function createPerson(name, hue) {
  const id = idWithHue(hue);
  const email = `${name}@example.test`;
  await ok(admin.auth.admin.createUser({ id, email, password, email_confirm: true }));
  const api = createClient(stackUrl, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  await ok(api.auth.signInWithPassword({ email, password }));
  await ok(api.from('users').update({ name }).eq('id', id).select('id').single());
  return { id, name, email, api };
}

const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();

async function seed(people, pages) {
  const { mira } = people;
  const projectId = await ok(mira.api.rpc('create_project', {
    p_name: 'tidewatch', p_description: 'High and low tides for your harbour, in the terminal', p_is_public: true, p_readme: README,
  }));
  for (const person of [people.jonas, people.noor]) {
    await ok(mira.api.rpc('invite_member', { p_project_id: projectId, p_username: person.name, p_email: null, p_role: 'write' }));
    await ok(person.api.rpc('respond_to_invite', { p_project_id: projectId, p_accept: true }));
  }

  let shownCommit;
  await ok(admin.from('commits').update({ committed_at: hoursAgo(221) }).eq('project_id', projectId).select('id'));
  for (const { by, hours, message, changes, shown } of COMMITS) {
    // Through the app, so that it counts the changed lines.
    const response = await pages[by].request.post(`${appUrl}/api/repo/mira/tidewatch/commits`, { data: { message, changes } });
    if (!response.ok()) throw new Error(`Commit "${message}": ${response.status()} ${await response.text()}`);
    const { commitId } = await response.json();
    await ok(admin.from('commits').update({ committed_at: hoursAgo(hours) }).eq('id', commitId).select('id').single());
    if (shown) shownCommit = commitId;
  }
  await ok(admin.from('projects').update({ created_at: hoursAgo(221) }).eq('id', projectId).select('id').single());
  return `/mira/tidewatch/commit/${shownCommit}`;
}

// Browser -------------------------------------------------------------------------------

const monacoDir = path.dirname(require.resolve('monaco-editor/package.json'));
const MONACO_URL = /^https:\/\/cdn\.jsdelivr\.net\/npm\/monaco-editor@[^/]+\/([^?#]+)/;

async function openAs(browser, person, viewport) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, baseURL: appUrl, reducedMotion: 'reduce' });
  // The editor's files come from node_modules, and nothing else from outside this machine.
  await context.route(
    (url) => /^https?:$/.test(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname),
    (route) => {
      const file = MONACO_URL.exec(route.request().url())?.[1];
      return file
        ? route.fulfill({ path: path.join(monacoDir, path.posix.normalize(`/${file}`)), headers: { 'access-control-allow-origin': '*' } })
        : route.abort();
    }
  );
  const page = await context.newPage();
  await page.goto('/login', { waitUntil: 'networkidle' });
  await page.getByLabel('Email').fill(person.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'));
  return page;
}

/** Photographs what the window shows, in both themes. */
async function shoot(page, name) {
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.waitForFunction((theme) => document.documentElement.classList.contains(theme), colorScheme);
    await page.waitForTimeout(800); // highlighting for the other theme
    const file = `screenshots/${name}-${colorScheme}.webp`;
    const { size, width, height } = await sharp(await page.screenshot({ animations: 'disabled' }))
      .webp({ quality: 82, effort: 6, smartSubsample: true })
      .toFile(path.join(root, file));
    log(`${file} ${width}x${height}, ${Math.round(size / 1024)} KB`);
  }
}

// EDITOR: how to wait for it, put the cursor somewhere and type.
const editor = {
  open: async (page) => {
    await page.goto('/mira/tidewatch/edit/src/tides.ts');
    await page.locator('.monaco-editor .view-lines').waitFor();
    await page.getByText(/in this file$/).waitFor({ timeout: 15_000 }).catch(() => log('no "… in this file"; going on'));
  },
  type: async (page, line, text) => {
    await page.getByRole('textbox', { name: /Editor content/ }).focus();
    await page.keyboard.press('Control+Home');
    for (let i = 1; i < line; i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await page.keyboard.type(text, { delay: 15 });
    await page.keyboard.press('Escape'); // suggestions
  },
  /** Until the page shows this many cursors of other people. */
  cursors: (page, count) =>
    page.waitForFunction((n) => document.querySelectorAll('.monaco-editor [class*="collab-cursor-"]').length >= n, count),
};

async function shootEditor(pages) {
  // Noor only watches, so both others show up with their names.
  for (const page of [pages.mira, pages.jonas, pages.noor]) await editor.open(page);
  // The editor indents a new line like the one before.
  await editor.type(pages.jonas, 14, '\n.filter(({ height }) => !Number.isNaN(height))');
  await editor.type(pages.mira, 7, '\nharbour?: string;');
  await editor.cursors(pages.noor, 2);
  await shoot(pages.noor, 'editor');
}

/** What services show when somebody shares a link. */
async function makeLinkPreview(browser) {
  const image = (file) => `data:image/${path.extname(file).slice(1)}+xml;base64,${readFileSync(path.join(root, file), 'base64')}`.replace('webp+xml', 'webp');
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  const cursor = (name, color) => `<i style="background:${color}"><b style="background:${color}">${name}</b></i>`;
  await page.setContent(`<style>
    * { margin: 0; box-sizing: border-box }
    body { height: 630px; overflow: hidden; background: #09090b; color: #fafafa; font-family: Inter, system-ui, sans-serif; padding: 56px 64px }
    header { display: flex; align-items: center; gap: 16px; font-size: 30px; font-weight: 600 }
    header img { width: 44px; border-radius: 10px; box-shadow: 0 0 0 1px #fff3 }
    h1 { margin-top: 52px; font-size: 68px; line-height: 1.22; font-weight: 600; letter-spacing: -.025em }
    i { position: relative; display: inline-block; width: 4px; height: 1em; margin-left: 22px; transform: translateY(.16em) }
    b { position: absolute; left: 0; bottom: 100%; padding: 4px 9px; border-radius: 6px 6px 6px 0; color: #09090b; font: 600 20px/1.2 Inter, system-ui, sans-serif; letter-spacing: 0 }
    main { margin-top: 44px; border: 1px solid #27272a; border-radius: 12px; overflow: hidden }
    main img { display: block; width: 100%; margin-top: -54px } /* without the app's own header */
  </style>
  <header><img src="${image('src/app/icon.svg')}">Colab Editor</header>
  <h1>Edit the same file,${cursor('mira', '#5c8aff')}<br>at the same time.${cursor('jonas', '#f5b83d')}</h1>
  <main><img src="${image('screenshots/editor-dark.webp')}"></main>`, { waitUntil: 'load' });
  const file = 'src/app/opengraph-image.png';
  const { size } = await sharp(await page.screenshot()).png({ palette: true, colours: 128, effort: 10 }).toFile(path.join(root, file));
  log(`${file} 1200x630, ${Math.round(size / 1024)} KB`);
  await page.close();
}

// Run -----------------------------------------------------------------------------------

const next = path.join(root, 'node_modules/next/dist/bin/next');
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
let server;
let browser;
try {
  if (!process.env.SCREENSHOTS_SKIP_BUILD) {
    log('building the app');
    const build = spawn(process.execPath, [next, 'build'], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });
    const code = await new Promise((resolve) => build.once('exit', resolve));
    if (code !== 0) throw new Error('next build failed');
  }
  server = spawn(process.execPath, [next, 'start', '-H', '127.0.0.1', '-p', String(port)], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] });
  for (let tries = 0; !(await fetch(`${appUrl}/login`).then((response) => response.ok, () => false)); tries++) {
    if (tries > 60 || server.exitCode !== null) throw new Error(`The app did not start on port ${port}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const executablePath = [process.env.E2E_CHROMIUM, '/opt/pw-browsers/chromium'].find((file) => file && existsSync(file));
  browser = await chromium.launch({ executablePath });
  const people = { mira: await createPerson('mira', 222), jonas: await createPerson('jonas', 41), noor: await createPerson('noor', 330) };
  const pages = {};
  for (const [name, person] of Object.entries(people)) pages[name] = await openAs(browser, person, { width: 1100, height: 760 });
  const commitPath = await seed(people, pages);

  const { noor } = pages;
  await noor.goto('/mira/tidewatch', { waitUntil: 'networkidle' });
  await noor.getByRole('heading', { name: 'tidewatch', exact: true }).waitFor();
  await shoot(noor, 'repo');

  await noor.goto(commitPath, { waitUntil: 'networkidle' });
  await noor.getByRole('table', { name: /^Changes to/ }).waitFor();
  await shoot(noor, 'commit');

  await noor.setViewportSize({ width: 1280, height: 800 });
  await shootEditor(pages);
  await makeLinkPreview(browser);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
    await stopped;
    clearTimeout(timer);
  }
}
process.exit(); // supabase-js keeps timers for its sessions
