'use client';

import { Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';

export function ThemeToggle() {
  // Also right for people who never chose a theme and have the one of their system.
  const { setTheme, resolvedTheme } = useTheme();

  // The icons follow the class on <html>, which is set before the first paint. The server
  // doesn't know the theme, so nothing here may be rendered from it.
  return (
    <Button
      variant="ghost"
      size="icon"
      title="Toggle theme"
      onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
    >
      <Sun className="h-5 w-5 dark:hidden" aria-hidden />
      <Moon className="hidden h-5 w-5 dark:block" aria-hidden />
      <span className="sr-only">Toggle theme</span>
    </Button>
  );
}
