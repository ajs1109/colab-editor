'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icons } from '@/components/ui/icons';
import { Icons as SvgIcons } from '@/components/Icons';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { withNext } from '@/app/auth/flow';
import { supabase } from '@/lib/apiClient';
import { cn } from '@/lib/utils';
import { useUserStore } from '@/stores/userStore';
import {
  USERNAME_RULES,
  normalizeUsername,
  saveUsername,
  usernameAvailabilityError,
  usernameFormatError,
} from './username';

type Check =
  | { status: 'idle' | 'checking' | 'available' | 'unknown' }
  | { status: 'error'; message: string };

export function ProfileSetupForm({ next }: { next: string }) {
  const [isLoading, setIsLoading] = useState(false);
  const [username, setUsername] = useState('');
  const [check, setCheck] = useState<Check>({ status: 'idle' });
  const router = useRouter();
  const { toast } = useToast();
  const name = normalizeUsername(username);

  useEffect(() => {
    if (!name) {
      setCheck({ status: 'idle' });
      return;
    }
    const formatError = usernameFormatError(name);
    if (formatError) {
      setCheck({ status: 'error', message: formatError });
      return;
    }

    setCheck({ status: 'checking' });
    let cancelled = false; // ignore answers for a name that has since changed
    const timeoutId = setTimeout(async () => {
      const error = await usernameAvailabilityError(supabase, name).catch(
        () => undefined
      );
      if (cancelled) return;
      if (error) setCheck({ status: 'error', message: error });
      else setCheck({ status: error === null ? 'available' : 'unknown' });
    }, 500);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
  }, [name]);

  const canSubmit = check.status === 'available' || check.status === 'unknown';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    try {
      setIsLoading(true);
      const result = await saveUsername(supabase, name);

      if (result.status === 'signed-out') {
        router.push(withNext('/login', next));
        return;
      }
      if (result.status === 'error') {
        setCheck(result);
        return;
      }

      useUserStore.getState().updateUser({ name });
      toast({
        title: 'Success!',
        description: 'Your username has been set successfully.',
        duration: 3000,
      });
      router.push(next);
      router.refresh();
    } catch (error) {
      console.error('Profile setup error:', error);
      toast({
        variant: 'destructive',
        title: 'Error',
        description: 'Could not save your username. Please try again.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex h-minus-135 items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
      <Card className="w-96">
        <form onSubmit={handleSubmit}>
          <CardHeader className="space-y-1">
            <CardTitle className="text-2xl">Complete Your Profile</CardTitle>
            <CardDescription className="text-sm">
              Choose a unique username to get started
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="username">Username</Label>
              <div className="relative">
                <Input
                  id="username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="Enter your username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={isLoading}
                  required
                  aria-invalid={check.status === 'error'}
                  aria-describedby="username-status username-rules"
                  className={cn(
                    'pr-10',
                    check.status === 'error' &&
                      'border-red-500 focus:border-red-500 focus:ring-red-500',
                    check.status === 'available' &&
                      'border-green-500 focus:border-green-500 focus:ring-green-500'
                  )}
                />
                <div className="absolute inset-y-0 right-0 flex items-center pr-3">
                  {check.status === 'checking' && (
                    <SvgIcons.spinner className="h-4 w-4 animate-spin text-gray-400" />
                  )}
                  {check.status === 'available' && (
                    <Icons.checkCircle className="h-4 w-4 text-green-500" />
                  )}
                  {check.status === 'error' && (
                    <Icons.x className="h-4 w-4 text-red-500" />
                  )}
                </div>
              </div>
              <div id="username-status" aria-live="polite" className="text-sm">
                {check.status === 'error' && (
                  <p className="text-red-600">{check.message}</p>
                )}
                {check.status === 'available' && (
                  <p className="text-green-600">
                    <strong>{name}</strong> is available!
                  </p>
                )}
              </div>
              <p id="username-rules" className="text-xs text-gray-500">
                {USERNAME_RULES}
              </p>
            </div>

            <Button
              className="w-full"
              type="submit"
              disabled={isLoading || !canSubmit}
            >
              {isLoading && (
                <Icons.spinner className="mr-2 h-4 w-4 animate-spin" />
              )}
              Complete Setup
            </Button>
          </CardContent>
        </form>
      </Card>
    </div>
  );
}
