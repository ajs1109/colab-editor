import type { RealtimeChannel } from '@supabase/supabase-js';
import { toHexString } from 'lib0/buffer';
import { digest } from 'lib0/hash/sha256';
import { type Clock, systemClock } from './clock';
import { COLLAB_EVENTS } from './protocol';
import { type RealtimeHost, SupabaseTopic } from './supabase-topic';
import type { CollabTransport, TransportStatus } from './transport';

/** Not `crypto.subtle`: that is missing on plain http pages and asynchronous. */
export const sha256Hex = (text: string) => toHexString(digest(new TextEncoder().encode(text)));

export const docTopic = (projectId: string, path: string) => `doc:${projectId.toLowerCase()}:${sha256Hex(path)}`;

/** Free projects allow 5 presence calls per client in 30 seconds. */
const PRESENCE_GAP = 7_000;
const MAX_VIEWERS = 200;

export interface SupabaseTransportOptions {
  client: RealtimeHost;
  projectId: string;
  path: string;
  /** The signed-in user, announced to the others. Null for signed-out visitors. */
  userId: string | null;
  clock?: Clock;
}

/**
 * Broadcasts over the private channel of one file. Payloads are sent as binary frames, which
 * the installed realtime-js supports from end to end (protocol 2.0.0, its default); it only
 * takes an ArrayBuffer, not a view. The server silently drops what we may not send.
 */
export class SupabaseTransport implements CollabTransport {
  viewers: readonly string[] = [];

  private readonly topic: SupabaseTopic;
  private readonly clock: Clock;
  private readonly userId: string | null;
  private readonly listeners = new Map<string, Set<(bytes: Uint8Array) => void>>();
  private readonly statusListeners = new Set<(status: TransportStatus) => void>();
  private readonly viewerListeners = new Set<() => void>();
  private announceTimer: unknown = null;
  private announcedAt = -Infinity;

  constructor({ client, projectId, path, userId, clock = systemClock }: SupabaseTransportOptions) {
    this.clock = clock;
    this.userId = userId;
    this.topic = new SupabaseTopic({
      client,
      clock,
      topic: docTopic(projectId, path),
      listen: (channel) => this.listen(channel),
      onStatus: (status) => this.handleStatus(status),
    });
  }

  get status() {
    return this.topic.status;
  }

  send(event: string, bytes: Uint8Array) {
    void this.topic.openChannel?.send({ type: 'broadcast', event, payload: bytes.slice().buffer });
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

  onViewers(callback: () => void) {
    this.viewerListeners.add(callback);
    return () => void this.viewerListeners.delete(callback);
  }

  close() {
    this.clock.clearTimeout(this.announceTimer);
    this.topic.close();
  }

  private listen(channel: RealtimeChannel) {
    Object.values(COLLAB_EVENTS).forEach((event) => {
      channel.on('broadcast', { event }, ({ payload }: { payload?: unknown }) => {
        if (!(payload instanceof ArrayBuffer)) return;
        this.listeners.get(event)?.forEach((callback) => callback(new Uint8Array(payload)));
      });
    });
    channel.on('presence', { event: 'sync' }, () => this.setViewers(readViewers(channel.presenceState())));
  }

  private handleStatus(status: TransportStatus) {
    if (status === 'connected') this.announce();
    else this.setViewers([]);
    this.statusListeners.forEach((callback) => callback(status));
  }

  /** Has to be repeated after every join: the server forgets us when the connection is lost. */
  private announce() {
    if (!this.userId) return;
    this.clock.clearTimeout(this.announceTimer);
    const wait = Math.max(0, this.announcedAt + PRESENCE_GAP - this.clock.now());
    this.announceTimer = this.clock.setTimeout(() => {
      const channel = this.topic.openChannel;
      if (!channel) return;
      this.announcedAt = this.clock.now();
      channel.track({ id: this.userId }).catch(() => {});
    }, wait);
  }

  private setViewers(viewers: string[]) {
    if (viewers.join() === this.viewers.join()) return;
    this.viewers = viewers;
    this.viewerListeners.forEach((callback) => callback());
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What others announce is untrusted: keep only what looks like a user id. */
function readViewers(state: unknown): string[] {
  const entries = Object.values((state ?? {}) as Record<string, { id?: unknown }[]>).flat();
  return entries
    .map((entry) => entry?.id)
    .filter((id): id is string => typeof id === 'string' && UUID.test(id))
    .slice(0, MAX_VIEWERS)
    .sort();
}
