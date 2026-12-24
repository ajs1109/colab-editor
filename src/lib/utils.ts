import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Only allow same-origin relative paths as post-login redirect targets.
export function safeRedirectPath(next: string | null | undefined, fallback = '/projects') {
  if (!next || !next.startsWith('/') || next.startsWith('//')) return fallback;
  // Browsers drop tabs and newlines and read "\\" as "/", so "/\t/evil.com" means "//evil.com".
  if (/[\u0000-\u001f\u007f\\]/.test(next)) return fallback;
  // "/.//evil.com" is a path of this site, but routers shorten it to "//evil.com".
  try {
    const url = new URL(next, 'http://here.invalid');
    return url.host === 'here.invalid' && !url.pathname.startsWith('//') ? next : fallback;
  } catch {
    return fallback;
  }
}
