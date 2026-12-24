// Keeps one Y.Doc in step with the other people in a file and with the store.
//
// The store is the truth; broadcasts only make it fast. The invariant behind everything here:
//
//     what is in `doc`  ⊆  what is in the store  ∪  what is in `queue`
//
// so a queue entry is dropped only once the store is known to have it, and any message that
// gets lost is made up for by the next push, pull or sync.

import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { type Clock, systemClock } from './clock';
import { type CollabUser, parseAwarenessUpdate } from './peers';
import {
  COLLAB_EVENTS,
  type CollabEvent,
  MAX_BROADCAST_BYTES,
  decodeFrame,
  decodeSnapshot,
  encodeFrame,
  encodeSnapshot,
  isValidUpdate,
  snapshotCovers,
} from './protocol';
import {
  type CollabStore,
  DamagedDraftError,
  StaleGenerationError,
  type StoreCursor,
  StoreRejectedError,
  type StoreState,
} from './store';
import { TEXT_NAME, createSeed } from './text';
import type { CollabTransport } from './transport';

export const COLLAB_TIMING = {
  peerBatch: 80,
  storeBatch: 1_500,
  awareness: 120,
  resync: 30_000,
  /** Renewals let peers tell a quiet client from a vanished one. */
  awarenessRenew: 15_000,
  awarenessTimeout: 35_000,
  housekeeping: 5_000,
  /** How long to wait for the author of an edit to store it before doing it for them. */
  rescue: 8_000,
  requestTimeout: 20_000,
  retryMin: 1_000,
  retryMax: 30_000,
  /** Least time between pulls (or focus resyncs) that others can trigger. */
  pullGap: 2_000,
  syncReplyJitter: 150,
  compactJitter: 5_000,
} as const;

/**
 * Time between messages from one client in a room of `clients`. Supabase counts a message once
 * per receiver, against one limit for the whole project (100 a second on the free plan). With
 * everybody typing at once, a room sends clients² messages per interval, so the interval grows
 * the same way and the room stays near 80 a second. Two or three people notice nothing.
 */
export function messageInterval(clients: number, fastest: number): number {
  return Math.min(1_000, Math.max(fastest, 12.5 * clients * clients));
}

const MAX_PEERS = 100;
const MAX_PENDING_REPLIES = 20;
const MAX_PUSH_BYTES = 512_000;
const MAX_QUEUE_ENTRIES = 500;
const COMPACT_AFTER = 200;

// Transaction origins. Anything else that changes the doc is a local edit.
const FROM_STORE = Symbol('collab-store');
const FROM_PEER = Symbol('collab-peer');

/**
 * - `loading`: not loaded yet
 * - `waiting`: read-only, and nobody has started a draft; show the committed file
 * - `saved` / `saving`: whether the store has all local edits
 * - `offline`: the store can't be reached; edits are kept and retried
 * - `error`: the store refused; edits are kept, retried on focus, reconnect or `retry()`
 * - `stale`: the draft was reset, this provider is finished; see the `stale` event
 * - `closed`: destroyed
 */
export type CollabState = 'loading' | 'waiting' | 'saved' | 'saving' | 'offline' | 'error' | 'stale' | 'closed';

export interface CollabStatus {
  state: CollabState;
  /** Whether live updates flow. Independent of `state`: saving can work without it. */
  connected: boolean;
  /** Local edits the store has not confirmed. Warn before closing the page while true. */
  unsaved: boolean;
  error: Error | null;
}

export interface StaleInfo {
  /** The generation that replaced ours, if known. */
  generation: number | null;
  /** This client's text at that moment. */
  text: string;
  /** Whether `text` holds local edits that never reached the store. */
  unsaved: boolean;
}

interface ProviderEvents {
  status: CollabStatus;
  /** The doc is loaded: bind the editor now, not earlier. Fires once. */
  ready: undefined;
  /** Fires once. Destroy this provider and open a new one. */
  stale: StaleInfo;
}

export interface CollabProviderOptions {
  transport: CollabTransport;
  store: CollabStore;
  canWrite: boolean;
  user: CollabUser;
  /** The committed text, used if no draft exists yet. Ignored without write access. */
  initialText?: string;
  clock?: Clock;
  random?: () => number;
  /** Source of focus, online and pagehide events. Defaults to `window` in a browser. */
  page?: EventTarget | null;
}

