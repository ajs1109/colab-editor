import type { MetadataRoute } from 'next';
import { siteUrl } from './site';

/** Empty without NEXT_PUBLIC_SITE_URL: a sitemap needs full addresses. */
export default function sitemap(): MetadataRoute.Sitemap {
  const url = siteUrl();
  return url ? ['/', '/create-account', '/login'].map((path) => ({ url: new URL(path, url).href })) : [];
}
