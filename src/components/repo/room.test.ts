import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { joinRepository, LINGER_MS, readEditing, RETRY_DELAYS_MS, TRACK_INTERVAL_MS } from './room';

const ADA = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';

/** As much of supabase-js as room.ts uses. Like the real one, it has one channel per topic. */
function fakeClient() {
  const opened: any[] = [];
  let live: any[] = [];
  const client = {
    realtime: { setAuth: vi.fn(async () => {}), disconnect: vi.fn(async () => 'ok') },
    getChannels: () => live,
    channel: vi.fn((topic: string, params: unknown) => {
      if (live.some((channel) => channel.topic === topic)) throw new Error('topic is still in use');
      const handlers: Record<string, (message?: any) => void> = {};
      const channel = {
        topic, params, state: {} as Record<string, unknown[]>,
        on: (_type: string, { event }: { event: string }, handler: () => void) => ((handlers[event] = handler), channel),
        subscribe: (callback: (status: string) => void) => ((channel.status = callback), channel),
        status: (_status: string) => {},
        presenceState: () => channel.state,
        track: vi.fn(async (_payload: unknown) => 'ok'),
        untrack: vi.fn(async () => 'ok'),
        sync: (state: Record<string, unknown[]>) => { channel.state = state; handlers.sync(); },
        commit: (payload: unknown) => handlers['commit-created']({ payload }),
      };
      live.push(channel);
      opened.push(channel);
      return channel;
    }),
    removeChannel: vi.fn(async (channel: any) => {
      channel.status('CLOSED');
      await new Promise((resolve) => setTimeout(resolve, 10));
      live = live.filter((other) => other !== channel);
      return 'ok';
    }),
  };
  return { client: client as any, opened, last: () => opened[opened.length - 1] };
}