interface QueueEntry {
  update: Uint8Array;
  /** False for a peer's edit, held until we know that someone stored it. */
  local: boolean;
  at: number;
}

export class CollabProvider {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText(TEXT_NAME);
  readonly awareness: Awareness;
  readonly canWrite: boolean;

  private readonly transport: CollabTransport;
  private readonly store: CollabStore;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly page: EventTarget | null;
  private readonly seed: Uint8Array | null;

  private phase: 'loading' | 'waiting' | 'ready' | 'stale' | 'closed' = 'loading';
  private generation: number | null = null;
  /** The doc contains every log entry up to here. */
  private seq = 0;

  private queue: QueueEntry[] = [];
  private peerBatch: Uint8Array[] = [];

  private pushing = false;
  private pushInFlight: Promise<void> = Promise.resolve();
  private pushAgain = false;
  private pushFailures = 0;
  private pulling = false;
  private pullInFlight: Promise<void> = Promise.resolve();
  private pullAgain = false;
  private pullFailures = 0;
  private compacting = false;
  private lastPullAt = -Infinity;
  private lastFocusAt = -Infinity;
  /** What a peer says is in the store; lets a pull be skipped if it arrives by itself. */
  private wanted: Y.Snapshot | null = null;
  private pullIsRequired = false;
  /** Set when the store refuses; stops automatic retries. */
  private refused: { push: Error | null; pull: Error | null } = { push: null, pull: null };
  private lastError: Error | null = null;

  private pendingReplies = 0;
  private recentUpdates: Uint8Array[] = [];
  private readonly peerSeenAt = new Map<number, number>();
  private awarenessSentAt = -Infinity;
  private awarenessRenewedAt = 0;
  /** Cursors that arrived before the draft was loaded. Nobody would send them again soon. */
  private earlyAwareness: Uint8Array[] = [];
  private hiddenAwareness: Record<string, unknown> | null = null;

  private readonly timers = new Map<string, { handle: unknown; at: number }>();
  private timerId = 0;
  private readonly cleanups: (() => void)[] = [];
  private readonly listeners: { [K in keyof ProviderEvents]: Set<(value: ProviderEvents[K]) => void> } = {
    status: new Set(),
    ready: new Set(),
    stale: new Set(),
  };
  private status: CollabStatus = { state: 'loading', connected: false, unsaved: false, error: null };
  private destroyed: Promise<boolean> | null = null;

  constructor(options: CollabProviderOptions) {
    this.transport = options.transport;
    this.store = options.store;
    this.canWrite = options.canWrite;
    this.clock = options.clock ?? systemClock;
    this.random = options.random ?? Math.random;
    this.page = options.page !== undefined ? options.page : typeof window === 'undefined' ? null : window;
    this.seed = this.canWrite ? createSeed(options.initialText ?? '') : null;

    this.awareness = new Awareness(this.doc);
    // It checks for vanished peers on a real timer; housekeep() does that on our clock.
    clearInterval(this.awareness._checkInterval);
    this.awareness.setLocalState({ user: { id: options.user.id, name: options.user.name }, selection: null });

    this.listen();
    this.every('housekeeping', COLLAB_TIMING.housekeeping, () => this.housekeep());
    this.every('resync', COLLAB_TIMING.resync, () => this.resync());
    this.updateStatus();
    void this.pull();
  }

  // ---- Public API ----

  /** The current status. The same object until something changes (fits useSyncExternalStore). */
  getStatus = (): CollabStatus => this.status;

  get isReady() {
    return this.phase === 'ready';
  }

  /**
   * Where the doc is in the store's log: it contains every entry up to `seq`, and possibly more.
   * Read it in the same tick as the text to say how much of the draft a commit saves. Null
   * until loaded and once stale.
   */
  get cursor(): StoreCursor | null {
    return this.phase === 'ready' ? { generation: this.generation!, seq: this.seq } : null;
  }

  /** User ids of the signed-in people connected to the file, as they claim them. */
  get viewers(): readonly string[] {
    return this.transport.viewers ?? [];
  }

  onViewers(callback: () => void): () => void {
    return this.transport.onViewers?.(callback) ?? (() => {});
  }

