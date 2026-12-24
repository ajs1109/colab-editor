'use client';

import type { User } from '@supabase/supabase-js';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { authNextPath, DEFAULT_NEXT, withNext } from '@/app/auth/flow';
import { supabase } from '@/lib/apiClient';
import { useUserStore } from '@/stores/userStore';
import { users } from '@/utils/users';
import { Logo } from './Logo';
import type { Visitor } from './providers/visitor';
import { ThemeToggle } from './ThemeToggle';
import { Button } from './ui/button';
import { UserMenu } from './UserMenu';

/** Pages that are part of signing in: going back to them afterwards makes no sense. */
const SIGN_IN_FLOW = /^\/(login|create-account|forgot-password|auth|profile\/setup)(\/|$)/;

/** Where to go after signing in from the current page: back to it, usually. */
function useNextPath(): string {
  const pathname = usePathname() ?? '/';
  const search = useSearchParams()?.toString();
  if (pathname === '/') return DEFAULT_NEXT;
  if (SIGN_IN_FLOW.test(pathname)) return authNextPath(new URLSearchParams(search).get('next'));
  return authNextPath(search ? `${pathname}?${search}` : pathname);
}

/**
 * Who is signed in: first what the server saw, so that the first paint is right, then
 * whatever happens in this browser, in this tab or another one.
 */
function useVisitor(initial: Visitor | null): Visitor | null {
  const [visitor, setVisitor] = useState(initial);
  // The store has what was changed on the profile page. It also remembers earlier visits,
  // so it only counts once it has been brought up to date.
  const [isStoreFresh, setIsStoreFresh] = useState(false);
  const stored = useUserStore((state) => state.user);
  const setStored = useUserStore((state) => state.setUser);
  const initialRef = useRef(initial);

  useEffect(() => {
    const first = initialRef.current;
    let currentId = first?.id ?? null;
    let loadedId = first?.profile ? first.id : null;
    setStored(first?.profile ?? null);
    setIsStoreFresh(true);

    const show = async (user: User | null) => {
      if (!user) {
        currentId = loadedId = null;
        setVisitor(null);
        setStored(null);
        return;
      }
      const { id, email = '' } = user;
      currentId = id;
      setVisitor((previous) =>
        previous?.id === id && previous.email === email
          ? previous
          : { id, email, profile: previous?.id === id ? previous.profile : null }
      );
      if (loadedId === id) return;
      loadedId = id;
      try {
        const profile = await users.getUser(id);
        if (currentId !== id) return; // signed out or switched meanwhile
        // Email comes from the session; the users table doesn't give it out.
        setStored(profile && { ...profile, email });
      } catch (error) {
        if (loadedId === id) loadedId = null;
        console.error('Error fetching user data:', error);
      }
    };

    // Also called at once, with the present session. Not an async callback: supabase-js waits
    // for the result while holding its session lock, which the profile query needs as well.
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => void show(session?.user ?? null));
    return () => subscription.unsubscribe();
  }, [setStored]);

  return visitor && isStoreFresh && stored?.id === visitor.id ? { ...visitor, profile: stored } : visitor;
}

export function Header({ visitor: initial }: { visitor: Visitor | null }) {
  const visitor = useVisitor(initial);
  const pathname = usePathname();
  const next = useNextPath();

  return (
    <header className="sticky top-0 z-50 h-16 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
      <div className="container flex h-full items-center justify-between gap-2 px-4 sm:px-8">
        <Link
          href={visitor ? '/projects' : '/'}
          className="flex items-center gap-2.5 whitespace-nowrap rounded-sm text-lg font-semibold tracking-tight"
        >
          <Logo className="h-7 w-7 rounded-[7px] dark:ring-1 dark:ring-white/15" />
          Colab Editor
        </Link>

        <div className="flex items-center gap-1 sm:gap-2">
          {visitor ? (
            <UserMenu user={visitor} />
          ) : (
            <>
              {pathname !== '/login' && (
                <Button variant="ghost" className="px-3 sm:px-4" asChild>
                  <Link href={withNext('/login', next)}>Sign in</Link>
                </Button>
              )}
              {pathname !== '/create-account' && (
                <Button className={pathname === '/login' ? undefined : 'hidden sm:inline-flex'} asChild>
                  <Link href={withNext('/create-account', next)}>Create account</Link>
                </Button>
              )}
            </>
          )}
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
