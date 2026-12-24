'use client';

import { useEffect, useState } from 'react';
import { buttonVariants } from '@/components/ui/button';
import './globals.css';

/** Shown when the root layout itself fails, so without the header, the theme and the font. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const [isDark, setIsDark] = useState(false);

  useEffect(() => console.error(error), [error]);
  useEffect(() => {
    let theme: string | null = null;
    try {
      theme = localStorage.getItem('theme'); // where next-themes keeps the choice
    } catch {}
    setIsDark(theme === 'dark' || (theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches));
  }, []);

  return (
    <html lang="en" className={isDark ? 'dark' : undefined}>
      <body className="min-h-screen bg-background antialiased" style={{ fontFamily: 'system-ui, sans-serif' }}>
        <title>Something went wrong · Colab Editor</title>
        <main role="alert" className="mx-auto flex max-w-md flex-col items-center px-6 py-32 text-center">
          <h1 className="text-xl font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Colab Editor could not be loaded. Please try again in a moment.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <button type="button" className={buttonVariants()} onClick={() => window.location.reload()}>
              Try again
            </button>
            {/* A full page load on purpose: the app that is running is broken. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" className={buttonVariants({ variant: 'outline' })}>
              Go to the start page
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
