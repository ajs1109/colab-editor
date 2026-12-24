import { CalendarDays, Link as LinkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { UserAvatar } from '@/components/Avatar';
import type { PublicUser } from '@/types/user';
import { formatDate } from '../projects/list';
import { shownLinks } from './validation';

interface ProfileCardProps {
  user: PublicUser;
  /** The name as the title of the page. */
  isPageTitle?: boolean;
  children?: ReactNode;
}

/** Someone's picture, name, bio and links. A row on small screens, a column beside the content. */
export function ProfileCard({ user, isPageTitle, children }: ProfileCardProps) {
  const links = shownLinks(user.links);
  const Name = isPageTitle ? 'h1' : 'h2';
  const joined = formatDate(user.created_at);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-4 md:flex-col md:items-start">
        <UserAvatar src={user.avatar} name={user.name} size={72} className="md:hidden" />
        <UserAvatar src={user.avatar} name={user.name} size={176} className="hidden md:flex" />
        <Name className="min-w-0 break-words text-2xl font-semibold">{user.name}</Name>
      </div>
      {user.description && (
        <p className="whitespace-pre-line break-words text-sm">{user.description}</p>
      )}
      {(links.length > 0 || isPageTitle) && (
        <ul className="list-none space-y-2 text-sm">
          {links.map((link) => (
            <li key={link.id} className="flex items-center gap-2">
              <LinkIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <a
                href={link.url}
                title={link.url}
                target="_blank"
                rel="nofollow noopener"
                className="min-w-0 truncate text-blue-700 hover:underline dark:text-blue-400"
              >
                {link.label}
              </a>
            </li>
          ))}
          {isPageTitle && joined && (
            <li className="flex items-center gap-2 text-muted-foreground">
              <CalendarDays className="h-4 w-4 shrink-0" aria-hidden />
              Joined {joined}
            </li>
          )}
        </ul>
      )}
      {children && <div className="max-w-xs md:max-w-none">{children}</div>}
    </div>
  );
}
