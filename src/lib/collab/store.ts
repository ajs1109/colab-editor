import * as Y from 'yjs';
import type { Clock } from './clock';
import { TEXT_NAME } from './text';

/** Where a client is in the log of one generation. */
export interface StoreCursor {
  generation: number;
  seq: number;
}

export interface StoreState {
  /** Goes up whenever the draft is reset (e.g. by a commit), and is never reused. */
  generation: number;
  /** Compacted start of the log, or null if the caller's cursor is already past it. */
  snapshot: Uint8Array | null;
  /** Log entries after the snapshot (or after the cursor), oldest first. */
  updates: Uint8Array[];
  /** `seq` of the newest entry included. */
  seq: number;
  /** How many entries sit in the log, whether or not they were returned. */
  logLength: number;
}

export interface PushResult {
  /** 1, 2, 3… per generation, without gaps, in the order entries become visible. */
  seq: number;
  logLength: number;
}

/**
 * Durable log of one file's live edits; each instance is for one doc. Matches the RPCs
 * `collab_open`, `collab_push` and `collab_compact`.
 *
 * Errors: `StaleGenerationError` and `StoreRejectedError` as described there. Anything else is
 * taken to be temporary and is retried, so every method must be safe to repeat.
 */
export interface CollabStore {
  /**
   * Creates the draft from `seed` if there is none, and returns the winning state either way.
   * With a null seed nothing is created, and the result is null if there is no draft.
   * `since` asks for only what is new; it is ignored if the generation has changed.
   */
  open(seed: Uint8Array | null, since?: StoreCursor): Promise<StoreState | null>;
  /** `keepalive`: the page is going away, so the request must outlive it. */
  push(generation: number, update: Uint8Array, options?: { keepalive?: boolean }): Promise<PushResult>;
  /** Replaces log entries up to `throughSeq` with `snapshot`, which must contain them. */
  compact(generation: number, snapshot: Uint8Array, throughSeq: number): Promise<void>;
}

/** The draft was reset; this client's doc belongs to an older generation. */
export class StaleGenerationError extends Error {
  constructor(readonly currentGeneration: number | null = null) {
    super('The live draft was reset');
    this.name = 'StaleGenerationError';
  }
}

/** The store wants us to slow down. Retried like a lost connection, but not the same to users. */
export class StoreBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreBusyError';
  }
}

export type RejectionReason = 'signed_out' | 'forbidden' | 'closed' | 'missing' | 'too_large' | 'other';

/** The store refused and will keep refusing (no permission, too large…). Not retried by itself. */
export class StoreRejectedError extends Error {
  constructor(message: string, readonly reason: RejectionReason = 'other') {
    super(message);
    this.name = 'StoreRejectedError';
  }
}

/** What is stored can't be read. Only ending the draft (`collab_reset`) helps. */
export class DamagedDraftError extends StoreRejectedError {
  constructor(readonly generation: number) {
    super('The live draft is damaged');
    this.name = 'DamagedDraftError';
  }
}

/** The committed text offered as the first version of a draft is no longer the latest one. */
export class SeedOutdatedError extends StoreRejectedError {
  constructor() {
    super('Someone committed a newer version of this file');
    this.name = 'SeedOutdatedError';
  }
}

/** The shared "database" behind `MemoryCollabStore`. Its methods are atomic, as T26's must be. */
export class MemoryCollabServer {
  private generation = 0;
  private draft: { snapshot: Uint8Array; snapshotSeq: number; seq: number } | null = null;
  private log: { seq: number; update: Uint8Array }[] = [];
  seedCount = 0;
  pushCount = 0;

  open(seed: Uint8Array | null, since?: StoreCursor): StoreState | null {
    if (!this.draft) {
      if (!seed) return null;
      this.reset(seed);
      this.seedCount++;
    }
    const { snapshot, snapshotSeq, seq } = this.draft!;
    const incremental = since?.generation === this.generation && since.seq >= snapshotSeq;
    return {
      generation: this.generation,
      snapshot: incremental ? null : snapshot.slice(),
      updates: this.log.filter((entry) => !incremental || entry.seq > since.seq).map((entry) => entry.update.slice()),
      seq,
      logLength: this.log.length,
    };
  }

