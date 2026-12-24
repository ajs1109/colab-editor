import Link from 'next/link';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';

interface Person {
  name: string;
  avatar: string | null;
}

/** Null for deleted accounts and people without a username, whom the server calls "Unknown". */
export const profileHref = (name: string) =>
  name && name !== 'Unknown' ? `/u/${encodeURIComponent(name)}` : null;

/** Decorative: always shown next to the name, or inside something labelled with it. */
export function PersonAvatar({ person, className }: { person: Person; className?: string }) {
  return (
    <Avatar className={cn('h-6 w-6', className)}>
      {person.avatar && <AvatarImage src={person.avatar} alt="" />}
      <AvatarFallback className="text-[0.65em] font-medium" aria-hidden>
        {person.name.slice(0, 2).toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}

export function PersonLink({ name, className }: { name: string; className?: string }) {
  const href = profileHref(name);
  if (!href) return <span className={className}>{name}</span>;
  return (
    <Link href={href} className={cn('hover:underline', className)}>
      {name}
    </Link>
  );
}
