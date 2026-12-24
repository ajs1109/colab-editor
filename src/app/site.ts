export const SITE_NAME = 'Colab Editor';

/** The public address of this site, from NEXT_PUBLIC_SITE_URL. Undefined if not set or malformed. */
export function siteUrl(): URL | undefined {
  try {
    return new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '');
  } catch {
    return undefined;
  }
}
