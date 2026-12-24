'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { useToast } from '@/components/ui/use-toast';
import { withNext } from '@/app/auth/flow';
import { useUserStore } from '@/stores/userStore';
import { ApiError, errorMessage } from '@/utils/api';
import { saveProfile } from '@/utils/users';
import { UsernameField } from './UsernameField';
import { useUsernameCheck } from './useUsernameCheck';
import { normalizeUsername } from './username';

export function ProfileSetupForm({ next }: { next: string }) {
  const [isLoading, setIsLoading] = useState(false);
  const [username, setUsername] = useState('');
  const router = useRouter();
  const { toast } = useToast();
  const name = normalizeUsername(username);
  const { check, reject, canSubmit } = useUsernameCheck(name);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || isLoading) return;

    setIsLoading(true);
    try {
      await saveProfile({ name });
      useUserStore.getState().updateUser({ name });
      toast({
        title: 'Success!',
        description: 'Your username has been set successfully.',
        duration: 3000,
      });
      router.push(next);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        router.push(withNext('/login', next));
      } else {
        reject(errorMessage(error));
      }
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
            <UsernameField
              id="username"
              label="Username"
              value={username}
              onChange={setUsername}
              check={check}
              disabled={isLoading}
            />
            <Button className="w-full" type="submit" disabled={isLoading || !canSubmit}>
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
              Complete Setup
            </Button>
          </CardContent>
        </form>
      </Card>
    </div>
  );
}
