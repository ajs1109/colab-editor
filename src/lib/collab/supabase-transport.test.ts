import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManualClock, flushMicrotasks } from './clock';
import type { RealtimeHost } from './supabase-topic';
import { SupabaseTransport, docTopic, sha256Hex } from './supabase-transport';

const PROJECT = '11111111-2222-3333-4444-555555555555';
const ME = 'aaaaaaaa-0000-0000-0000-000000000001';
const ADA = 'aaaaaaaa-0000-0000-0000-000000000002';

type Callback = (message: any) => void;

/** Behaves like realtime-js 2.121: a closed or removed channel is forgotten by the client. */
class FakeChannel {
  state = 'closed';
  sent: any[] = [];
  tracked: any[] = [];
  handlers: { type: string; event: string; callback: Callback }[] = [];
  presence: Record<string, unknown[]> = {};
  private callback: (status: string) => void = () => {};
  constructor(readonly topic: string, readonly params: any, private readonly client: FakeClient) {}
  on(type: string, { event }: { event: string }, callback: Callback) {
    this.handlers.push({ type, event, callback });
    return this;
  }
  subscribe(callback: (status: string) => void) {
    this.state = 'joining';
    this.callback = callback;
    return this;
  }
  report(status: 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED') {
    this.state = { SUBSCRIBED: 'joined', CHANNEL_ERROR: 'errored', TIMED_OUT: 'errored', CLOSED: 'closed' }[status];
    if (status === 'CLOSED') this.client.forget(this);
    this.callback(status);
  }
  receive(type: string, event: string, message: unknown) {
    this.handlers.filter((h) => h.type === type && h.event === event).forEach((h) => h.callback(message));
  }
  presenceState() {
    return this.presence;
  }
  async track(payload: unknown) {
    this.tracked.push(payload);
    return 'ok';
  }
  async send(message: unknown) {
    this.sent.push(message);
    return 'ok';
  }
}

class FakeClient {
  open: FakeChannel[] = [];
  all: FakeChannel[] = [];
  online = true;
  log: string[] = [];
  realtime = {
    setAuth: vi.fn(async () => void this.log.push('auth')),
    isConnected: () => this.online,
  };
  channel(topic: string, params: unknown) {
    this.log.push('channel');
    const existing = this.open.find((channel) => channel.topic === topic);
    if (existing) return existing;
    const channel = new FakeChannel(topic, params, this);
    this.open.push(channel);
    this.all.push(channel);
    return channel;
  }
  async removeChannel(channel: FakeChannel) {
    channel.report('CLOSED');
    return 'ok';
  }
  forget(channel: FakeChannel) {
    this.open = this.open.filter((other) => other !== channel);
  }
  get last() {
    return this.all[this.all.length - 1];
  }
}

function setup({ userId = ME as string | null } = {}) {
  const clock = new ManualClock();
  const client = new FakeClient();
  const open = () =>
    new SupabaseTransport({ client: client as unknown as RealtimeHost, projectId: PROJECT, path: 'src/ä.ts', userId, clock });
  return { clock, client, open };
}

afterEach(() => vi.restoreAllMocks());