  push(generation: number, update: Uint8Array): PushResult {
    const draft = this.current(generation);
    this.pushCount++;
    draft.seq++;
    this.log.push({ seq: draft.seq, update: update.slice() });
    return { seq: draft.seq, logLength: this.log.length };
  }

  compact(generation: number, snapshot: Uint8Array, throughSeq: number) {
    const draft = this.current(generation);
    // An older compaction arriving late must not replace a newer snapshot.
    if (throughSeq <= draft.snapshotSeq || throughSeq > draft.seq) return;
    draft.snapshot = snapshot.slice();
    draft.snapshotSeq = throughSeq;
    // Entries pushed after the compactor last looked are not in its snapshot: keep them.
    this.log = this.log.filter((entry) => entry.seq > throughSeq);
  }

  /** What a commit does: ends this generation, optionally starting the next one from `seed`. */
  reset(seed: Uint8Array | null = null) {
    this.log = [];
    this.draft = seed && { snapshot: seed.slice(), snapshotSeq: 0, seq: 0 };
    if (seed) this.generation++;
  }

  get logLength() {
    return this.log.length;
  }

  /** The text a newcomer would load. */
  replay(): string {
    const doc = new Y.Doc();
    if (this.draft) {
      Y.applyUpdate(doc, this.draft.snapshot);
      this.log.forEach((entry) => Y.applyUpdate(doc, entry.update));
    }
    return doc.getText(TEXT_NAME).toString();
  }

  private current(generation: number) {
    if (!this.draft || generation !== this.generation) {
      throw new StaleGenerationError(this.draft ? this.generation : null);
    }
    return this.draft;
  }
}

export interface MemoryCollabStoreOptions {
  clock: Clock;
  random?: () => number;
  /** One-way delay in ms; each direction takes up to twice this. */
  delay?: number;
  /** Probability that a call fails, split evenly between a lost request and a lost answer. */
  failRate?: number;
}

/** One client's connection to a `MemoryCollabServer`, with injectable faults. */
export class MemoryCollabStore implements CollabStore {
  /** `lose-answer`: the server does the work but the client sees a failure. */
  mode: 'ok' | 'fail' | 'lose-answer' | 'hang' | 'reject' = 'ok';
  failRate: number;
  readonly calls: { method: 'open' | 'push' | 'compact'; at: number; keepalive?: boolean }[] = [];
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly delay: number;

  constructor(
    private readonly server: MemoryCollabServer,
    { clock, random = () => 0.5, delay = 20, failRate = 0 }: MemoryCollabStoreOptions
  ) {
    this.clock = clock;
    this.random = random;
    this.delay = delay;
    this.failRate = failRate;
  }

  open(seed: Uint8Array | null, since?: StoreCursor) {
    this.calls.push({ method: 'open', at: this.clock.now() });
    return this.request(() => this.server.open(seed, since));
  }

  push(generation: number, update: Uint8Array, options?: { keepalive?: boolean }) {
    this.calls.push({ method: 'push', at: this.clock.now(), keepalive: options?.keepalive });
    return this.request(() => this.server.push(generation, update));
  }

  compact(generation: number, snapshot: Uint8Array, throughSeq: number) {
    this.calls.push({ method: 'compact', at: this.clock.now() });
    return this.request(() => this.server.compact(generation, snapshot, throughSeq));
  }

  private request<T>(work: () => T): Promise<T> {
    let mode = this.mode;
    if (mode === 'ok' && this.random() < this.failRate) mode = this.random() < 0.5 ? 'fail' : 'lose-answer';
    const trip = () => this.delay * (1 + this.random());
    return new Promise((resolve, reject) => {
      if (mode === 'hang') return;
      this.clock.setTimeout(() => {
        let answer: () => void;
        if (mode === 'fail') answer = () => reject(new Error('network down'));
        else if (mode === 'reject') answer = () => reject(new StoreRejectedError('not allowed'));
        else {
          try {
            const result = work();
            answer = mode === 'lose-answer' ? () => reject(new Error('connection lost')) : () => resolve(result);
          } catch (error) {
            answer = () => reject(error);
          }
        }
        this.clock.setTimeout(answer, trip());
      }, trip());
    });
  }
}
