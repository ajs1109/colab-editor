// Small pieces shared by the settings and invitation pages.
import { cn } from '@/lib/utils';

export const selectStyles =
  'h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ring-offset-background disabled:cursor-not-allowed disabled:opacity-50';

export function Section({
  id,
  title,
  description,
  danger = false,
  children,
}: {
  id: string;
  title: string;
  description?: React.ReactNode;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-4">
      <div className="space-y-1">
        {/* Focusable, so focus has somewhere to go when the row that had it disappears. */}
        <h2 id={id} tabIndex={-1} className={cn('text-lg font-semibold outline-none', danger && 'text-red-600 dark:text-red-400')}>
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export function focusSection(id: string) {
  document.getElementById(id)?.focus();
}

/** Always rendered, so that screen readers announce a message that appears later. */
export function ErrorMessage({ id, children }: { id?: string; children: React.ReactNode }) {
  return (
    <p id={id} role="alert" className="break-words text-sm text-red-600 empty:hidden dark:text-red-400">
      {children}
    </p>
  );
}

/** A titled row with a button, as used for visibility and in the danger zone. */
export function ActionRow({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
