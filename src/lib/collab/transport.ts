import { type Clock, seededRandom } from './clock';

/** `closed` is final; `disconnected` may come back as `connected`. */
export type TransportStatus = 'connecting' | 'connected' | 'disconnected' | 'closed';

/**
 * Best-effort broadcast to the other clients in a room. Messages may be lost, repeated or
 * reordered, and a client never receives its own. Everything that must survive goes through
 * the store.
 */
export interface CollabTransport {
  send(event: string, bytes: Uint8Array): void;
  on(event: string, callback: (bytes: Uint8Array) => void): () => void;
  readonly status: TransportStatus;
  onStatus(callback: (status: TransportStatus) => void): () => void;
  /**
   * User ids of the signed-in people connected, one per tab. Includes this client and people
   * who may only read, who can't send anything. Anyone can claim any id.
   */
  readonly viewers?: readonly string[];
  onViewers?(callback: () => void): () => void;
  close(): void;
}

export interface MemoryHubOptions {
  clock: Clock;
  seed?: number;
  /** Probability (0–1) that a delivery is lost. */
  drop?: number;
  /** Probability that a delivery happens twice. */
  duplicate?: number;
  /** Probability that a delivery is held back long enough for later ones to overtake it. */
  reorder?: number;
  /** Normal one-way delay in ms. */
  delay?: number;
}

/** The shared "network" for `MemoryTransport`. Its faults follow from the seed. */
export class MemoryHub {
  drop: number;
  duplicate: number;
  reorder: number;
  delay: number;
  /** Every send, before faults. For assertions. */
  readonly sent: { from: MemoryTransport; event: string; bytes: Uint8Array }[] = [];
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly transports = new Set<MemoryTransport>();

  constructor({ clock, seed = 1, drop = 0, duplicate = 0, reorder = 0, delay = 20 }: MemoryHubOptions) {
    this.clock = clock;
    this.random = seededRandom(seed);
    this.drop = drop;
    this.duplicate = duplicate;
    this.reorder = reorder;
    this.delay = delay;
  }

  connect({ online = true } = {}) {
    const transport = new MemoryTransport(this, online ? 'connected' : 'disconnected');
    this.transports.add(transport);
    return transport;
  }

  /** @internal */
  remove(transport: MemoryTransport) {
    this.transports.delete(transport);
  }

  /** @internal */
  broadcast(from: MemoryTransport, event: string, bytes: Uint8Array) {
    this.sent.push({ from, event, bytes });
    this.transports.forEach((to) => {
      if (to === from) return;
      const copies = this.random() < this.duplicate ? 2 : 1;
      for (let i = 0; i < copies; i++) {
        if (this.random() < this.drop) continue;
        const extra = this.random() < this.reorder ? this.random() * 500 : 0;
        // Copy, as a real network would: receivers must not share memory with the sender.
        this.clock.setTimeout(() => to.deliver(event, bytes.slice()), this.delay + extra);
      }
    });
  }
}

export class MemoryTransport implements CollabTransport {
  private readonly listeners = new Map<string, Set<(bytes: Uint8Array) => void>>();
  private readonly statusListeners = new Set<(status: TransportStatus) => void>();

  constructor(
    private readonly hub: MemoryHub,
    private current: TransportStatus
  ) {}

  get status() {
    return this.current;
  }

  send(event: string, bytes: Uint8Array) {
    if (this.current === 'connected') this.hub.broadcast(this, event, bytes.slice());
  }

  on(event: string, callback: (bytes: Uint8Array) => void) {
    const callbacks = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, callbacks);
    callbacks.add(callback);
    return () => void callbacks.delete(callback);
  }

  onStatus(callback: (status: TransportStatus) => void) {
    this.statusListeners.add(callback);
    return () => void this.statusListeners.delete(callback);
  }

  setOnline(online: boolean) {
    this.setStatus(online ? 'connected' : 'disconnected');
  }

  close() {
    this.setStatus('closed');
    this.hub.remove(this);
  }

  /** @internal */
  deliver(event: string, bytes: Uint8Array) {
    if (this.current !== 'connected') return;
    this.listeners.get(event)?.forEach((callback) => callback(bytes));
  }

  get listenerCount() {
    let count = this.statusListeners.size;
    this.listeners.forEach((callbacks) => (count += callbacks.size));
    return count;
  }

  private setStatus(status: TransportStatus) {
    if (this.current === 'closed' || this.current === status) return;
    this.current = status;
    this.statusListeners.forEach((callback) => callback(status));
  }
}
