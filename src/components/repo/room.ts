// The realtime channel of a repository, repo:<project id>: who is editing which file, and
// new commits. The policies are in supabase/migrations/0007_collab.sql.
//
// - Presence: whoever edits a file tracks { userId, path }. Any signed-in reader can track
//   anything, so a receiver may use the id only to look the person up among those who can
//   write, and the path only to find it among the repository's files.
// - Broadcast "commit-created": sent by create_commit, and by nobody else.
//
// supabase-js has one channel per topic and page. Everything that needs this one has to join
// through here (in React: useRepositoryRoom), also a page that is just taking over from another.
//
// All of this is an extra. If it can't connect, nothing is reported and it soon stops trying.
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';

export interface Editing {
  userId: string;
  path: string;
}

export interface CommitNotice {
  commitId: string;
  /** Its number in the repository's history: 1, 2, 3… */
  seq: number;
  committer: { id: string; name: string | null };
  /** Files and folders it changed. Empty, like `drafts`, if `truncated`. */
  paths: string[];
  /** Live drafts it saved or ended. */
  drafts: { path: string; generation: number; baseBlobSha: string | null }[];
  /** Set if there were too many for a message. */
  truncated?: boolean;
}

export interface RoomHandlers {
  /** Everyone who is editing, this page included, whenever that changes. Unchecked, see above. */
  onEditing?: (editing: Editing[]) => void;
  onCommit?: (commit: CommitNotice) => void;
  /** Connected, for the first time or again: messages before this moment were missed. */
  onConnected?: () => void;
}

export interface Membership {
  /** Tells the others which file is being edited here, or with null that none is. */
  setEditing(editing: Editing | null): void;
  leave(): void;
}

type Client = Pick<SupabaseClient, 'channel' | 'getChannels' | 'removeChannel' | 'realtime'>;

export const RETRY_DELAYS_MS = [5_000, 20_000, 60_000];
/** A connection that lasted this long was a good one, so the next loss starts from the top. */
const STABLE_MS = 60_000;
/** Navigating from one page of the repository to another keeps the channel. */
export const LINGER_MS = 1_000;
/** The free plan allows 5 presence calls in 30 seconds. */
export const TRACK_INTERVAL_MS = 7_500;
/** Connections are scarce (200 on the free plan), so pages nobody looks at give theirs up. */
export const HIDDEN_MS = 60_000;

const MAX_EDITING = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What others claim to be editing: well-formed entries only, each once. */
export function readEditing(state: Record<string, unknown[]>): Editing[] {
  const seen = new Map<string, Editing>();
  for (const meta of Object.values(state).flat()) {
    const { userId, path } = (meta ?? {}) as Record<string, unknown>;
    if (typeof userId !== 'string' || !UUID.test(userId)) continue;
    if (typeof path !== 'string' || !path || path.length > 1024) continue;
    seen.set(`${userId} ${path}`, { userId, path });
    if (seen.size >= MAX_EDITING) break;
  }
  return Array.from(seen.values());
}

function isCommitNotice(payload: any): payload is CommitNotice {
  return typeof payload?.commitId === 'string' && Number.isSafeInteger(payload.seq);
}

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

class Room {
  private members = new Map<RoomHandlers, Editing | null>();
  private channel: RealtimeChannel | null = null;
  private isConnected = false;
  /** Changes with every start and stop, so that whatever belongs to an earlier one is ignored. */
  private run = 0;
  private isRunning = false;
  /** Settles when the previous channel is gone; until then its topic is taken. */
  private closed: Promise<unknown> = Promise.resolve();
  private failures = 0;
  private connectedAt = 0;
  private editing: Editing[] = [];
  private tracked = 'null';
  private trackedAt = -Infinity;
  private timers: Partial<Record<'retry' | 'linger' | 'hidden' | 'track', ReturnType<typeof setTimeout>>> = {};

  constructor(private client: Client, private topic: string, private onEmpty: () => void) {}

  join(handlers: RoomHandlers): Membership {
    this.clear('linger');
    if (!this.members.size && typeof window !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
      window.addEventListener('online', this.wake);
    }
    this.members.set(handlers, null);
    this.wake();
    if (this.isConnected) {
      // Not before the caller has the membership in hand
      queueMicrotask(() => {
        if (!this.members.has(handlers) || !this.isConnected) return;
        handlers.onConnected?.();
        handlers.onEditing?.(this.editing);
      });
    }
    return {
      setEditing: (editing) => {
        if (!this.members.has(handlers)) return;
        this.members.set(handlers, editing);
        this.wake();
        this.track();
      },
      leave: () => {
        if (!this.members.delete(handlers)) return;
        if (this.members.size) return this.track();
        if (typeof window !== 'undefined') {
          document.removeEventListener('visibilitychange', this.handleVisibility);
          window.removeEventListener('online', this.wake);
        }
        this.clear('hidden');
        this.track();
        this.after('linger', LINGER_MS, () => {
          this.stop();
          void this.closed.then(() => !this.members.size && this.onEmpty());
        });
      },
    };
  }

