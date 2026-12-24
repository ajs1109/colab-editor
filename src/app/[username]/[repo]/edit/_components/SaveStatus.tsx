import { Button } from '@/components/ui/button';
import type { StatusText } from '@/lib/collab';
import { cn } from '@/lib/utils';

const DOT: Record<StatusText['tone'], string> = {
  ok: 'bg-green-500',
  busy: 'bg-blue-500 animate-pulse',
  warning: 'bg-amber-500',
  error: 'bg-red-500',
  quiet: 'bg-muted-foreground',
};

export function SaveStatus({ status, onRetry, onStartOver }: { status: StatusText; onRetry: () => void; onStartOver?: () => void }) {
  const { tone, label, detail, canRetry, canStartOver } = status;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className={cn('size-2 shrink-0 rounded-full', DOT[tone])} aria-hidden />
      <p role="status" className={cn(tone === 'error' && 'text-red-700 dark:text-red-300')}>
        <span className="font-medium">{label}</span>
        {detail && <span className="text-muted-foreground"> · {detail}</span>}
      </p>
      {canRetry && (
        <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={onRetry}>
          Retry
        </Button>
      )}
      {canStartOver && (
        <Button variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={onStartOver}>
          Start over
        </Button>
      )}
    </div>
  );
}