describe('SupabaseTransport', () => {
  it('names the channel after the project and the hash of the path', () => {
    expect(sha256Hex('README.md')).toBe('b335630551682c19a781afebcf4d07bf978fb1f8ac04c6bf87428ed5106870f5');
    expect(docTopic(PROJECT.toUpperCase(), 'a')).toMatch(new RegExp(`^doc:${PROJECT}:[0-9a-f]{64}$`));
  });

  it('sets the token before joining a private channel, and is connected only once subscribed', async () => {
    const { client, open } = setup();
    const transport = open();
    expect(client.all).toHaveLength(0);
    await flushMicrotasks();
    expect(client.log).toEqual(['auth', 'channel']);
    expect(client.last.params).toEqual({ config: { private: true, broadcast: { self: false, ack: false } } });
    expect(transport.status).toBe('connecting');
    transport.send('update', new Uint8Array([1]));
    client.last.report('SUBSCRIBED');
    expect(transport.status).toBe('connected');
    expect(client.last.sent).toHaveLength(0);
  });

  it('sends and receives binary payloads, and ignores anything else', async () => {
    const { client, open } = setup();
    const transport = open();
    await flushMicrotasks();
    client.last.report('SUBSCRIBED');

    transport.send('update', new Uint8Array([9, 1, 2, 9]).subarray(1, 3));
    const [message] = client.last.sent;
    expect(message).toMatchObject({ type: 'broadcast', event: 'update' });
    expect(message.payload).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(message.payload)]).toEqual([1, 2]);

    const received: number[][] = [];
    const off = transport.on('update', (bytes) => received.push([...bytes]));
    client.last.receive('broadcast', 'update', { payload: new Uint8Array([3]).buffer });
    client.last.receive('broadcast', 'update', { payload: { evil: true } });
    client.last.receive('broadcast', 'update', {});
    off();
    client.last.receive('broadcast', 'update', { payload: new Uint8Array([4]).buffer });
    expect(received).toEqual([[3]]);
  });

  it('drops messages while the socket is down instead of sending them over HTTP', async () => {
    const { client, open } = setup();
    const transport = open();
    await flushMicrotasks();
    client.last.report('SUBSCRIBED');
    client.online = false;
    transport.send('update', new Uint8Array([1]));
    expect(client.last.sent).toHaveLength(0);
  });

  it.each(['CHANNEL_ERROR', 'TIMED_OUT'] as const)('after %s renews the token and lets supabase-js rejoin', async (status) => {
    const { client, clock, open } = setup();
    const transport = open();
    await flushMicrotasks();
    client.last.report('SUBSCRIBED');
    client.realtime.setAuth.mockClear();
    client.last.report(status);
    expect(transport.status).toBe('disconnected');
    expect(client.realtime.setAuth).toHaveBeenCalled();
    await clock.advance(10_000);
    client.last.report('SUBSCRIBED');
    expect(transport.status).toBe('connected');
    await clock.advance(60_000);
    expect(client.all).toHaveLength(1);
  });

  it('starts over if rejoining takes too long', async () => {
    const { client, clock, open } = setup();
    open();
    await flushMicrotasks();
    client.last.report('CHANNEL_ERROR');
    await clock.advance(31_000);
    expect(client.all).toHaveLength(2);
    expect(client.open).toHaveLength(1);
  });

  it('opens a new channel, more and more slowly, when the server closes it', async () => {
    const { client, clock, open } = setup();
    const transport = open();
    await flushMicrotasks();
    client.last.report('SUBSCRIBED');
    client.last.report('CLOSED');
    expect(transport.status).toBe('disconnected');
    await clock.advance(1_000);
    expect(client.all).toHaveLength(2);
    client.last.report('CLOSED');
    await clock.advance(1_000);
    expect(client.all).toHaveLength(2);
    await clock.advance(1_000);
    expect(client.all).toHaveLength(3);
    // A late event of a replaced channel means nothing.
    client.last.report('SUBSCRIBED');
    client.all[0].report('CHANNEL_ERROR');
    expect(transport.status).toBe('connected');
  });

  it('can be closed and opened again at once, as React strict mode does', async () => {
    const { client, clock, open } = setup();
    const first = open();
    first.close();
    const second = open();
    await flushMicrotasks();
    expect(client.all).toHaveLength(1);
    client.last.report('SUBSCRIBED');
    expect([first.status, second.status]).toEqual(['closed', 'connected']);

    second.close();
    const third = open();
    await flushMicrotasks();
    expect(client.all).toHaveLength(2);
    expect(client.open).toEqual([client.last]);
    client.last.report('SUBSCRIBED');
    expect(third.status).toBe('connected');
    third.close();
    await clock.advance(120_000);
    expect(client.all).toHaveLength(2);
    expect(clock.pendingTimers).toBe(0);
  });

  it('announces the user after each join, but not too often', async () => {
    const { client, clock, open } = setup();
    open();
    await flushMicrotasks();
    for (let i = 0; i < 8; i++) {
      client.last.report('SUBSCRIBED');
      await clock.advance(1_000);
      client.last.report('CHANNEL_ERROR');
    }
    client.last.report('SUBSCRIBED');
    await clock.advance(10_000);
    expect(client.last.tracked.length).toBeGreaterThan(1);
    expect(client.last.tracked.length).toBeLessThanOrEqual(3);
    expect(client.last.tracked[0]).toEqual({ id: ME });
  });

  it('does not announce signed-out visitors', async () => {
    const { client, clock, open } = setup({ userId: null });
    open();
    await flushMicrotasks();
    client.last.report('SUBSCRIBED');
    await clock.advance(10_000);
    expect(client.last.tracked).toEqual([]);
  });

  it('lists who is connected, keeping only what looks like a user id', async () => {
    const { client, open } = setup();
    const transport = open();
    const changes = vi.fn();
    transport.onViewers(changes);
    await flushMicrotasks();
    client.last.report('SUBSCRIBED');
    client.last.presence = { a: [{ id: ME }], b: [{ id: ADA }, { id: '<b>' }], c: [{ id: 7 }, {}, null as never] };
    client.last.receive('presence', 'sync', undefined);
    client.last.receive('presence', 'sync', undefined);
    expect(transport.viewers).toEqual([ME, ADA]);
    expect(changes).toHaveBeenCalledTimes(1);
    client.last.report('CHANNEL_ERROR');
    expect(transport.viewers).toEqual([]);
  });
});
