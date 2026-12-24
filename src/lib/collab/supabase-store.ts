import type { SupabaseClient } from '@supabase/supabase-js';
import { fromBase64, toBase64 } from 'lib0/buffer';
import {
  type CollabStore,
  type PushResult,
  type RejectionReason,
  SeedOutdatedError,
  StaleGenerationError,
  type StoreCursor,
  StoreBusyError,
  StoreRejectedError,
  type StoreState,
} from './store';

/**
 * The access token, available without waiting: a page that is going away can't wait for the
 * auth client. Null when signed out.
 */
export interface AccessToken {
  readonly current: string | null;
  /** The token for a normal request, renewed first if it has expired. */
  get(): Promise<string | null>;
  /** Forces a new token. Null if the session is over. */
  renew(): Promise<string | null>;
  dispose(): void;
}

type SessionAnswer = {
  data: { session: { access_token: string } | null };
  error: (Error & { status?: number }) | null;
};

export function watchAccessToken({ auth }: Pick<SupabaseClient, 'auth'>): AccessToken {
  let current: string | null = null;
  const { data } = auth.onAuthStateChange((_event, session) => {
    current = session?.access_token ?? null;
  });
  const take = async (request: Promise<SessionAnswer>) => {
    const { data, error } = await request;
    // The auth server can't be reached: that says nothing about the session.
    if (error && (error.name === 'AuthRetryableFetchError' || (error.status ?? 0) >= 500)) throw error;
    return (current = data.session?.access_token ?? null);
  };
  return {
    get current() {
      return current;
    },
    get: () => take(auth.getSession()),
    renew: () => take(auth.refreshSession()),
    dispose: () => data.subscription.unsubscribe(),
  };
}

export interface SupabaseCollabStoreOptions {
  /** Project URL and anon key. */
  url: string;
  apiKey: string;
  token: AccessToken;
  projectId: string;
  path: string;
  /** The blob whose text is offered as a seed, exactly as the database gave it (even null). */
  seedBlobSha: string | null;
  fetch?: typeof fetch;
}

/** Browsers refuse `keepalive` requests above 64 KB, counting all that are under way. */
const MAX_KEEPALIVE_BYTES = 60_000;

/**
 * The store on Supabase. It calls the RPCs with plain `fetch`, because supabase-js looks up the
 * session first and can't send a request that outlives the page.
 */
export class SupabaseCollabStore implements CollabStore {
  private readonly fetch: typeof fetch;

  constructor(private readonly options: SupabaseCollabStoreOptions) {
    this.fetch = options.fetch ?? ((...args) => fetch(...args));
  }

  async open(seed: Uint8Array | null, since?: StoreCursor): Promise<StoreState | null> {
    const state = (await this.call('collab_open', {
      p_seed: seed && toBase64(seed),
      p_seed_blob_sha: seed && this.options.seedBlobSha,
      p_since_generation: since?.generation ?? null,
      p_since_seq: since?.seq ?? null,
    })) as { generation: number; snapshot: string | null; updates: string[]; seq: number; logLength: number } | null;
    return (
      state && {
        generation: state.generation,
        snapshot: state.snapshot === null ? null : fromBase64(state.snapshot),
        updates: state.updates.map(fromBase64),
        seq: state.seq,
        logLength: state.logLength,
      }
    );
  }

  push(generation: number, update: Uint8Array, { keepalive = false } = {}): Promise<PushResult> {
    const args = { p_generation: generation, p_update: toBase64(update) };
    return this.call('collab_push', args, keepalive) as Promise<PushResult>;
  }

  async compact(generation: number, snapshot: Uint8Array, throughSeq: number): Promise<void> {
    await this.call('collab_compact', {
      p_generation: generation,
      p_snapshot: toBase64(snapshot),
      p_through_seq: throughSeq,
    });
  }

  private async call(name: string, args: Record<string, unknown>, leaving = false): Promise<unknown> {
    const { token, projectId, path } = this.options;
    const body = JSON.stringify({ p_project_id: projectId, p_path: path, ...args });

    // No `await` before the request in this case: the page may not live to see it resolved.
    if (leaving && token.current) {
      const keepalive = new TextEncoder().encode(body).length <= MAX_KEEPALIVE_BYTES;
      const request = this.send(name, body, token.current, keepalive);
      // Refused if other keepalive requests have used up the browser's allowance.
      return readAnswer(await (keepalive ? request.catch(() => this.send(name, body, token.current)) : request));
    }

    const response = await this.send(name, body, await token.get().catch(() => token.current));
    if (response.status !== 401) return readAnswer(response);
    // Expired, or signed in again elsewhere. Failing to reach the auth server is temporary,
    // so that error is passed on; no session at all is final.
    const renewed = await token.renew();
    if (!renewed) throw new StoreRejectedError(MESSAGES.signed_out, 'signed_out');
    return readAnswer(await this.send(name, body, renewed));
  }

  private send(name: string, body: string, token: string | null, keepalive = false): Promise<Response> {
    const { url, apiKey } = this.options;
    return this.fetch(`${url}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: apiKey,
        Authorization: `Bearer ${token ?? apiKey}`,
      },
      body,
      keepalive,
    });
  }
}

const MESSAGES: Record<Exclude<RejectionReason, 'other'>, string> = {
  signed_out: 'You are signed out. Sign in again in another tab, then retry.',
  forbidden: 'You no longer have permission to edit this repository.',
  closed: 'This repository is closed, so it can’t be edited.',
  missing: 'This repository no longer exists, or you can’t open it any more.',
  too_large: 'This change is too large to save.',
};

async function readAnswer(response: Response): Promise<unknown> {
  if (response.ok) return response.status === 204 ? null : response.json();
  throw storeError(response.status, await response.json().catch(() => null));
}

/** Translates an error answer of PostgREST. Functions raise PTxyz for HTTP status xyz. */
export function storeError(
  status: number,
  body: { code?: string; message?: string; details?: string | null } | null
): Error {
  const { code = '', message = '', details } = body ?? {};
  const actual = Number(/^PT(\d{3})$/.exec(code)?.[1] ?? status);
  const rejected = (reason: Exclude<RejectionReason, 'other'>) => new StoreRejectedError(MESSAGES[reason], reason);

  if (code === '42501') return rejected('forbidden');
  if (actual === 409 && message === 'stale generation') return new StaleGenerationError(Number(details) || null);
  if (actual === 409 && message === 'seed is out of date') return new SeedOutdatedError();
  if (actual === 429) return new StoreBusyError(/^[A-Z]/.test(message) ? message : 'Too many requests. Try again in a minute.');
  if (actual === 408 || actual === 425 || actual >= 500) {
    return new Error(message || `The server answered with status ${status}`);
  }
  if (actual === 401) return rejected('signed_out');
  if (actual === 403) return rejected(message === 'project is closed' ? 'closed' : 'forbidden');
  if (actual === 404 && code.startsWith('PT')) return rejected('missing');
  // Limits on the space for drafts say what to do; the other message is about a single edit.
  if (actual === 413 && message && message !== 'live edit is too large') return new StoreRejectedError(message);
  if (actual === 413) return rejected('too_large');
  return new StoreRejectedError(message || `The server answered with status ${status}`);
}
