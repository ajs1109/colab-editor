/** Two people's cursors in one file. Same drawing as src/app/icon.svg. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="7" fill="#18181b" />
      <path d="M8 6h7v5h-4v11H8z" fill="#5c8aff" />
      <path d="M18 11h7v5h-4v10h-3z" fill="#f5b83d" />
    </svg>
  );
}
