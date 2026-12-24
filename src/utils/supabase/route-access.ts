// Which requests the middleware lets through, and where it sends the others.
//
// This is only the front door. What a visitor can read is decided by row-level security
// and getRepoAccess; repository pages are open here because public repositories are.
import { authNextPath, withNext } from '@/app/auth/flow';

const SETUP = '/profile/setup';
const SIGN_IN_PAGES = ['/login', '/create-account'];
const PUBLIC_PAGES = ['/', ...SIGN_IN_PAGES, '/forgot-password'];

// First path segments that are pages of the app, so never a username.
const APP_SEGMENTS = [
  'api', 'auth', 'login', 'create-account', 'forgot-password', 'profile', 'projects',
  'new-project', 'invites', 'u', '_next',
];
const REPO_PAGE = /^\/([^/]+)\/[^/]+(\/commits|\/commit\/[^/]+|\/(edit|tree)\/.+)?$/;
const FILES_API = /^\/api\/repo\/[^/]+\/[^/]+\/(files|zip)$/;

export type RouteDecision =
  | { action: 'next' }
  | { action: 'unauthorized' }
  | { action: 'redirect'; to: string };

export interface RouteRequest {
  method: string;
  pathname: string;
  /** Query string with its leading "?", or ''. */
  search: string;
  signedIn: boolean;
  /** Null when it wasn't looked up or the lookup failed; then nobody is sent to setup. */
  hasUsername: boolean | null;
}

const isUnder = (pathname: string, base: string) =>
  pathname === base || pathname.startsWith(`${base}/`);

/** Whether the decision for a signed-in user depends on their having a username. */
export function needsUsernameLookup(pathname: string): boolean {
  return (
    !isUnder(pathname, '/api') && !isUnder(pathname, '/auth') && !SIGN_IN_PAGES.includes(pathname)
  );
}

function isPublicPage(pathname: string): boolean {
  if (PUBLIC_PAGES.includes(pathname) || isUnder(pathname, '/auth') || pathname.startsWith('/u/')) {
    return true;
  }
  if (/^\/profile\/[^/]+$/.test(pathname)) return pathname !== SETUP;
  const owner = REPO_PAGE.exec(pathname)?.[1];
  return !!owner && !APP_SEGMENTS.includes(owner);
}

export function decideRoute(request: RouteRequest): RouteDecision {
  const { method, pathname, search, signedIn, hasUsername } = request;
  const next: RouteDecision = { action: 'next' };
  const redirect = (to: string): RouteDecision => ({ action: 'redirect', to });

  if (isUnder(pathname, '/api')) {
    const isPublic = FILES_API.test(pathname) && (method === 'GET' || method === 'HEAD');
    return signedIn || isPublic ? next : { action: 'unauthorized' };
  }

  const requestedNext = () => authNextPath(new URLSearchParams(search).get('next'));

  if (!signedIn) {
    if (isPublicPage(pathname)) return next;
    // Come back to where setup would have led, not to setup itself.
    return redirect(withNext('/login', pathname === SETUP ? requestedNext() : pathname + search));
  }

  if (SIGN_IN_PAGES.includes(pathname)) return redirect(requestedNext());
  if (isUnder(pathname, '/auth')) return next;
  if (pathname === SETUP) return hasUsername ? redirect(requestedNext()) : next;
  if (hasUsername === false) return redirect(withNext(SETUP, pathname + search));
  return next;
}
