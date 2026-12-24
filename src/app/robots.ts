import type { MetadataRoute } from 'next';
import { siteUrl } from './site';

export default function robots(): MetadataRoute.Robots {
  const url = siteUrl();
  return {
    rules: {
      userAgent: '*',
      // The other private pages say "noindex" themselves, which a crawler has to be able to read.
      disallow: ['/api/', '/auth/', '/login?', '/create-account?', '/*/*/edit/'],
    },
    ...(url && { sitemap: new URL('/sitemap.xml', url).href }),
  };
}
