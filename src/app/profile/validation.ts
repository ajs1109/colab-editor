// What PATCH /api/profile accepts. The profile form uses the same rules, for answers
// before anything is sent.
import { z } from 'zod';
import type { IUserLink } from '@/types/user';
import { normalizeUsername, usernameFormatError } from './setup/username';

export const MAX_BIO_LENGTH = 160;
export const MAX_LINKS = 10;
export const MAX_LABEL_LENGTH = 50;
const MAX_URL_LENGTH = 2048;

// Postgres can store neither U+0000 nor half of a surrogate pair.
const storable = (text: string) => !/[\0\p{Surrogate}]/u.test(text);
const UNSUPPORTED = 'This contains an unsupported character.';

// "example.com" means https://example.com. A digit after the colon is a port, not a scheme.
const withScheme = (url: string) => (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url) ? url : `https://${url}`);

/** The address in its normal form, or null unless it is a plain web address. */
export function webUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  try {
    const url = new URL(withScheme(input.trim()));
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    // "https://github.com@evil.example" looks like it leads to GitHub.
    if (url.username || url.password) return null;
    return url.href.length <= MAX_URL_LENGTH ? url.href : null;
  } catch {
    return null;
  }
}

const url = z.string({ invalid_type_error: 'Enter a web address.' }).transform((value, context) => {
  if (!value.trim()) {
    context.addIssue({ code: 'custom', message: 'Enter a web address.' });
    return z.NEVER;
  }
  const result = webUrl(value);
  if (result) return result;
  context.addIssue({ code: 'custom', message: 'Enter a valid web address, such as https://example.com.' });
  return z.NEVER;
});

const description = z
  .string()
  .trim()
  .max(MAX_BIO_LENGTH, `Your bio must be at most ${MAX_BIO_LENGTH} characters.`)
  .refine(storable, UNSUPPORTED);

const links = z
  .array(
    z.object({
      label: z
        .string()
        .trim()
        .min(1, 'Enter a label.')
        .max(MAX_LABEL_LENGTH, `Labels must be at most ${MAX_LABEL_LENGTH} characters.`)
        .refine(storable, UNSUPPORTED),
      url,
    })
  )
  .max(MAX_LINKS, `You can add at most ${MAX_LINKS} links.`);

export const profileDetailsSchema = z.object({ description, links });

const name = z
  .string()
  .transform(normalizeUsername)
  .superRefine((value, context) => {
    const message = usernameFormatError(value);
    if (message) context.addIssue({ code: 'custom', message });
  });

export const profilePatchSchema = z
  .object({
    name,
    // Null clears it.
    description: description.nullable(),
    links,
    /** Path of an uploaded file in the avatars bucket, or null for no picture. */
    avatar: z.string().nullable(),
  })
  .partial()
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), 'Nothing to change.');

export type ProfilePatch = z.input<typeof profilePatchSchema>;

/**
 * The links of a profile that are safe to show. Rows can hold anything: older ones were
 * written without checks, and users may write their own row without going through our API.
 */
export function shownLinks(stored: unknown): IUserLink[] {
  if (!Array.isArray(stored)) return [];
  return stored.slice(0, MAX_LINKS).flatMap((link, index) => {
    const url = webUrl(link?.url);
    if (!url) return [];
    const label = typeof link.label === 'string' ? link.label.trim().slice(0, MAX_LABEL_LENGTH) : '';
    return [{ id: String(index), label: label || new URL(url).hostname, url }];
  });
}
