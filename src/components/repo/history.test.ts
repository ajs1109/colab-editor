import { describe, expect, it } from 'vitest';
import { groupByDay, pageNumbers, parsePage, splitMessage } from './history';

it('splits a message into its first line and the rest', () => {
  expect(splitMessage('Fix it\n\nBecause\nof this\n')).toEqual({ title: 'Fix it', body: 'Because\nof this' });
  expect(splitMessage('  \n')).toEqual({ title: 'No message', body: '' });
});

describe('groupByDay', () => {
  const at = (committed_at: string) => ({ committed_at });

  it('groups by the day in the given time zone', () => {
    const commits = [at('2026-12-24T02:00:00Z'), at('2026-12-23T23:00:00Z'), at('2026-12-23T01:00:00Z')];
    const days = (timeZone: string) => groupByDay(commits, timeZone).map((g) => [g.day, g.commits.length]);
    expect(days('UTC')).toEqual([['Dec 24, 2026', 1], ['Dec 23, 2026', 2]]);
    expect(days('America/New_York')).toEqual([['Dec 23, 2026', 2], ['Dec 22, 2026', 1]]);
  });

  it('keeps the order of history even if clocks disagreed', () => {
    const commits = [at('2026-01-02T00:00:00Z'), at('2026-01-01T00:00:00Z'), at('2026-01-02T05:00:00Z')];
    expect(groupByDay(commits, 'UTC').flatMap((g) => g.commits)).toEqual(commits);
  });
});

describe('pageNumbers', () => {
  it('links the first, last and neighbouring pages', () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 3)).toEqual([1, 2, 3]);
    expect(pageNumbers(1, 10)).toEqual([1, 2, null, 10]);
    expect(pageNumbers(6, 11)).toEqual([1, null, 5, 6, 7, null, 11]);
  });

  it('never puts a gap in place of a single page', () => {
    expect(pageNumbers(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

it('reads a page number from the URL', () => {
  expect(['3', ['2', '9'], undefined, '0', '-1', '1.5', 'x', '1e99'].map(parsePage)).toEqual([3, 2, 1, 1, 1, 1, 1, 1]);
});
