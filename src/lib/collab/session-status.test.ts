import { expect, it } from 'vitest';
import type { CollabStatus } from './provider';
import { describeStatus } from './session-status';
import { DamagedDraftError, StoreBusyError } from './store';

const describe = (status: Partial<CollabStatus>, rest: { lock?: any; changed?: boolean } = {}) =>
  describeStatus({
    status: { state: 'saved', connected: true, unsaved: false, error: null, ...status },
    lock: null, changed: false, ...rest,
  });

it('has a line of its own for each state', () => {
  const labels = [
    describe({}),
    describe({}, { changed: true }),
    describe({ state: 'saving', unsaved: true }),
    describe({ state: 'offline', unsaved: true, error: new TypeError('Failed to fetch') }),
    describe({ state: 'offline', unsaved: true, error: new StoreBusyError('Too fast.') }),
    describe({ state: 'error', unsaved: true, error: new Error('No') }),
    describe({}, { lock: 'read' }),
    describe({}, { lock: 'closed' }),
    describe({}, { lock: 'forbidden' }),
    describe({}, { lock: 'missing' }),
    describe({}, { lock: 'too_large' }),
    describe({ state: 'loading' }, { lock: 'opening' }),
  ].map(({ label }) => label);
  expect(new Set(labels).size).toBe(labels.length);
});

it('says why saving waits or failed, but not in the words of the browser', () => {
  expect(describe({ state: 'offline', unsaved: true, error: new StoreBusyError('Too fast.') }).detail).toBe('Too fast.');
  expect(describe({ state: 'error', error: new Error('No') }).detail).toBe('No');
  expect(describe({ state: 'offline', error: new TypeError('Failed to fetch') }).detail).not.toContain('fetch');
  expect(describe({ state: 'error', error: new DamagedDraftError(1) }, { lock: 'opening' }).canStartOver).toBe(true);
  expect(describe({ connected: false }).detail).toContain('paused');
});
