// Pure helpers for showing commit history.

/** The first line of a commit message, and the rest. */
export function splitMessage(message: string): { title: string; body: string } {
  const [title, ...rest] = message.trim().split('\n');
  return { title: title.trim() || 'No message', body: rest.join('\n').trim() };
}

/** Splits commits into runs made on the same day in `timeZone`. Their order is kept. */
export function groupByDay<T extends { committed_at: string }>(
  commits: T[],
  timeZone: string
): { day: string; commits: T[] }[] {
  const format = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone });
  const groups: { day: string; commits: T[] }[] = [];
  for (const commit of commits) {
    const day = format.format(new Date(commit.committed_at));
    const last = groups[groups.length - 1];
    if (last?.day === day) last.commits.push(commit);
    else groups.push({ day, commits: [commit] });
  }
  return groups;
}

/** Page numbers to link to: the first, the last and those around `page`; null is a gap. */
export function pageNumbers(page: number, pageCount: number): (number | null)[] {
  const wanted = [1, page - 1, page, page + 1, pageCount].filter((n) => n >= 1 && n <= pageCount);
  const pages = Array.from(new Set(wanted)).sort((a, b) => a - b);
  return pages.flatMap((n, i) => {
    const skipped = n - (pages[i - 1] ?? n - 1) - 1;
    // A gap of one page is that page.
    return skipped === 0 ? [n] : skipped === 1 ? [n - 1, n] : [null, n];
  });
}

/** Page number from a URL parameter; 1 if it isn't a sensible one. */
export function parsePage(value: string | string[] | undefined): number {
  const page = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(page) && page >= 1 && page <= 1_000_000 ? page : 1;
}
