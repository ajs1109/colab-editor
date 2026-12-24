'use client';

import { Header } from '@/components/Header';
import { ThemeProvider } from '@/components/ThemeProvider';
import { Toaster } from '@/components/ui/toaster';
import type { Visitor } from './visitor';

export function AppProvider({ visitor, children }: { visitor: Visitor | null; children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <a
        href="#content"
        className="fixed left-4 top-3 z-[60] -translate-y-20 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus:translate-y-0"
      >
        Skip to content
      </a>
      <Header visitor={visitor} />
      <div id="content" tabIndex={-1} className="scroll-mt-16 outline-none">
        <Page>{children}</Page>
      </div>
      <Toaster />
    </ThemeProvider>
  );
}

/**
 * Keep this between an element and the page. The page can still be arriving when React starts;
 * if it waits for the direct child of an element, it later takes over that element a second
 * time, one level too deep, and gives up on the server's HTML (error 418, about one load in
 * ten on a busy machine, with React 19 canary in Next.js 15.5).
 */
function Page({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
