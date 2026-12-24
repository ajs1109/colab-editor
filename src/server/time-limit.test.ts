import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { MarkdownView } from '@/components/repo/MarkdownView';
import { withTimeLimit } from './time-limit';

vi.stubGlobal('React', React);

it('returns what the work returns and passes on its errors', () => {
  expect(withTimeLimit(1000, () => [1, 2])).toEqual([1, 2]);
  expect(() => withTimeLimit(1000, () => { throw new RangeError('no'); })).toThrow('no');
});

it('stops work that takes too long', () => {
  expect(() => withTimeLimit(50, () => { for (;;); })).toThrow(/timed out/);
  expect(withTimeLimit(1000, () => 'still works')).toBe('still works');
});

it('shows Markdown as plain text if it would take too long', () => {
  // Half a minute without a limit
  const source = '*a _b '.repeat(3000) + 'b_ a*'.repeat(3000);
  const start = performance.now();
  const html = renderToStaticMarkup(React.createElement(MarkdownView, { source, run: (work) => withTimeLimit(200, work) }));
  expect(html).toContain('<pre');
  expect(html).toContain('*a _b *a _b');
  expect(performance.now() - start).toBeLessThan(20_000);
});
