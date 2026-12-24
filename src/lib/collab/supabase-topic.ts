// One private Realtime channel, kept joined for as long as it is wanted.

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { type Clock, systemClock } from './clock';
import type { TransportStatus } from './transport';

/** The part of a Supabase client that is used here. */
export type RealtimeHost = Pick<SupabaseClient, 'channel' | 'removeChannel' | 'realtime'>;

export interface SupabaseTopicOptions {
  client: RealtimeHost;
  topic: string;
  /** Adds the listeners to a new channel. May run several times. */
  listen: (channel: RealtimeChannel) => void;
  onStatus: (status: TransportStatus) => void;
  clock?: Clock;
}

/** supabase-js rejoins by itself after most failures; start over if that takes this long. */
const STUCK_AFTER = 30_000;
const RETRY_MIN = 1_000;
const RETRY_MAX = 30_000;

/**
 * supabase-js rejoins after errors, timeouts and lost connections, but not once the server has
 * closed the channel: then the client forgets it and a new one is needed. The access token is
 * renewed before every join, because a private channel is refused without a valid one. While
 * joined, supabase-js itself passes on refreshed tokens.
 */
export class SupabaseTopic {
  channel: RealtimeChannel | null = null;
  status: TransportStatus = 'connecting';

  private readonly clock: Clock;
  private timer: unknown = null;
  private failures = 0;
  /** Tells callbacks of a channel that has been replaced from those of the current one. */
  private run = 0;

  constructor(private readonly options: SupabaseTopicOptions) {
    this.clock = options.clock ?? systemClock;
    void this.join();
  }

  /** The channel, if something sent now would go out over the socket. */
  get openChannel(): RealtimeChannel | null {
    // Otherwise supabase-js would fall back to an HTTP request per message.
    const isOpen =
      this.status === 'connected' && this.channel?.state === 'joined' && this.options.client.realtime.isConnected();
    return isOpen ? this.channel : null;
  }

  close() {
    if (this.status === 'closed') return;
    this.leave();
    this.setStatus('closed');
  }

  private async join() {
    this.leave();
    const run = this.run;
    const isCurrent = () => run === this.run && this.status !== 'closed';
    this.startOverIn(STUCK_AFTER);

    const { client, topic, listen } = this.options;
    // Without an argument it asks the client for the session's token, or the anon key.
    await client.realtime.setAuth().catch(() => {});
    if (!isCurrent()) return;

    const channel = client.channel(topic, { config: { private: true, broadcast: { self: false, ack: false } } });
    this.channel = channel;
    listen(channel);
    channel.subscribe((status) => {
      if (!isCurrent()) return;
      if (status === 'SUBSCRIBED') {
        this.stopTimer();
        this.failures = 0;
        this.setStatus('connected');
        return;
      }
      this.setStatus('disconnected');
      if (status === 'CLOSED') {
        this.startOverIn(Math.min(RETRY_MIN * 2 ** this.failures++, RETRY_MAX));
        return;
      }
      if (this.timer === null) this.startOverIn(STUCK_AFTER);
      // In case the token was the problem: the next attempt then has a new one.
      client.realtime.setAuth().catch(() => {});
    });
  }

  private leave() {
    this.run++;
    this.stopTimer();
    const { channel } = this;
    this.channel = null;
    // Removes it from the client at once, so that the same topic can be opened again.
    if (channel) this.options.client.removeChannel(channel).catch(() => {});
  }

  private startOverIn(delay: number) {
    this.stopTimer();
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      void this.join();
    }, delay);
  }

  private stopTimer() {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private setStatus(status: TransportStatus) {
    if (this.status === 'closed' || this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }
}
