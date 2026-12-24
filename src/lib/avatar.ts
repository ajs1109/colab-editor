// Rules for profile pictures, shared by the uploader, PATCH /api/profile and the pages.
// The bucket and its policies are in supabase/migrations/0006_storage.sql.

export const AVATAR_BUCKET = 'avatars';
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/** Accepted types and their file extension. No SVG: it can contain scripts. */
export const AVATAR_TYPES: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** Why this file can't be a profile picture, or null. */
export function avatarFileError(file: { type: string; size: number }): string | null {
  if (!Object.hasOwn(AVATAR_TYPES, file.type)) return 'Choose a PNG, JPEG or WebP image.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_AVATAR_BYTES) return 'The image must be 2 MB or smaller.';
  return null;
}

/** A new, random place for a picture in the user's own folder. */
export function newAvatarPath(userId: string, type: string): string {
  return `${userId}/${crypto.randomUUID()}.${AVATAR_TYPES[type]}`;
}

/** The file name if `path` is a picture in this user's folder, else null. */
export function ownAvatarFile(path: string, userId: string): string | null {
  const [folder, file, ...rest] = path.split('/');
  return folder === userId && !rest.length && /^[A-Za-z0-9_-]{8,64}\.(png|jpg|webp)$/.test(file ?? '')
    ? file
    : null;
}

// The hosts in next.config.js. next/image throws while rendering for any other one.
const IMAGE_HOSTS = ['avatars.githubusercontent.com', 'lh3.googleusercontent.com', 'placehold.jp'];

/** `url` if next/image may load it, else null. Older profiles can hold any text. */
export function avatarSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname, origin } = new URL(url);
    const own = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const allowed =
      (protocol === 'https:' && IMAGE_HOSTS.includes(hostname)) || (!!own && origin === new URL(own).origin);
    return allowed ? url : null;
  } catch {
    return null;
  }
}

export function initial(name: string | null | undefined): string {
  return Array.from(name?.trim() ?? '')[0]?.toUpperCase() ?? '?';
}