  private own = () => Array.from(this.members.values()).reverse().find((editing) => editing) ?? null;

  private after(name: keyof Room['timers'], ms: number, act: () => void) {
    this.clear(name);
    this.timers[name] = setTimeout(() => {
      delete this.timers[name];
      act();
    }, ms);
  }

  private clear(name: keyof Room['timers']) {
    clearTimeout(this.timers[name]);
    delete this.timers[name];
  }

  /** Starts, unless it is running or waiting to try again, or nobody would see it. */
  private wake = () => {
    if (this.isRunning || this.timers.retry || !this.members.size) return;
    if (isHidden() && !this.own()) return;
    this.failures = 0;
    void this.start();
  };

  private handleVisibility = () => {
    if (!isHidden()) {
      this.clear('hidden');
      this.wake();
    } else {
      // Someone who is editing stays visible to the others, and hears about commits.
      this.after('hidden', HIDDEN_MS, () => !this.own() && this.stop());
    }
  };

  private async start() {
    const run = ++this.run;
    this.isRunning = true;
    const isCurrent = () => run === this.run;
    try {
      await this.closed;
      // The channel is private: without this it may be opened before the session is known.
      await this.client.realtime.setAuth();
      if (!isCurrent()) return;
      const channel = this.client.channel(this.topic, { config: { private: true } });
      this.channel = channel;
      channel
        .on('presence', { event: 'sync' }, () => {
          if (isCurrent()) this.setOthers(readEditing(channel.presenceState()));
        })
        .on('broadcast', { event: 'commit-created' }, ({ payload }) => {
          if (isCurrent() && isCommitNotice(payload)) this.members.forEach((_, member) => member.onCommit?.(payload));
        })
        .subscribe((status) => {
          if (!isCurrent()) return;
          if (status === 'SUBSCRIBED') this.connected();
          else this.fail();
        });
    } catch {
      if (isCurrent()) this.fail();
    }
  }

  private connected() {
    this.isConnected = true;
    this.connectedAt = Date.now();
    this.tracked = 'null';
    this.track();
    this.members.forEach((_, member) => member.onConnected?.());
  }

  /**
   * supabase-js would go on trying forever, every ten seconds. This gives up after a few
   * times, until the page is looked at again or the network comes back.
   */
  private fail() {
    if (this.isConnected && Date.now() - this.connectedAt >= STABLE_MS) this.failures = 0;
    this.stop();
    const delay = RETRY_DELAYS_MS[this.failures++];
    if (delay === undefined || !this.members.size) return;
    // Not all at once after an outage
    this.after('retry', delay * (1 + Math.random() / 2), () => void this.start());
  }

  private stop() {
    this.run++;
    this.isRunning = false;
    this.isConnected = false;
    this.clear('retry');
    this.clear('track');
    this.setOthers([]);
    const { channel, client } = this;
    this.channel = null;
    if (!channel) return;
    this.closed = client
      .removeChannel(channel)
      // Otherwise it keeps (re)connecting for another while, without any channel.
      .then(() => (client.getChannels().length ? undefined : client.realtime.disconnect()))
      .catch(() => {});
  }

  private setOthers(editing: Editing[]) {
    if (JSON.stringify(editing) === JSON.stringify(this.editing)) return;
    this.editing = editing;
    this.members.forEach((_, member) => member.onEditing?.(editing));
  }

  /** Sends what is being edited here if that has changed, but not too often. */
  private track() {
    if (!this.isConnected || !this.channel || this.timers.track) return;
    const own = this.own();
    const wanted = JSON.stringify(own && { userId: own.userId, path: own.path });
    if (wanted === this.tracked) return;
    const wait = this.trackedAt + TRACK_INTERVAL_MS - Date.now();
    if (wait > 0) return this.after('track', wait, () => this.track());
    this.tracked = wanted;
    this.trackedAt = Date.now();
    const sent = own ? this.channel.track({ userId: own.userId, path: own.path }) : this.channel.untrack();
    sent.catch(() => {});
  }
}

const rooms = new WeakMap<Client, Map<string, Room>>();

/** Joins the channel of a repository. Several members on one page share one channel. */
export function joinRepository(client: Client, projectId: string, handlers: RoomHandlers = {}): Membership {
  let byTopic = rooms.get(client);
  if (!byTopic) rooms.set(client, (byTopic = new Map()));
  const topic = `repo:${projectId}`;
  let room = byTopic.get(topic);
  if (!room) byTopic.set(topic, (room = new Room(client, topic, () => byTopic!.delete(topic))));
  return room.join({ ...handlers });
}
