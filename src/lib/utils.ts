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
  return next;
}