const settle = () => vi.advanceTimersByTimeAsync(20);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('joinRepository', () => {
  it('opens a private channel and passes on editing, commits and connections', async () => {
    const { client, last } = fakeClient();
    const on = { onEditing: vi.fn(), onCommit: vi.fn(), onConnected: vi.fn() };
    joinRepository(client, 'p', on);
    await settle();
    expect(last()).toMatchObject({ topic: 'repo:p', params: { config: { private: true } } });
    expect(client.realtime.setAuth).toHaveBeenCalled();
    last().status('SUBSCRIBED');
    expect(on.onConnected).toHaveBeenCalledOnce();

    last().sync({ x: [{ userId: BOB, path: 'a' }] });
    last().sync({ x: [{ userId: BOB, path: 'a' }], y: [{ userId: 1 }] });
    expect(on.onEditing.mock.calls).toEqual([[[{ userId: BOB, path: 'a' }]]]);

    const commit = { commitId: 'c', seq: 3 };
    last().commit(commit);
    last().commit({ seq: 'x' });
    expect(on.onCommit.mock.calls).toEqual([[commit]]);
  });

  it('shares one channel, keeps it from page to page, and then lets go', async () => {
    const { client, opened, last } = fakeClient();
    const first = joinRepository(client, 'p');
    const second = joinRepository(client, 'p');
    await settle();
    last().status('SUBSCRIBED');
    first.leave();
    second.leave();
    await vi.advanceTimersByTimeAsync(LINGER_MS / 2);
    const onConnected = vi.fn();
    const third = joinRepository(client, 'p', { onConnected });
    await vi.advanceTimersByTimeAsync(LINGER_MS * 2);
    expect(onConnected).toHaveBeenCalledOnce();
    expect(opened).toHaveLength(1);

    third.leave();
    await vi.advanceTimersByTimeAsync(LINGER_MS);
    expect(client.removeChannel).toHaveBeenCalledOnce();
    // The old channel is still closing.
    joinRepository(client, 'p');
    await settle();
    expect(opened).toHaveLength(2);
    expect(client.realtime.disconnect).toHaveBeenCalledOnce();
  });

  it('says what is being edited here, within the limit on presence calls', async () => {
    const { client, last } = fakeClient();
    const page = joinRepository(client, 'p');
    page.setEditing({ userId: ADA, path: 'a' });
    await settle();
    expect(last().track).not.toHaveBeenCalled();
    last().status('SUBSCRIBED');
    expect(last().track.mock.calls).toEqual([[{ userId: ADA, path: 'a' }]]);

    for (const path of ['b', 'c', 'd']) page.setEditing({ userId: ADA, path });
    expect(last().track).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(TRACK_INTERVAL_MS);
    expect(last().track.mock.calls.slice(1)).toEqual([[{ userId: ADA, path: 'd' }]]);

    page.setEditing(null);
    await vi.advanceTimersByTimeAsync(TRACK_INTERVAL_MS);
    expect(last().untrack).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(TRACK_INTERVAL_MS * 5);
    expect(last().track).toHaveBeenCalledTimes(2);
  });

  it('gives up after a few failures', async () => {
    const { client, opened, last } = fakeClient();
    joinRepository(client, 'p');
    for (const [i, delay] of [...RETRY_DELAYS_MS, 3_600_000].entries()) {
      await settle();
      expect(opened).toHaveLength(i + 1);
      last().status('CHANNEL_ERROR');
      last().status('CHANNEL_ERROR');
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect(opened).toHaveLength(RETRY_DELAYS_MS.length + 1);
    expect(client.realtime.disconnect).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
  });

  it('comes back after a lost connection, and announces the file again', async () => {
    const { client, opened, last } = fakeClient();
    const on = { onEditing: vi.fn(), onConnected: vi.fn() };
    joinRepository(client, 'p', on).setEditing({ userId: ADA, path: 'a' });
    await settle();
    last().status('SUBSCRIBED');
    last().sync({ x: [{ userId: ADA, path: 'a' }] });
    last().status('TIMED_OUT');
    expect(on.onEditing).toHaveBeenLastCalledWith([]);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] + 20);
    last().status('SUBSCRIBED');
    expect(opened).toHaveLength(2);
    expect(on.onConnected).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(TRACK_INTERVAL_MS);
    expect(last().track).toHaveBeenCalledOnce();
  });

  it('gives up its connection in the background, unless something is being edited', async () => {
    const listeners: Record<string, () => void> = {};
    const page = {
      visibilityState: 'visible',
      addEventListener: (name: string, listener: () => void) => (listeners[name] = listener),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', page);
    const turn = (state: string) => { page.visibilityState = state; listeners.visibilitychange(); };
    try {
      const { client, opened, last } = fakeClient();
      const member = joinRepository(client, 'p');
      await settle();
      last().status('SUBSCRIBED');
      turn('hidden');
      await vi.advanceTimersByTimeAsync(30_000);
      turn('visible');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(client.removeChannel).not.toHaveBeenCalled();
      turn('hidden');
      await vi.advanceTimersByTimeAsync(61_000);
      expect(client.removeChannel).toHaveBeenCalledOnce();
      turn('visible');
      await settle();
      expect(opened).toHaveLength(2);

      last().status('SUBSCRIBED');
      member.setEditing({ userId: ADA, path: 'a' });
      turn('hidden');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(client.removeChannel).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('readEditing takes only what is well-formed, once each', () => {
  expect(
    readEditing({
      a: [{ userId: ADA, path: 'x', name: 'Fake' }, { userId: ADA, path: 'x' }, { userId: ADA, path: 'y' }],
      b: [null, 'text', {}, { userId: 'ada', path: 'x' }, { userId: BOB }, { userId: BOB, path: '' }, { userId: BOB, path: ['x'] }],
      c: [{ userId: BOB, path: 'x'.repeat(2000) }],
    })
  ).toEqual([{ userId: ADA, path: 'x' }, { userId: ADA, path: 'y' }]);
  const many = Array.from({ length: 5000 }, (_, i) => ({ userId: ADA, path: `${i}` }));
  expect(readEditing({ a: many })).toHaveLength(200);
});
