'use client';

import { Download, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/lib/utils';
import { followInPage } from './FileExplorer';
import { type RepoRef, zipHref } from './paths';

interface DownloadZipProps extends Pick<ButtonProps, 'variant' | 'size' | 'className'> {
  repo: RepoRef;
  commitId: string;
  /** Hides the text on small screens, or everywhere. */
  label?: 'responsive' | 'hidden' | 'shown';
}

/** Downloads the files of a commit. Asks first whether that works, to show the reason if not. */
export function DownloadZip({ repo, commitId, label = 'shown', className, ...props }: DownloadZipProps) {
  const { toast } = useToast();
  const [isChecking, setIsChecking] = useState(false);
  const href = zipHref(repo, commitId);

  const download = async () => {
    if (isChecking) return;
    setIsChecking(true);
    let problem = 'Something went wrong. Check your connection and try again.';
    try {
      const response = await fetch(`${href}&check=1`, { cache: 'no-store' });
      if (response.ok) {
        // The answer is an attachment, so the page stays.
        window.location.assign(href);
        return;
      }
      const answer = await response.json();
      if (response.status < 500 && typeof answer.error === 'string') problem = answer.error;
    } catch {
      // Offline, or the answer wasn't ours
    } finally {
      setIsChecking(false);
    }
    toast({ variant: 'destructive', title: 'Could not download the files', description: problem });
  };

  const Icon = isChecking ? Loader2 : Download;
  return (
    <Button {...props} className={cn('shrink-0', className)} asChild>
      <a
        href={href}
        title="Download as zip"
        aria-busy={isChecking}
        onClick={(event) => followInPage(event, () => void download())}
      >
        <Icon
          className={cn('h-4 w-4', isChecking && 'animate-spin', label === 'shown' && 'mr-2', label === 'responsive' && 'sm:mr-1.5')}
          aria-hidden
        />
        {label === 'shown' ? (
          'Download zip'
        ) : (
          <>
            <span className="sr-only">Download zip</span>
            {label === 'responsive' && <span className="hidden sm:inline" aria-hidden>Zip</span>}
          </>
        )}
      </a>
    </Button>
  );
}