  on<K extends keyof ProviderEvents>(event: K, callback: (value: ProviderEvents[K]) => void): () => void {
    this.listeners[event].add(callback);
    return () => void this.listeners[event].delete(callback);
  }

  /** Try again now, e.g. from a "Retry" button. */
  retry() {
    if (this.isOver) return;
    this.refused = { push: null, pull: null };
    this.schedulePull(0);
    if (this.queue.length) this.startPush();
    this.updateStatus();
  }

  /** Look in the store now, e.g. after hearing that someone committed. */
  checkStore() {
    this.schedulePull(0);
  }

  /**
   * Stores all edits now and then catches up with the store, so that `cursor` covers the whole
   * doc unless someone is typing at this moment. False if that failed; `getStatus()` says why,
   * and its state is `stale` if the draft has ended.
   */
  async flush(): Promise<boolean> {
    if (this.phase !== 'ready') return false;
    this.refused = { push: null, pull: null };
    this.flushToPeers();
    // Bounded, because more edits may arrive all the time. Whatever is still queued after
    // that isn't covered by the cursor and just stays an uncommitted edit.
    for (let round = 0; round < 5 && this.queue.length; round++) {
      await this.push();
      if (this.isOver || this.refused.push || this.pushFailures > 0) return false;
    }
    // A pull that is already under way may have been answered before our push.
    while (this.pulling) await this.pullInFlight;
    await this.pull();
    // The pull can have found that the draft ended.
    return this.isReady && !this.refused.pull && this.pullFailures === 0;
  }

  /**
   * Stops everything at once and sends what is left in one last push. Safe to call repeatedly.
   * Resolves to whether all edits are stored. Wait for it before reopening the same file,
   * or the new provider may load the draft without the last edits.
   */
  destroy(): Promise<boolean> {
    if (this.destroyed) return this.destroyed;
    const wasReady = this.phase === 'ready';
    if (wasReady) this.flushToPeers();
    this.awareness.setLocalState(null);
    this.sendAwareness();
    const lastPush = wasReady ? this.pushEverything() : Promise.resolve(!this.hasLocalEntries());

    this.phase = 'closed';
    this.timers.forEach(({ handle }) => this.clock.clearTimeout(handle));
    this.timers.clear();
    this.cleanups.forEach((cleanup) => cleanup());
    this.transport.close();
    this.awareness.destroy();
    this.updateStatus();
    Object.values(this.listeners).forEach((callbacks) => callbacks.clear());
    this.doc.destroy();
    this.destroyed = lastPush;
    return lastPush;
  }

  // ---- Wiring ----

