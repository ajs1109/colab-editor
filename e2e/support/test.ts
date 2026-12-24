/* eslint-disable react-hooks/rules-of-hooks -- `use` here is Playwright, not React */
// `test` with what every test of this app needs. Import it instead of @playwright/test.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import type { Account } from './stack';
import { signIn } from './pages';

const MONACO_DIR = path.dirname(require.resolve('monaco-editor/package.json'));
const MONACO_VERSION: string = JSON.parse(readFileSync(path.join(MONACO_DIR, 'package.json'), 'utf8')).version;
const MONACO_URL = /^https:\/\/cdn\.jsdelivr\.net\/npm\/monaco-editor@([^/]+)\/([^?#]+)/;

/**
 * Keeps the browser on this machine. The editor's files, which the app loads from a CDN,
 * come from node_modules; anything else is refused and reported.
 */
async function stayLocal(context: BrowserContext, problems: string[]) {
  await context.route(
    (url) => /^https?:$/.test(url.protocol) && !['localhost', '127.0.0.1'].includes(url.hostname),
    async (route) => {
      const url = route.request().url();
      const [, version, file] = MONACO_URL.exec(url) ?? [];
      if (!file) {
        problems.push(`request to another site: ${url}`);
        return route.abort();
      }
      if (version !== MONACO_VERSION) {
        problems.push(`the app loads monaco-editor ${version}, but ${MONACO_VERSION} is installed`);
        return route.abort();
      }
      return route.fulfill({
        path: path.join(MONACO_DIR, path.posix.normalize(`/${file}`)),
        headers: { 'access-control-allow-origin': '*' },
      });
    }
  );
}

/**
 * Runs `action` without intercepting requests. Needed to test what a page sends while it is
 * closing: Playwright drops intercepted requests of a page that is gone, `keepalive` or not.
 */
export async function withoutInterception(page: Page, problems: string[], action: () => Promise<unknown>) {
  await page.context().unrouteAll({ behavior: 'wait' });
  await action();
  await stayLocal(page.context(), problems);
}

interface Fixtures {
  /** What went wrong in the browser; the test fails at the end if there is anything. */
  problems: string[];
  /** Opens a page in a browser of its own, signed in as `account` or as nobody. */
  openAs: (account: Account | null) => Promise<Page>;
}

export const test = base.extend<Fixtures>({
  problems: [
    async ({}, use) => {
      const problems: string[] = [];
      await use(problems);
      expect.soft(problems, 'errors in the browser').toEqual([]);
    },
    { auto: true },
  ],
  context: async ({ context, problems }, use) => {
    await prepare(context, problems);
    await use(context);
  },
  openAs: async ({ browser, problems }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async (account) => {
      const context = await browser.newContext();
      contexts.push(context);
      await prepare(context, problems);
      const page = await context.newPage();
      if (account) await signIn(page, account);
      return page;
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

// Monaco marks the other places of a word 50 ms after the cursor moved. If the file is left before
// that, it leaves a promise rejected with "Canceled", which is harmless but can't be caught from outside.
const LEFT_BY_MONACO = /^.*Canceled: Canceled\n\s+at cancel \(.*\/monaco-editor@.*\n\s+at dispose \(/;

async function prepare(context: BrowserContext, problems: string[]) {
  await stayLocal(context, problems);
  context.on('weberror', (error) => {
    const { stack = '' } = error.error();
    if (!LEFT_BY_MONACO.test(stack)) problems.push(`uncaught on ${error.page()?.url()}: ${stack}`);
  });
  context.on('response', (response) => {
    if (response.status() >= 500) problems.push(`${response.status()} from ${response.url()}`);
  });
}

export { expect };
