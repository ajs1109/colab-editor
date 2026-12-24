import { describe, expect, it, vi } from 'vitest';
import { SeedOutdatedError, StaleGenerationError, StoreBusyError, StoreRejectedError } from './store';
import { type AccessToken, SupabaseCollabStore, storeError, watchAccessToken } from './supabase-store';

const answer = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status });

function setup(answers: (Response | Error)[], token: Partial<AccessToken> = {}) {
  const requests: { url: string; init: RequestInit; body: any }[] = [];
  const fake = vi.fn(async (url: any, init: any) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    const next = answers.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  const store = new SupabaseCollabStore({
    url: 'https://x.test',
    apiKey: 'anon',
    projectId: 'p1',
    path: 'a.ts',
    seedBlobSha: null,
    fetch: fake as unknown as typeof fetch,
    token: { current: 'tok', get: async () => 'tok', renew: async () => 'new', dispose: () => {}, ...token },
  });
  return { store, requests };
}
const headersOf = (request: { init: RequestInit }) => request.init.headers as Record<string, string>;

describe('requests', () => {
  it('opens with a seed, passing the blob on even if it is null', async () => {
    const state = { generation: 3, snapshot: 'AQI=', updates: ['Aw=='], seq: 1, logLength: 1, baseBlobSha: 'x', dirty: true };
    const { store, requests } = setup([answer(200, state)]);
    const result = await store.open(new Uint8Array([255, 0]));
    expect(requests[0].url).toBe('https://x.test/rest/v1/rpc/collab_open');
    expect(headersOf(requests[0])).toMatchObject({ apikey: 'anon', Authorization: 'Bearer tok' });
    expect(requests[0].body).toEqual({
      p_project_id: 'p1', p_path: 'a.ts', p_seed: '/wA=', p_seed_blob_sha: null, p_since_generation: null, p_since_seq: null,
    });
    expect(result).toMatchObject({ generation: 3, seq: 1, logLength: 1 });
    expect([...result!.snapshot!]).toEqual([1, 2]);
    expect(result!.updates.map((update) => [...update])).toEqual([[3]]);
  });

  it('asks only for what is new, and understands that there is no draft', async () => {
    const { store, requests } = setup([answer(200, null)]);
    expect(await store.open(null, { generation: 2, seq: 7 })).toBeNull();
    expect(requests[0].body).toMatchObject({ p_seed: null, p_since_generation: 2, p_since_seq: 7 });
  });

  it('pushes and compacts', async () => {
    const { store, requests } = setup([answer(200, { seq: 4, logLength: 2 }), answer(204, undefined)]);
    expect(await store.push(1, new Uint8Array([1]))).toEqual({ seq: 4, logLength: 2 });
    await store.compact(1, new Uint8Array([2]), 4);
    expect(requests[0].body).toMatchObject({ p_generation: 1, p_update: 'AQ==' });
    expect(requests[1].body).toMatchObject({ p_generation: 1, p_snapshot: 'Ag==', p_through_seq: 4 });
  });

  it('uses the anon key for signed-out readers', async () => {
    const { store, requests } = setup([answer(200, null)], { current: null, get: async () => null });
    await store.open(null);
    expect(headersOf(requests[0]).Authorization).toBe('Bearer anon');
  });
});

describe('keepalive', () => {
  it('sends the request before returning, with the token at hand', () => {
    const { store, requests } = setup([answer(200, { seq: 1, logLength: 1 })], { get: () => new Promise(() => {}) });
    void store.push(1, new Uint8Array([1]), { keepalive: true });
    expect(requests).toHaveLength(1);
    expect(requests[0].init.keepalive).toBe(true);
  });

  it('leaves it out for bodies the browser would refuse', () => {
    const { store, requests } = setup([answer(200, { seq: 1, logLength: 1 })]);
    void store.push(1, new Uint8Array(50_000), { keepalive: true });
    expect(requests[0].init.keepalive).toBe(false);
  });

  it('tries without it if the browser refuses anyway', async () => {
    const { store, requests } = setup([new TypeError('quota'), answer(200, { seq: 1, logLength: 1 })]);
    await store.push(1, new Uint8Array([1]), { keepalive: true });
    expect(requests.map(({ init }) => init.keepalive)).toEqual([true, false]);
  });
});

describe('sessions', () => {
  const expired = () => answer(401, { code: 'PGRST303', message: 'JWT expired' });

  it('renews an expired token once and repeats the request', async () => {
    const { store, requests } = setup([expired(), answer(200, { seq: 1, logLength: 1 })]);
    await store.push(1, new Uint8Array([1]));
    expect(headersOf(requests[1]).Authorization).toBe('Bearer new');
  });

  it('gives up if that does not help, or if the session is over', async () => {
    await expect(setup([expired(), expired()]).store.open(null)).rejects.toMatchObject({ reason: 'signed_out' });
    const over = setup([expired()], { renew: async () => null });
    await expect(over.store.open(null)).rejects.toMatchObject({ name: 'StoreRejectedError', reason: 'signed_out' });
  });

  it('treats an unreachable auth server as temporary', async () => {
    const { store } = setup([expired()], { renew: async () => Promise.reject(new Error('offline')) });
    const error = await store.open(null).catch((e) => e);
    expect(error).not.toBeInstanceOf(StoreRejectedError);
  });

  it('follows the auth client', async () => {
    let emit: (event: string, session: unknown) => void = () => {};
    const unsubscribe = vi.fn();
    const auth = {
      onAuthStateChange: (callback: typeof emit) => ((emit = callback), { data: { subscription: { unsubscribe } } }),
      getSession: async () => ({ data: { session: { access_token: 'b' } }, error: null }),
      refreshSession: async () => ({
        data: { session: null },
        error: Object.assign(new Error('fetch failed'), { name: 'AuthRetryableFetchError' }),
      }),
    };
    const token = watchAccessToken({ auth } as never);
    expect(token.current).toBeNull();
    emit('INITIAL_SESSION', { access_token: 'a' });
    expect(token.current).toBe('a');
    expect(await token.get()).toBe('b');
    await expect(token.renew()).rejects.toThrow('fetch failed');
    expect(token.current).toBe('b');
    emit('SIGNED_OUT', null);
    expect(token.current).toBeNull();
    token.dispose();
    expect(unsubscribe).toHaveBeenCalled();
  });
});

describe('storeError', () => {
  it('recognises a draft that has ended', () => {
    const error = storeError(409, { code: 'PT409', message: 'stale generation', details: '7' });
    expect(error).toBeInstanceOf(StaleGenerationError);
    expect((error as StaleGenerationError).currentGeneration).toBe(7);
    const unknown = storeError(409, { code: 'PT409', message: 'stale generation', details: '' });
    expect((unknown as StaleGenerationError).currentGeneration).toBeNull();
  });

  it('recognises an outdated seed', () => {
    expect(storeError(409, { code: 'PT409', message: 'seed is out of date' })).toBeInstanceOf(SeedOutdatedError);
  });

  it.each([
    [400, 'PT400', 'expected base64 data', 'other'],
    [401, 'PT401', 'not signed in', 'signed_out'],
    [403, 'PT403', 'no write access to this project', 'forbidden'],
    [403, 'PT403', 'project is closed', 'closed'],
    [404, 'PT404', 'project not found', 'missing'],
    [404, 'PGRST202', 'Could not find the function', 'other'],
    [413, 'PT413', 'live edit is too large', 'too_large'],
    [403, '42501', 'permission denied', 'forbidden'],
    [409, '23503', 'violates foreign key', 'other'],
  ])('%s %s (%s) is final: %s', (status, code, message, reason) => {
    const error = storeError(status, { code, message });
    expect(error).toBeInstanceOf(StoreRejectedError);
    expect((error as StoreRejectedError).reason).toBe(reason);
  });

  it.each([
    [429, { code: 'PT429', message: 'the live draft has to be compacted first' }],
    [500, { code: '57014', message: 'canceling statement' }],
    [503, null],
    [502, null],
  ])('%s is temporary', (status, body) => {
    expect(storeError(status, body)).not.toBeInstanceOf(StoreRejectedError);
  });

  it('shows what the database says about limits', () => {
    const slow = 'You are sending live edits too fast. Try again in a minute.';
    expect(storeError(429, { code: 'PT429', message: slow })).toEqual(new StoreBusyError(slow));
    expect(storeError(429, null)).toEqual(new StoreBusyError('Too many requests. Try again in a minute.'));
    const full = 'Too many files of this project have live edits. Commit some of them first.';
    expect(storeError(413, { code: 'PT413', message: full })).toEqual(new StoreRejectedError(full));
  });

  it('passes a network failure on as it is', async () => {
    await expect(setup([new TypeError('Failed to fetch')]).store.push(1, new Uint8Array([1]))).rejects.toThrow(TypeError);
  });
});