  private listen() {
    const onUpdate = (update: Uint8Array, origin: unknown) => this.handleDocUpdate(update, origin);
    this.doc.on('update', onUpdate);
    this.cleanups.push(() => this.doc.off('update', onUpdate));

    const onAwareness = (_changes: unknown, origin: unknown) => {
      if (origin === 'local') this.scheduleAwareness();
    };
    this.awareness.on('update', onAwareness);
    this.cleanups.push(() => this.awareness.off('update', onAwareness));

    const handlers: Record<CollabEvent, (payload: Uint8Array) => void> = {
      update: (payload) => this.receiveUpdate(payload),
      sync: (payload) => this.receiveSync(payload),
      stored: (payload) => this.receiveStored(payload),
      awareness: (payload) => this.receiveAwareness(payload),
    };
    (Object.keys(handlers) as CollabEvent[]).forEach((event) => {
      this.cleanups.push(
        this.transport.on(event, (bytes) => {
          if (event === COLLAB_EVENTS.awareness && !this.isOver && !this.isReady) {
            this.earlyAwareness = [...this.earlyAwareness, bytes].slice(-MAX_PEERS);
          }
          this.receive(bytes, handlers[event]);
        })
      );
    });
    this.cleanups.push(
      this.transport.onStatus((status) => {
        this.updateStatus();
        if (status === 'connected') this.goLive();
      })
    );
    let viewers = this.viewers;
    this.cleanups.push(
      this.onViewers(() => {
        // Readers can't ask for the cursors, which are otherwise only sent when they move.
        const hasNew = this.viewers.some((id) => !viewers.includes(id));
        viewers = this.viewers;
        if (hasNew && this.canWrite && this.phase === 'ready') this.renewAwareness();
      })
    );

    const page = this.page;
    if (!page) return;
    const listeners: Record<string, () => void> = {
      focus: () => this.handleFocus(),
      online: () => this.handleReturn(),
      pagehide: () => this.handlePageHide(),
      pageshow: () => this.handlePageShow(),
      // On phones a hidden page may be killed without a pagehide.
      visibilitychange: () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') this.flushKeepalive();
      },
    };
    Object.entries(listeners).forEach(([event, listener]) => {
      page.addEventListener(event, listener);
      this.cleanups.push(() => page.removeEventListener(event, listener));
    });
  }

  private get isOver() {
    return this.phase === 'closed' || this.phase === 'stale';
  }

  private get isLive() {
    return this.phase === 'ready' && this.transport.status === 'connected';
  }

  /**
   * Runs whenever we are both loaded and subscribed. Edits made between the two steps were
   * neither in what we loaded nor broadcast to us, so ask both the peers and the store.
   */
  private goLive() {
    if (this.phase === 'waiting') this.schedulePull(0);
    if (!this.isLive) return;
    this.sendSync(true);
    this.renewAwareness();
    this.flushToPeers();
    this.handleReturn();
  }

  /** The network may be back: don't sit out a long backoff. */
  private handleReturn() {
    if (this.isOver) return;
    this.retry();
  }

  private handleFocus() {
    if (this.isOver || this.clock.now() - this.lastFocusAt < COLLAB_TIMING.pullGap) return;
    this.lastFocusAt = this.clock.now();
    this.sendSync();
    this.handleReturn();
  }

  private handlePageHide() {
    if (this.isOver) return;
    this.flushKeepalive();
    this.hiddenAwareness ??= this.awareness.getLocalState();
    this.awareness.setLocalState(null);
    this.sendAwareness();
  }

  /** The browser may bring a hidden page back to life instead of loading it again. */
  private handlePageShow() {
    if (this.isOver || !this.hiddenAwareness) return;
    this.awareness.setLocalState(this.hiddenAwareness);
    this.hiddenAwareness = null;
    this.goLive();
  }

  private flushKeepalive() {
    if (this.phase !== 'ready') return;
    this.flushToPeers();
    void this.pushEverything();
  }

  private resync() {
    this.sendSync();
    this.schedulePull(0);
  }

  // ---- Local edits ----

  private handleDocUpdate(update: Uint8Array, origin: unknown) {
    if (origin === FROM_STORE || !this.canWrite) return;
    const local = origin !== FROM_PEER;
    this.queue.push({ update, local, at: this.clock.now() });
    if (this.queue.length > MAX_QUEUE_ENTRIES && !this.pushing) {
      const merged = Y.mergeUpdates(this.queue.map((entry) => entry.update));
      this.queue = [{ update: merged, local: this.hasLocalEntries(), at: this.queue[0].at }];
    }
    if (local) {
      this.peerBatch.push(update);
      this.schedule('peers', this.interval(COLLAB_TIMING.peerBatch), () => this.flushToPeers());
      this.schedulePush(COLLAB_TIMING.storeBatch);
      this.updateStatus();
    } else {
      // Normally the author stores it and says so. If they vanish first, we must: others may
      // already have built on it, and the log would be unreadable without it.
      this.schedulePush(this.rescueDelay());
    }
  }

  private interval(fastest: number) {
    // Editors announce themselves with awareness, readers only through the transport.
    return messageInterval(Math.max(this.awareness.states.size, this.viewers.length), fastest);
  }

  private flushToPeers() {
    // While disconnected the batch is kept; goLive() sends it.
    if (!this.peerBatch.length || !this.isLive) return;
    const update = Y.mergeUpdates(this.peerBatch);
    this.peerBatch = [];
    // Too big to broadcast: store it now. The `stored` notice then makes peers pull it.
    if (update.length > MAX_BROADCAST_BYTES) this.startPush();
    else this.send(COLLAB_EVENTS.update, update);
  }

  // ---- Store: push ----

  private hasLocalEntries() {
    return this.queue.some((entry) => entry.local);
  }

  private rescueDelay() {
    // Spread out, so that usually one client does it and the others hear about it in time.
    return COLLAB_TIMING.rescue * (1 + this.random() / 2);
  }

  private schedulePush(delay: number) {
    if (this.pushing || this.pushFailures > 0 || this.refused.push) return;
    this.schedule('push', delay, () => {
      const oldest = this.queue[0];
      if (oldest && !this.hasLocalEntries()) {
        const age = this.clock.now() - oldest.at;
        if (age < COLLAB_TIMING.rescue) return this.schedulePush(this.rescueDelay() - age);
      }
      this.startPush();
    });
  }

  /** Pushes now, or as soon as the push in progress is done. */
  private startPush() {
    if (this.pushing) this.pushAgain = true;
    else void this.push();
  }

  /** Resolves when the push is over, whether it worked or not. Joins a push in progress. */
  private push(): Promise<void> {
    if (!this.pushing) this.pushInFlight = this.runPush();
    return this.pushInFlight;
  }

  private async runPush() {
    if (this.phase !== 'ready' || this.refused.push) return;
    this.cancel('push');
    if (!this.queue.length) {
      // A peer stored it for us. Leave the failed state, or nothing would be pushed again.
      this.pushFailures = 0;
      this.updateStatus();
      return;
    }

    // Peers' edits go along with ours: ours may depend on them. The queue is in the order the
    // edits were applied, so any prefix of it can be replayed on its own.
    let count = 0;
    let size = 0;
    while (count < this.queue.length && (count === 0 || size + this.queue[count].update.length <= MAX_PUSH_BYTES)) {
      size += this.queue[count++].update.length;
    }
    const batch = this.queue.slice(0, count);
    // By the invariant, once the whole queue is stored the store covers the doc as it is now.
    const snapshot = count === this.queue.length ? Y.snapshot(this.doc) : null;

    this.pushing = true;
    try {
      const { seq, logLength } = await this.withTimeout(
        this.store.push(this.generation!, Y.mergeUpdates(batch.map((entry) => entry.update)))
      );
      this.pushing = false;
      if (this.isOver) return;
      this.pushFailures = 0;
      const stored = new Set(batch);
      this.queue = this.queue.filter((entry) => !stored.has(entry));
      if (seq === this.seq + 1) this.seq = seq;
      if (snapshot) this.sendSnapshot(COLLAB_EVENTS.stored, snapshot);
      if (logLength > COMPACT_AFTER) {
        // Pull first: another client may have compacted by then.
        this.schedule('compact', this.random() * COLLAB_TIMING.compactJitter, () => this.schedulePull(0));
      }
      const again = this.pushAgain || !snapshot;
      this.pushAgain = false;
      if (this.queue.length) {
        if (again) void this.push();
        else this.schedulePush(this.hasLocalEntries() ? COLLAB_TIMING.storeBatch : this.rescueDelay());
      }
    } catch (error) {
      this.pushing = false;
      this.pushAgain = false;
      if (this.isOver) return;
      if (error instanceof StaleGenerationError) return this.becomeStale(error.currentGeneration);
      // The entries are still in the queue. Pushing them twice is harmless: Yjs ignores repeats.
      this.lastError = toError(error);
      if (error instanceof StoreRejectedError) {
        this.refused.push = error;
        this.pushFailures = 0;
      } else {
        this.schedule('push', this.backoff(this.pushFailures++), () => void this.push());
      }
    }
    this.updateStatus();
  }

  /**
   * Last chance before the page or the provider goes away. Repeats what a push in progress may
   * hold, because that request can be cut off.
   */
  private async pushEverything(): Promise<boolean> {
    if (!this.queue.length || this.generation === null) return true;
    const batch = [...this.queue];
    try {
      await this.store.push(this.generation, Y.mergeUpdates(batch.map((entry) => entry.update)), { keepalive: true });
    } catch {
      // If the page lives on, the normal push still has these entries and handles the failure.
      this.schedulePush(COLLAB_TIMING.storeBatch);
      return false;
    }
    const stored = new Set(batch);
    this.queue = this.queue.filter((entry) => !stored.has(entry));
    if (!this.isOver) this.updateStatus();
    return true;
  }

  // ---- Store: pull ----

  /** Pulls after `delay`. With `wanted`, only if the doc still lacks some of it by then. */
  private schedulePull(delay: number, wanted: Y.Snapshot | null = null) {
    if (this.isOver) return;
    if (wanted) this.wanted = wanted;
    else this.pullIsRequired = true;
    this.schedule('pull', delay, () => {
      const needed = this.pullIsRequired || (this.wanted && !snapshotCovers(Y.snapshot(this.doc), this.wanted));
      this.pullIsRequired = false;
      this.wanted = null;
      if (needed) void this.pull();
    });
  }

  /** A pull that someone else caused: spaced out, so that nobody can make us hammer the store. */
  private schedulePeerPull(wanted: Y.Snapshot | null) {
    if (this.pullFailures > 0) return;
    const wait = this.lastPullAt + COLLAB_TIMING.pullGap - this.clock.now();
    this.schedulePull(Math.max(50 + this.random() * 250, wait), wanted);
  }

  private pull(): Promise<void> {
    if (this.pulling) this.pullAgain = true;
    else this.pullInFlight = this.runPull();
    return this.pullInFlight;
  }

  private async runPull() {
    if (this.isOver || this.refused.pull) return;
    this.pulling = true;
    this.lastPullAt = this.clock.now();
    try {
      const loaded = this.generation !== null;
      const state = await this.withTimeout(
        // The seed only goes to the store, never into `doc`. If two clients seed at once, both
        // get the one winner back and the text can't end up in the doc twice.
        this.store.open(loaded ? null : this.seed, loaded ? { generation: this.generation!, seq: this.seq } : undefined)
      );
      this.pulling = false;
      if (this.isOver) return;
      this.receiveState(state);
      this.pullFailures = 0;
    } catch (error) {
      this.pulling = false;
      if (this.isOver) return;
      if (error instanceof StaleGenerationError) return this.becomeStale(error.currentGeneration);
      this.lastError = toError(error);
      if (error instanceof StoreRejectedError) {
        this.refused.pull = error;
        this.pullFailures = 0;
      } else {
        this.pullIsRequired = true;
        const delay = this.backoff(this.pullFailures++);
        this.cancel('pull');
        this.schedulePull(delay);
      }
    }
    if (this.pullAgain && !this.pullFailures) {
      this.pullAgain = false;
      this.schedulePull(0);
    }
    this.updateStatus();
  }

  private receiveState(state: StoreState | null) {
    if (!state) {
      if (this.generation !== null) return this.becomeStale(null);
      if (this.canWrite) throw new StoreRejectedError('The store did not accept the initial text');
      this.phase = 'waiting';
      return;
    }
    if (this.generation !== null && state.generation !== this.generation) return this.becomeStale(state.generation);

    // One bad log entry must not lock everyone out of the file, but without its start the doc
    // would look empty and a commit would wipe the file.
    if (state.snapshot && !isValidUpdate(state.snapshot)) throw new DamagedDraftError(state.generation);
    let skipped = 0;
    this.doc.transact(() => {
      try {
        if (state.snapshot) Y.applyUpdate(this.doc, state.snapshot, FROM_STORE);
      } catch {
        throw new DamagedDraftError(state.generation);
      }
      for (const update of state.updates) {
        // Whether Yjs can apply a forged entry can depend on what is in the doc already.
        try {
          if (isValidUpdate(update)) Y.applyUpdate(this.doc, update, FROM_STORE);
          else skipped++;
        } catch {
          skipped++;
        }
      }
    }, FROM_STORE);
    if (skipped) console.warn(`collab: skipped ${skipped} malformed entries in the live draft`);
    this.seq = Math.max(this.seq, state.seq);

    if (this.generation === null) {
      this.generation = state.generation;
      this.phase = 'ready';
      this.updateStatus();
      this.emit('ready', undefined);
      this.goLive();
      this.earlyAwareness.forEach((bytes) => this.receive(bytes, (payload) => this.receiveAwareness(payload)));
      this.earlyAwareness = [];
    }
    if (state.logLength > COMPACT_AFTER) void this.compact();
  }

  private async compact() {
    if (!this.canWrite || this.phase !== 'ready' || this.compacting) return;
    this.compacting = true;
    try {
      // The doc holds every entry up to `seq`, and only those entries get replaced. Whatever
      // someone pushes meanwhile has a higher seq and stays in the log.
      await this.withTimeout(this.store.compact(this.generation!, Y.encodeStateAsUpdate(this.doc), this.seq));
    } catch {
      // Only housekeeping: the next pull tries again, and also notices a reset.
    }
    this.compacting = false;
  }

  private becomeStale(generation: number | null) {
    if (this.isOver) return;
    this.phase = 'stale';
    this.timers.forEach(({ handle }) => this.clock.clearTimeout(handle));
    this.timers.clear();
    this.updateStatus();
    this.emit('stale', { generation, text: this.text.toString(), unsaved: this.hasLocalEntries() });
  }

  // ---- Peers ----

  private send(event: CollabEvent, payload: Uint8Array) {
    if (!this.isLive) return;
    try {
      this.transport.send(event, encodeFrame(this.generation!, payload));
    } catch (error) {
      console.warn('collab: broadcast failed', error);
    }
  }

  private sendSnapshot(event: 'sync' | 'stored', snapshot: Y.Snapshot, hello = false) {
    const payload = encodeSnapshot(snapshot, hello);
    if (payload.length <= MAX_BROADCAST_BYTES) this.send(event, payload);
  }

  private sendSync(hello = false) {
    if (this.isLive) this.sendSnapshot(COLLAB_EVENTS.sync, Y.snapshot(this.doc), hello);
  }

  private receive(bytes: Uint8Array, handle: (payload: Uint8Array) => void) {
    if (this.isOver) return;
    const frame = decodeFrame(bytes);
    if (!frame) return;
    if (this.phase === 'waiting') return this.schedulePeerPull(null);
    // Not loaded yet: goLive() catches up on whatever is ignored here.
    if (this.phase !== 'ready') return;
    if (frame.generation !== this.generation) {
      // A newer generation is only a hint. Whether we are stale is for the store to say.
      if (frame.generation > this.generation!) this.schedulePeerPull(null);
      return;
    }
    try {
      handle(frame.payload);
    } catch (error) {
      console.warn('collab: ignored a message that could not be applied', error);
    }
  }

  private receiveUpdate(update: Uint8Array) {
    if (!isValidUpdate(update)) return;
    if (this.pendingReplies) this.recentUpdates.push(update);
    Y.applyUpdate(this.doc, update, FROM_PEER);
  }

  private receiveSync(payload: Uint8Array) {
    const message = decodeSnapshot(payload);
    if (!message) return;
    if (message.hello) this.renewAwareness();
    if (!this.canWrite || this.pendingReplies >= MAX_PENDING_REPLIES) return;
    if (snapshotCovers(message.snapshot, Y.snapshot(this.doc))) return;

    // Wait a random moment, so that in a full room one client answers rather than all.
    this.pendingReplies++;
    this.schedule(`reply-${this.timerId++}`, this.random() * COLLAB_TIMING.syncReplyJitter, () => {
      const reply = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(message.snapshot.sv));
      const alreadySent = this.recentUpdates.some((update) => sameBytes(update, reply));
      if (--this.pendingReplies === 0) this.recentUpdates = [];
      if (alreadySent) return;
      if (reply.length <= MAX_BROADCAST_BYTES) this.send(COLLAB_EVENTS.update, reply);
      else if (this.queue.length) this.startPush();
      else this.sendSnapshot(COLLAB_EVENTS.stored, Y.snapshot(this.doc));
    });
  }

  private receiveStored(payload: Uint8Array) {
    const message = decodeSnapshot(payload);
    if (!message) return;
    const { snapshot } = message;
    // Our own edits wait for our own confirmation: don't take anyone's word for those.
    this.queue = this.queue.filter((entry) => entry.local || !Y.snapshotContainsUpdate(snapshot, entry.update));
    if (!snapshotCovers(Y.snapshot(this.doc), snapshot)) this.schedulePeerPull(snapshot);
  }

  // ---- Awareness ----

  private receiveAwareness(payload: Uint8Array) {
    const message = parseAwarenessUpdate(payload);
    // Our own id: applying it would let a peer change what we say about ourselves.
    if (!message || message.clientId === this.awareness.clientID) return;
    const known = this.awareness.states.has(message.clientId);
    if (!known && (!message.state || this.awareness.states.size >= MAX_PEERS)) return;
    const clockBefore = this.awareness.meta.get(message.clientId)?.clock;
    applyAwarenessUpdate(this.awareness, message.update, FROM_PEER);
    if (!message.state) this.peerSeenAt.delete(message.clientId);
    // A late duplicate is no sign of life.
    else if (this.awareness.meta.get(message.clientId)?.clock !== clockBefore) {
      this.peerSeenAt.set(message.clientId, this.clock.now());
    }
  }

  private scheduleAwareness() {
    const wait = this.awarenessSentAt + this.interval(COLLAB_TIMING.awareness) - this.clock.now();
    this.schedule('awareness', Math.max(0, wait), () => this.sendAwareness());
  }

  private sendAwareness() {
    this.cancel('awareness');
    if (!this.isLive) return;
    this.awarenessSentAt = this.clock.now();
    this.send(COLLAB_EVENTS.awareness, encodeAwarenessUpdate(this.awareness, [this.awareness.clientID]));
  }

  /** Sends our state again with a higher clock, so that even a peer that dropped us takes it. */
  private renewAwareness() {
    this.awarenessRenewedAt = this.clock.now();
    const state = this.awareness.getLocalState();
    if (state) this.awareness.setLocalState(state);
  }

  private housekeep() {
    const now = this.clock.now();
    if (now - this.awarenessRenewedAt >= COLLAB_TIMING.awarenessRenew) this.renewAwareness();
    const vanished: number[] = [];
    this.peerSeenAt.forEach((seenAt, clientId) => {
      if (now - seenAt > COLLAB_TIMING.awarenessTimeout) vanished.push(clientId);
    });
    vanished.forEach((clientId) => this.peerSeenAt.delete(clientId));
    if (vanished.length) removeAwarenessStates(this.awareness, vanished, 'timeout');
  }

  // ---- Status, timers, helpers ----

  private updateStatus() {
    const unsaved = this.hasLocalEntries();
    const refused = this.refused.push ?? this.refused.pull;
    const unreachable = this.pushFailures > 0 || this.pullFailures > 0;
    let state: CollabState;
    if (this.isOver) state = this.phase as 'stale' | 'closed';
    else if (refused) state = 'error';
    else if (unreachable) state = 'offline';
    else if (this.phase !== 'ready') state = this.phase as 'loading' | 'waiting';
    else state = unsaved ? 'saving' : 'saved';

    const next: CollabStatus = {
      state,
      connected: this.transport.status === 'connected',
      unsaved,
      error: refused ?? (unreachable ? this.lastError : null),
    };
    const keys = Object.keys(next) as (keyof CollabStatus)[];
    if (keys.every((key) => next[key] === this.status[key])) return;
    this.status = next;
    this.emit('status', next);
  }

  private emit<K extends keyof ProviderEvents>(event: K, value: ProviderEvents[K]) {
    this.listeners[event].forEach((callback) => {
      // A bug in the UI must not stop edits from being saved.
      try {
        callback(value);
      } catch (error) {
        console.error('collab: listener failed', error);
      }
    });
  }

  /** One timer per name. An earlier due time wins over a later one. */
  private schedule(name: string, delay: number, callback: () => void) {
    if (this.isOver) return;
    const at = this.clock.now() + delay;
    const existing = this.timers.get(name);
    if (existing && existing.at <= at) return;
    this.cancel(name);
    const handle = this.clock.setTimeout(() => {
      this.timers.delete(name);
      callback();
    }, delay);
    this.timers.set(name, { handle, at });
  }

  private cancel(name: string) {
    const timer = this.timers.get(name);
    if (!timer) return;
    this.clock.clearTimeout(timer.handle);
    this.timers.delete(name);
  }

  private every(name: string, interval: number, callback: () => void) {
    this.schedule(name, interval, () => {
      this.every(name, interval, callback);
      callback();
    });
  }

  private backoff(failures: number) {
    const delay = Math.min(COLLAB_TIMING.retryMin * 2 ** failures, COLLAB_TIMING.retryMax);
    return delay * (0.75 + this.random() / 2);
  }

  /** A request that never settles would otherwise block all saving for good. */
  private withTimeout<T>(request: Promise<T>): Promise<T> {
    const name = `timeout-${this.timerId++}`;
    return new Promise((resolve, reject) => {
      this.schedule(name, COLLAB_TIMING.requestTimeout, () => reject(new Error('The server did not answer')));
      request.then(resolve, reject).finally(() => this.cancel(name));
    });
  }
}

function toError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error));
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
