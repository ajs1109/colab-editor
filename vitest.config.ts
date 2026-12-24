import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Mirrors the "@/*" path in tsconfig.json.
      '@': path('./src'),
      // Next resolves this import itself; outside Next it isn't an installed package.
      'server-only': path('./node_modules/next/dist/compiled/server-only/empty.js'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Some try thousands of random cases or very large files, and CI machines are slow.
    testTimeout: 60_000,
  },
});
