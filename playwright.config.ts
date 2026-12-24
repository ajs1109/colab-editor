import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// The tests need the local stand-in for Supabase (scripts/local-stack), which sets these
// variables. Its address is compiled into the app, so its port has to stay the same between
// building and running.
const stackUrl = process.env.LOCAL_STACK_URL;
if (!stackUrl) {
  throw new Error(
    'Start the tests with: LOCAL_STACK_PORT=27311 node scripts/local-stack/start.mjs -- npx playwright test'
  );
}
for (const url of [stackUrl, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '']) {
  if (!url.startsWith('http://127.0.0.1:')) throw new Error(`Refusing to run tests against ${url || 'an unknown database'}`);
}

const appPort = Number(process.env.E2E_PORT) || 27310;
// "localhost", because Next.js turns 127.0.0.1 into that in every redirect.
const appUrl = `http://localhost:${appPort}`;
const start = `npx next start -H 127.0.0.1 -p ${appPort}`;

// A Chromium that is already on the machine, if there is one; otherwise Playwright's own.
const chromium = [process.env.E2E_CHROMIUM, '/opt/pw-browsers/chromium'].find((path) => path && existsSync(path));

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  // Every test makes its own accounts and repositories, so all of them can run side by side.
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS) || 2,
  forbidOnly: !!process.env.CI,
  retries: 0, // a test that only sometimes passes has to be looked at
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: appUrl,
    trace: 'off',
    screenshot: 'only-on-failure',
    // Not devices['Desktop Chrome']: that one claims to be Windows, where Monaco uses CRLF.
    browserName: 'chromium',
    launchOptions: chromium ? { executablePath: chromium } : {},
  },
  webServer: {
    // E2E_SKIP_BUILD=1 reuses .next from an earlier run with the same LOCAL_STACK_PORT.
    command: process.env.E2E_SKIP_BUILD ? start : `npx next build && ${start}`,
    url: `${appUrl}/login`,
    timeout: 300_000,
    reuseExistingServer: false,
    stdout: process.env.E2E_SERVER_LOG ? 'pipe' : 'ignore',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    env: { NEXT_TELEMETRY_DISABLED: '1' },
  },
});
