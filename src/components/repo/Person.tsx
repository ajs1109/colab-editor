import Link from 'next/link';
import { cn } from '@/lib/utils';

/** Null for deleted accounts and people without a username, whom the server calls "Unknown". */
export const profileHref = (name: string) =>
  name && name !== 'Unknown' ? `/u/${encodeURIComponent(name)}` : null;

export function PersonLink({ name, className }: { name: string; className?: string }) {
  const href = profileHref(name);
  if (!href) return <span className={className}>{name}</span>;
  return (
    <Link href={href} className={cn('hover:underline', className)}>
      {name}
    </Link>
  );
}
