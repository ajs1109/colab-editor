'use client';
import { useEffect, useState } from 'react';
import {
  CircleUser,
  CreditCard,
  LogOut,
  Mail,
  Plus,
  User as UserIcon,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import Link from 'next/link';
import { Button } from './ui/button';
import Image from 'next/image';
import { auth } from '@/utils/auth';
import { usePathname, useRouter } from 'next/navigation';
import { useToast } from './ui/use-toast';
import { onInvitesChanged } from '@/app/invites/events';
import { supabase } from '@/lib/apiClient';
import type { User } from '@supabase/supabase-js';

interface UserMenuProps {
  user: User;
}

/** How many invitations wait for an answer. Counted again on every navigation. */
function usePendingInvitations(userId: string): number {
  const pathname = usePathname();
  const [count, setCount] = useState(0);

  useEffect(() => {
    let current = true;
    const load = async () => {
      const { data, error } = await supabase.rpc('my_invitations');
      // Not worth an error message; the number just stays as it was.
      if (current && !error) setCount(data?.length ?? 0);
    };
    void load();
    const stop = onInvitesChanged(() => void load());
    return () => {
      current = false;
      stop();
    };
  }, [userId, pathname]);

  return count;
}

export function UserMenu({ user }: UserMenuProps) {
  const router = useRouter();
  const { toast } = useToast();
  const invitations = usePendingInvitations(user.id);

  const handleSignOut = async () => {
    try {
      await auth.signOut();
      router.push('/login');
      router.refresh();
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'Failed to sign out. Please try again.',
      });
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative h-9 w-9 rounded-full border bg-background"
        >
          {user.user_metadata.avatar_url ? (
            <Image
              src={user.user_metadata.avatar_url}
              alt={user.email || ''}
              fill
              className="rounded-full object-cover"
              referrerPolicy="no-referrer"
            />
          ) : (
            <CircleUser className="h-5 w-5" />
          )}
          {invitations > 0 && (
            <span
              aria-hidden
              className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold leading-none text-white"
            >
              {invitations > 9 ? '9+' : invitations}
            </span>
          )}
          <span className="sr-only">
            Open user menu
            {invitations > 0 && `, ${invitations} pending ${invitations === 1 ? 'invitation' : 'invitations'}`}
          </span>
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent className="w-56 !bg-background" align="end">
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-1">
            <p className="text-sm font-medium leading-none">
              {user.user_metadata.full_name || user.email}
            </p>
            <p className="text-xs leading-none text-muted-foreground">
              {user.email}
            </p>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />

        <DropdownMenuGroup>
          <DropdownMenuItem asChild>
            <Link href="/profile" className="w-full cursor-pointer">
              <UserIcon className="mr-2 h-4 w-4" />
              <span>Profile</span>
            </Link>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link href="/projects" className="w-full cursor-pointer">
              <CreditCard className="mr-2 h-4 w-4" />
              <span>Projects</span>
            </Link>
          </DropdownMenuItem>

          <DropdownMenuItem asChild>
            <Link href="/invites" className="w-full cursor-pointer">
              <Mail className="mr-2 h-4 w-4" />
              <span>Invitations</span>
              {invitations > 0 && (
                <span className="ml-auto rounded-full bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white">
                  {invitations}
                </span>
              )}
            </Link>
          </DropdownMenuItem>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />

        <DropdownMenuItem asChild>
          <Link href="/new-project" className="w-full cursor-pointer">
            <Plus className="mr-2 h-4 w-4" />
            <span>New Project</span>
          </Link>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          className="cursor-pointer text-red-600 dark:text-red-400 focus:text-red-600 dark:focus:text-red-400"
          onSelect={handleSignOut}
        >
          <LogOut className="mr-2 h-4 w-4" />
          <span>Sign out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
