import { type NextRequest } from 'next/server';
import { updateSession } from '@/utils/supabase/middleware';

export async function middleware(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - robots.txt and sitemap.xml
     * - images in /public, which are all at the top level. Deeper paths can be pages,
     *   such as /ada/site/edit/logo.svg.
     */
    '/((?!_next/static|_next/image|favicon.ico|robots.txt$|sitemap.xml$|[^/]+\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
