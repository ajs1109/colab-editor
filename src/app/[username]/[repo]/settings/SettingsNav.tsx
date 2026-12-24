'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Settings, Users } from 'lucide-react';
import { cn } from '@/lib/utils';

export function SettingsNav({ base }: { base: string }) {
  const onMembers = usePathname()?.endsWith('/settings/members') ?? false;
  const items = [
    { href: base, label: 'General', icon: Settings, current: !onMembers },
    { href: `${base}/members`, label: 'Members', icon: Users, current: onMembers },
  ];

  return (
    <nav aria-label="Settings" className="flex gap-1 md:w-44 md:shrink-0 md:flex-col">
      {items.map(({ href, label, icon: Icon, current }) => (
        <Link
          key={href}
          href={href}
          aria-current={current ? 'page' : undefined}
          className={cn(
            'flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            current ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
          )}
        >
          <Icon className="h-4 w-4" aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  );
}
