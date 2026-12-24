'use client';

import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import type { UsernameCheck } from './useUsernameCheck';
import { USERNAME_RULES, normalizeUsername } from './username';

interface UsernameFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  check: UsernameCheck;
  disabled?: boolean;
  /** The user's present name: typing it is neither an error nor a change. */
  current?: string;
}

export function UsernameField({ id, label, value, onChange, check, disabled, current }: UsernameFieldProps) {
  const failed = check.status === 'error';
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled}
          required
          aria-invalid={failed}
          aria-describedby={`${id}-status ${id}-rules`}
          className={cn(
            'pr-10',
            failed && 'border-red-500 dark:border-red-500',
            check.status === 'available' && 'border-green-600 dark:border-green-500'
          )}
        />
        <div className="absolute inset-y-0 right-0 flex items-center pr-3" aria-hidden>
          {check.status === 'checking' && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          {check.status === 'available' && <CheckCircle2 className="h-4 w-4 text-green-600 dark:text-green-500" />}
          {failed && <XCircle className="h-4 w-4 text-red-600 dark:text-red-400" />}
        </div>
      </div>
      <div id={`${id}-status`} aria-live="polite" className="text-sm empty:hidden">
        {failed && <p className="text-red-600 dark:text-red-400">{check.message}</p>}
        {check.status === 'available' && (
          <p className="text-green-700 dark:text-green-500">
            <strong className="break-all">{normalizeUsername(value)}</strong> is available.
          </p>
        )}
        {!!current && normalizeUsername(value) === current && (
          <p className="text-muted-foreground">This is your current username.</p>
        )}
      </div>
      <p id={`${id}-rules`} className="text-xs text-muted-foreground">
        {USERNAME_RULES}
      </p>
    </div>
  );
}
