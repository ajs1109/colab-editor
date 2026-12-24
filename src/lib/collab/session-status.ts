import type { FileSessionView } from './file-session';
import { DamagedDraftError, StoreBusyError } from './store';

export interface StatusText {
  tone: 'ok' | 'busy' | 'warning' | 'error' | 'quiet';
  label: string;
  /** What it means for the user, where that isn't obvious. */
  detail?: string;
  canRetry: boolean;
  /** Only ending the live draft helps, which this user may do. */
  canStartOver?: boolean;
}

/** The one line that says how the file is doing. The most serious thing wins. */
export function describeStatus({ status, lock, changed }: Pick<FileSessionView, 'status' | 'lock' | 'changed'>): StatusText {
  const { state, connected, unsaved, error } = status;
  const lostEdits = unsaved ? 'Your latest edits are only in this tab. Copy them before you leave.' : undefined;

  if (lock === 'closed') {
    return { tone: unsaved ? 'error' : 'quiet', label: 'Repository closed, read-only', detail: lostEdits, canRetry: unsaved };
  }
  if (lock === 'forbidden' || lock === 'missing') {
    const label = lock === 'missing' ? 'Repository not available' : 'You can no longer edit this repository';
    return { tone: 'error', label, detail: lostEdits, canRetry: true };
  }
  if (lock === 'too_large') {
    return { tone: 'warning', label: 'Read-only: larger than 1 MB', canRetry: false };
  }
  if (error instanceof DamagedDraftError) {
    const canStartOver = lock !== 'read';
    const detail = canStartOver ? 'You can go back to the latest commit.' : 'Someone who can edit the file has to repair it.';
    return { tone: 'error', label: 'The live draft is damaged', detail, canRetry: true, canStartOver };
  }
  if (state === 'error') {
    const label = lock === 'read' || lock === 'opening' ? 'Can’t open the live draft' : 'Draft not saved';
    return { tone: 'error', label, detail: error?.message, canRetry: true };
  }
  if (state === 'offline' && error instanceof StoreBusyError) {
    return { tone: 'warning', label: unsaved ? 'Draft not saved yet' : 'Waiting', detail: error.message, canRetry: true };
  }
  if (state === 'offline') {
    const detail = unsaved
      ? 'Your edits are kept in this tab and saved as soon as the connection is back.'
      : 'Trying to reconnect.';
    return { tone: 'warning', label: 'Offline', detail, canRetry: true };
  }
  if (lock === 'opening' || state === 'loading' || state === 'stale') {
    return { tone: 'busy', label: 'Opening…', canRetry: false };
  }
  const waiting = connected ? undefined : 'Live updates are paused. Reconnecting…';
  if (lock === 'read') return { tone: 'quiet', label: 'Read-only', detail: waiting, canRetry: false };
  if (state === 'saving') return { tone: 'busy', label: 'Saving draft…', detail: waiting, canRetry: false };
  return { tone: 'ok', label: changed ? 'Draft saved' : 'Up to date', detail: waiting, canRetry: false };
}
