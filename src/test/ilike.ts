/** Whether `value` matches a pattern the way PostgREST's `ilike` does it: "*" means "%", always. */
export function ilike(value: string, pattern: string): boolean {
  const literal = (char: string) => char.replace(/[.+?^${}()|[\]\\]/, '\\$&');
  const source = pattern
    .replaceAll('*', '%')
    .replace(/\\([^])|([^])/g, (_, escaped?: string, plain?: string) =>
      escaped ? literal(escaped) : plain === '%' ? '[^]*' : plain === '_' ? '[^]' : literal(plain!)
    );
  return new RegExp(`^${source}$`, 'i').test(value);
}
