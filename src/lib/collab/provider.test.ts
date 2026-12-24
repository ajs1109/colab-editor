import * as fc from 'fast-check';
import * as encoding from 'lib0/encoding';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { listPeers } from './peers';
import { encodeFrame, isValidUpdate } from './protocol';
import { type StaleInfo, messageInterval } from './provider';
import { MemoryCollabServer, MemoryCollabStore, StaleGenerationError } from './store';
import { Room, textOf } from './test-room';
import { TEXT_NAME, createSeed } from './text';

const pushes = (store: MemoryCollabStore) => store.calls.filter((call) => call.method === 'push');

describe('loading', () => {
  it('two clients opening a fresh file at once end with one copy of the text', async () => {
    const room = new Room();
    const [a, b] = [room.join({ initialText: 'one\r\ntwo' }), room.join({ initialText: 'one\r\ntwo' })];
    await room.clock.advance(5_000);
    expect(textOf(a)).toBe('one\ntwo');
    expect(textOf(b)).toBe('one\ntwo');
    expect(room.server.replay()).toBe('one\ntwo');
    expect(room.server.seedCount).toBe(1);
  });

  it('seeds once even if the answer to the first attempt is lost', async () => {
    const room = new Room();
    const a = room.join({}, { mode: 'lose-answer' });
    await room.clock.advance(100);
    expect(a.provider.getStatus()).toMatchObject({ state: 'offline', unsaved: false });
    a.store.mode = 'ok';
    await room.clock.advance(5_000);
    expect(textOf(a)).toBe('seed');
    expect(room.server.seedCount).toBe(1);
  });

  it('loads an existing draft instead of the committed text', async () => {
    const room = new Room();
    room.server.reset(createSeed('draft'));
    const a = room.join();
    await room.clock.advance(100);
    expect(textOf(a)).toBe('draft');
  });

  it('gets an update that landed between loading and subscribing', async () => {
    const room = new Room();
    const a = room.join({}, { online: false });
    await room.clock.advance(100);
    expect(a.provider.isReady).toBe(true);
    // Someone edits and leaves for good; no peer is left to tell us.
    const b = room.join();
    await room.clock.advance(100);
    b.provider.text.insert(4, ' more');
    void b.provider.destroy();
    await room.clock.advance(100);
    expect(textOf(a)).toBe('seed');
    a.transport.setOnline(true);
    await room.clock.advance(200);
    expect(textOf(a)).toBe('seed more');
  });

  it('is not stopped by an entry that Yjs crashes on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const room = new Room();
    room.server.reset(createSeed('draft'));
    const id = (clock: number) => Y.createID(77, clock);
    const forge = (origin: Y.ID | null, rightOrigin: Y.ID | null) => {
      const item = new Y.Item(id(0), null, origin, null, rightOrigin, null, null, new Y.ContentString('x'));
      const encoder = new Y.UpdateEncoderV1();
      [1, 1, 77, 0].forEach((n) => encoding.writeVarUint(encoder.restEncoder, n));
      item.write(encoder, 0);
      encoding.writeVarUint(encoder.restEncoder, 0); // no deletions
      return encoder.toUint8Array();
    };
    for (const update of [forge(id(0), null), forge(id(5), null), forge(null, id(0)), forge(null, id(5))]) {
      expect(() => Y.applyUpdate(new Y.Doc(), update)).toThrow();
      expect(isValidUpdate(update)).toBe(false);
      room.server.push(1, update);
    }
    const a = room.join();
    await room.clock.advance(100);
    expect(textOf(a)).toBe('draft');
    a.provider.text.insert(0, 'my ');
    await room.clock.advance(5_000);
    expect(a.provider.getStatus()).toMatchObject({ state: 'saved', unsaved: false });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('skips a malformed log entry but refuses a damaged start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const room = new Room();
    room.server.reset(createSeed('draft'));
    room.server.push(1, new Uint8Array([9, 9, 9]));
    const a = room.join();
    await room.clock.advance(100);
    expect(textOf(a)).toBe('draft');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();

    room.server.reset(new Uint8Array([9, 9, 9]));
    const b = room.join();
    await room.clock.advance(100);
    expect(b.provider.isReady).toBe(false);
    expect(b.provider.getStatus().state).toBe('error');
  });
});

describe('saving', () => {
  it('batches: about 80 ms to peers, about 1.5 s to the store', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    const before = room.sentBy(a, 'update').length;
    'typing'.split('').forEach((char) => a.provider.text.insert(a.provider.text.length, char));
    expect(a.provider.getStatus()).toMatchObject({ state: 'saving', unsaved: true });
    await room.clock.advance(110);
    expect(textOf(b)).toBe('seedtyping');
    expect(room.sentBy(a, 'update').length - before).toBe(1);
    expect(pushes(a.store)).toHaveLength(0);
    await room.clock.advance(1_500);
    expect(pushes(a.store)).toHaveLength(1);
    expect(a.provider.getStatus()).toMatchObject({ state: 'saved', unsaved: false });
  });

  it('keeps edits through a failing store and retries with growing gaps', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'fail';
    a.provider.text.insert(0, 'kept ');
    await room.clock.advance(25_000);
    expect(a.provider.getStatus()).toMatchObject({ state: 'offline', unsaved: true });
    const times = pushes(a.store).map((call) => call.at);
    const gaps = times.slice(1).map((time, i) => time - times[i]);
    expect(gaps.length).toBeGreaterThanOrEqual(3);
    expect(gaps.length).toBeLessThan(7);
    expect(gaps[gaps.length - 1]).toBeGreaterThan(gaps[0] * 3);
    a.provider.text.insert(0, 'also ');
    a.store.mode = 'ok';
    await room.clock.advance(31_000);
    expect(room.server.replay()).toBe('also kept seed');
    expect(a.provider.getStatus()).toMatchObject({ state: 'saved', unsaved: false, error: null });
  });

  it('retries at once when the browser is back online', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'fail';
    a.provider.text.insert(0, 'x');
    await room.clock.advance(20_000);
    a.store.mode = 'ok';
    a.page.dispatchEvent(new Event('online'));
    await room.clock.advance(100);
    expect(room.server.replay()).toBe('xseed');
  });

  it('gives up on a request that never settles, and tries again', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'hang';
    a.provider.text.insert(0, 'x');
    await room.clock.advance(2_000);
    a.store.mode = 'ok';
    await room.clock.advance(25_000);
    expect(room.server.replay()).toBe('xseed');
  });

  it('a lost answer leads to a repeated push, not to repeated text', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'lose-answer';
    a.provider.text.insert(0, 'x');
    await room.clock.advance(1_600);
    a.store.mode = 'ok';
    await room.clock.advance(5_000);
    expect(room.server.pushCount).toBeGreaterThan(1);
    expect(room.server.replay()).toBe('xseed');
  });

  it('shows a refusal, does not hammer the store, and keeps the edits', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'reject';
    a.provider.text.insert(0, 'x');
    await room.clock.advance(20_000);
    a.provider.text.insert(0, 'y');
    await room.clock.advance(5_000);
    expect(pushes(a.store)).toHaveLength(1);
    expect(a.provider.getStatus()).toMatchObject({ state: 'error', unsaved: true, error: { message: 'not allowed' } });
    a.store.mode = 'ok';
    a.provider.retry();
    await room.clock.advance(100);
    expect(room.server.replay()).toBe('yxseed');
    expect(a.provider.getStatus().state).toBe('saved');
  });

  it('edits made offline reach peers and store after reconnecting', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    a.transport.setOnline(false);
    a.store.mode = 'fail';
    a.provider.text.insert(0, 'offline ');
    await room.clock.advance(60_000);
    expect(textOf(b)).toBe('seed');
    a.store.mode = 'ok';
    a.transport.setOnline(true);
    await room.clock.advance(200);
    expect(textOf(b)).toBe('offline seed');
    expect(room.server.replay()).toBe('offline seed');
  });

  it('on pagehide pushes everything at once, including what is in flight', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'hang';
    a.provider.text.insert(0, 'in flight ');
    await room.clock.advance(1_600);
    a.store.mode = 'ok';
    a.provider.text.insert(0, 'just typed, ');
    a.page.dispatchEvent(new Event('pagehide'));
    expect(pushes(a.store)[1]).toMatchObject({ keepalive: true, at: room.clock.now() });
    await room.clock.advance(100);
    expect(room.server.replay()).toBe('just typed, in flight seed');
  });

  it('stores an edit whose author vanished before storing it', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    a.provider.text.insert(0, 'orphan ');
    await room.clock.advance(110);
    room.crash(a);
    expect(room.server.replay()).toBe('seed');
    expect(b.provider.getStatus().unsaved).toBe(false);
    await room.clock.advance(15_000);
    expect(textOf(b)).toBe('orphan seed');
    expect(room.server.replay()).toBe('orphan seed');
  });

  it('stores what an edit builds on together with it', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    a.provider.text.insert(4, ' A');
    await room.clock.advance(110);
    room.crash(a);
    b.provider.text.insert(6, 'B');
    await room.clock.advance(1_600);
    expect(room.server.replay()).toBe('seed AB');
  });

  it('sends a big paste through the store and broadcasts only a notice', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(3_000);
    const big = 'x'.repeat(200_000);
    a.provider.text.insert(4, big);
    await room.clock.advance(2_500);
    expect(textOf(b)).toBe(`seed${big}`);
    expect(Math.max(...room.hub.sent.map((message) => message.bytes.length))).toBeLessThan(1_000);
    expect(pushes(b.store)).toHaveLength(0);
  });
});

describe('stale generation', () => {
  it('a push after a reset surfaces once, keeps the text and stops retrying', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    const events: StaleInfo[] = [];
    a.provider.on('stale', (info) => events.push(info));
    a.provider.text.insert(0, 'mine ');
    room.server.reset(createSeed('committed'));
    await room.clock.advance(120_000);
    expect(events).toEqual([{ generation: 2, text: 'mine seed', unsaved: true }]);
    expect(a.provider.getStatus()).toMatchObject({ state: 'stale', unsaved: true });
    expect(pushes(a.store)).toHaveLength(1);
    expect(room.clock.pendingTimers).toBe(0);
    expect(room.server.replay()).toBe('committed');
    expect(await a.provider.destroy()).toBe(false);
  });

  it('an idle client notices a reset, also one without a new draft', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join({ canWrite: false })];
    await room.clock.advance(1_000);
    room.server.reset();
    a.provider.checkStore();
    await room.clock.advance(31_000);
    expect(a.provider.getStatus().state).toBe('stale');
    expect(b.provider.getStatus().state).toBe('stale');
  });

  it('never mixes text of two generations', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(1_000);
    room.server.reset(createSeed('committed'));
    const b = room.join();
    await room.clock.advance(100);
    b.provider.text.insert(0, 'new ');
    a.provider.text.insert(0, 'old ');
    await room.clock.advance(5_000);
    expect(textOf(b)).toBe('new committed');
    expect(textOf(a)).toBe('old seed');
    expect(a.provider.getStatus().state).toBe('stale');
  });

  it('does not believe a peer that claims a newer generation', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    const liar = room.hub.connect();
    for (let i = 0; i < 500; i++) {
      liar.send('update', encodeFrame(99, new Uint8Array([0, 0])));
      await room.clock.advance(10);
    }
    expect(a.provider.getStatus().state).toBe('saved');
    expect(a.store.calls.length).toBeLessThan(8);
  });
});

describe('echoes and undo', () => {
  it('does not re-send what came from a peer or the store, and keeps it out of undo', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    const undo = new Y.UndoManager(b.provider.text, { trackedOrigins: new Set(['editor']) });
    await room.clock.advance(3_000);
    const quietBefore = room.sentBy(b, 'update').length;
    for (let i = 0; i < 20; i++) {
      a.provider.text.insert(0, 'x');
      await room.clock.advance(200);
    }
    await room.clock.advance(10_000);
    expect(textOf(b)).toBe(`${'x'.repeat(20)}seed`);
    expect(room.sentBy(b, 'update').length).toBe(quietBefore);
    expect(pushes(b.store)).toHaveLength(0);
    expect(undo.undoStack).toHaveLength(0);
  });

  it('an idle room stays quiet', async () => {
    const room = new Room();
    [room.join(), room.join(), room.join()].forEach(() => {});
    await room.clock.advance(10_000);
    const before = room.hub.sent.length;
    await room.clock.advance(60_000);
    // Per client and minute: 4 awareness renewals and 2 syncs, and no answers.
    expect(room.hub.sent.length - before).toBeLessThanOrEqual(3 * 7);
    expect(room.hub.sent.slice(before).filter((message) => message.event === 'update')).toEqual([]);
  });
});

describe('resync between peers', () => {
  it('recovers a lost insert and a lost delete without the store', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(3_000);
    a.store.mode = 'fail';
    b.store.mode = 'fail';
    room.hub.drop = 1;
    a.provider.text.insert(4, '!');
    a.provider.text.delete(0, 2);
    await room.clock.advance(500);
    room.hub.drop = 0;
    expect(textOf(b)).toBe('seed');
    await room.clock.advance(31_000);
    expect(textOf(b)).toBe('ed!');

    room.hub.drop = 1;
    a.provider.text.delete(0, 1); // changes no state vector
    await room.clock.advance(500);
    room.hub.drop = 0;
    a.page.dispatchEvent(new Event('focus'));
    b.page.dispatchEvent(new Event('focus'));
    await room.clock.advance(500);
    expect(textOf(b)).toBe('d!');
  });
});

describe('readers', () => {
  it('see the cursor of whoever starts the draft, although it moved before they had loaded it', async () => {
    const room = new Room();
    const transport = room.hub.connect();
    transport.send = () => {}; // the database doesn't let readers send, so they can't ask
    const reader = room.join({ canWrite: false, transport });
    await room.clock.advance(100);
    const writer = room.join();
    const { awareness } = writer.provider;
    const end = { type: null, tname: TEXT_NAME, item: null, assoc: 0 };
    writer.provider.on('ready', () => awareness.setLocalStateField('selection', { anchor: end, head: end }));
    await room.clock.advance(5_000);
    expect(reader.provider.isReady).toBe(true);
    expect(listPeers(reader.provider.awareness)).toHaveLength(2);
    expect(reader.provider.awareness.getStates().get(awareness.clientID)?.selection).toBeTruthy();
  });

  it('get to see a resting cursor as soon as they are noticed', async () => {
    const room = new Room();
    const viewers: { list: string[]; tell: () => void } = { list: [], tell: () => {} };
    const transport = Object.defineProperties(room.hub.connect(), {
      viewers: { get: () => viewers.list },
      onViewers: { value: (callback: () => void) => ((viewers.tell = callback), () => {}) },
    });
    const writer = room.join({ transport });
    await room.clock.advance(3_000);
    const sent = () => room.hub.sent.filter(({ event }) => event === 'awareness').length;
    const before = sent();
    viewers.list = ['reader'];
    viewers.tell();
    await room.clock.advance(300);
    expect(sent()).toBe(before + 1);
    viewers.list = [];
    viewers.tell();
    await room.clock.advance(300);
    expect(sent()).toBe(before + 1);
    expect(writer.provider.isReady).toBe(true);
  });

  it('follow along but never seed, push or send document updates', async () => {
    const room = new Room();
    const reader = room.join({ canWrite: false });
    await room.clock.advance(1_000);
    expect(reader.provider.getStatus().state).toBe('waiting');
    expect(room.server.seedCount).toBe(0);

    const ready = vi.fn();
    reader.provider.on('ready', ready);
    const writer = room.join();
    await room.clock.advance(4_000);
    expect(ready).toHaveBeenCalledOnce();
    writer.provider.text.insert(0, 'live ');
    await room.clock.advance(200);
    expect(textOf(reader)).toBe('live seed');

    reader.provider.text.insert(0, 'sneaky ');
    const late = room.join();
    await room.clock.advance(40_000);
    reader.page.dispatchEvent(new Event('pagehide'));
    await reader.provider.destroy();
    await room.clock.advance(1_000);
    expect(room.server.replay()).toBe('live seed');
    expect(textOf(late)).toBe('live seed');
    expect(room.sentBy(reader, 'update')).toEqual([]);
    expect(reader.store.calls.every((call) => call.method === 'open')).toBe(true);
  });
});

describe('awareness', () => {
  it('shares names, throttles, and removes a peer that leaves or vanishes', async () => {
    const room = new Room();
    const [a, b, c] = [room.join(), room.join(), room.join()];
    await room.clock.advance(1_000);
    expect(listPeers(a.provider.awareness).map((peer) => peer.name).sort()).toEqual(['user-1', 'user-2', 'user-3']);

    const before = room.sentBy(b, 'awareness').length;
    for (let i = 0; i < 100; i++) {
      b.provider.awareness.setLocalStateField('selection', null);
      await room.clock.advance(10);
    }
    expect(room.sentBy(b, 'awareness').length - before).toBeLessThanOrEqual(9);

    void b.provider.destroy();
    await room.clock.advance(50);
    expect(listPeers(a.provider.awareness)).toHaveLength(2);
    room.crash(c);
    await room.clock.advance(30_000);
    expect(listPeers(a.provider.awareness)).toHaveLength(2);
    await room.clock.advance(11_000);
    expect(listPeers(a.provider.awareness)).toHaveLength(1);
  });

  it('takes only well-formed, small states, and never one about ourselves', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(1_000);
    const evil = room.hub.connect();
    const say = (clientId: number, state: unknown, clock = 1) => {
      const json = new TextEncoder().encode(typeof state === 'string' ? state : JSON.stringify(state));
      const varUint = (n: number) => {
        const bytes = [];
        for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) | 128);
        return [...bytes, n];
      };
      const payload = [1, ...varUint(clientId), ...varUint(clock), ...varUint(json.length), ...json];
      evil.send('awareness', encodeFrame(1, new Uint8Array(payload)));
    };
    const user = { id: 'u', name: 'N'.repeat(500) };
    say(1, 'not json');
    say(2, { user: { id: 5, name: 'x' } });
    say(3, { user: { id: 'u', name: 'x'.repeat(5_000) } });
    say(4, [1, 2]);
    say(a.provider.awareness.clientID, { user: { id: 'u', name: 'hijacked' } }, 1_000);
    say(5, { user, color: 'red', selection: { anchor: { tname: 'other' }, head: 3 } });
    await room.clock.advance(100);
    const states = a.provider.awareness.getStates();
    expect([...states.keys()].filter((id) => id !== a.provider.awareness.clientID)).toEqual([5]);
    expect(states.get(5)).toEqual({ user: { id: 'u', name: 'N'.repeat(40) }, selection: null });
    expect(a.provider.awareness.getLocalState()?.user.name).toBe('user-1');
    for (let id = 10; id < 400; id++) say(id, { user });
    await room.clock.advance(100);
    expect(states.size).toBeLessThanOrEqual(100);
  });
});

describe('untrusted bytes', () => {
  it('rejects updates that are not plain text in our root', () => {
    const update = (change: (doc: Y.Doc) => void) => {
      const doc = new Y.Doc();
      change(doc);
      return Y.encodeStateAsUpdate(doc);
    };
    expect(isValidUpdate(update((doc) => doc.getText(TEXT_NAME).insert(0, 'fine 😀')))).toBe(true);
    expect(isValidUpdate(update((doc) => doc.getText('other').insert(0, 'x')))).toBe(false);
    expect(isValidUpdate(update((doc) => doc.getText(TEXT_NAME).insertEmbed(0, { image: 1 })))).toBe(false);
    expect(isValidUpdate(update((doc) => doc.getText(TEXT_NAME).insert(0, 'a\r\nb')))).toBe(false);
    expect(isValidUpdate(update((doc) => doc.getMap(TEXT_NAME).set('k', 'v')))).toBe(false);
  });

  it('survives garbage on every event (property)', async () => {
    const event = fc.constantFrom('update', 'sync', 'stored', 'awareness');
    const bytes = fc.uint8Array({ maxLength: 60 });
    const errors = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(event, bytes, fc.nat(2)), { maxLength: 30 }), async (messages) => {
        const room = new Room();
        const [a, b] = [room.join(), room.join()];
        await room.clock.advance(1_000);
        const evil = room.hub.connect();
        const real = Y.encodeStateAsUpdate(a.provider.doc);
        for (const [name, noise, kind] of messages) {
          // Pure noise, noise in a valid frame, or a real update cut short.
          const payload = kind === 2 ? real.slice(0, noise.length) : noise;
          evil.send(name, kind === 0 ? noise : encodeFrame(1, payload));
        }
        await room.clock.advance(1_000);
        a.provider.text.insert(0, 'alive ');
        await room.clock.advance(5_000);
        expect(textOf(b)).toContain('alive ');
        expect(textOf(b)).toBe(textOf(a));
      }),
      { numRuns: 100, seed: 15 }
    );
    errors.mockRestore();
  });
});

describe('compaction', () => {
  it('shortens a long log without losing anything', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(100);
    for (let i = 0; i < 230; i++) {
      (i % 2 ? a : b).provider.text.insert(0, String(i % 10));
      await room.clock.advance(1_600);
    }
    await room.clock.advance(10_000);
    expect(room.server.logLength).toBeLessThan(100);
    expect(room.server.replay()).toBe(textOf(a));
    expect(room.server.replay()).toHaveLength(234);
    const late = room.join();
    await room.clock.advance(100);
    expect(textOf(late)).toBe(textOf(a));
  });

  it('keeps an entry pushed while the compaction is under way', () => {
    const server = new MemoryCollabServer();
    server.open(createSeed('seed'));
    const doc = new Y.Doc();
    const pull = () => {
      const state = server.open(null)!;
      Y.applyUpdate(doc, state.snapshot!);
      state.updates.forEach((update) => Y.applyUpdate(doc, update));
      return { snapshot: Y.encodeStateAsUpdate(doc), seq: state.seq };
    };
    const append = (char: string) => {
      const peer = new Y.Doc();
      const state = server.open(null)!;
      [state.snapshot!, ...state.updates].forEach((update) => Y.applyUpdate(peer, update));
      const before = Y.encodeStateVector(peer);
      peer.getText(TEXT_NAME).insert(peer.getText(TEXT_NAME).length, char);
      server.push(1, Y.encodeStateAsUpdate(peer, before));
    };
    append('1');
    const early = pull();
    append('2');
    const later = pull();
    append('3');
    server.compact(1, later.snapshot, later.seq);
    expect(server.replay()).toBe('seed123');
    expect(server.logLength).toBe(1);
    server.compact(1, early.snapshot, early.seq); // arrives late: must be ignored
    expect(server.replay()).toBe('seed123');
    expect(() => server.compact(2, later.snapshot, later.seq)).toThrow(StaleGenerationError);
  });

  it('a client compacting never drops a concurrent push', async () => {
    const room = new Room();
    room.server.reset(createSeed('seed'));
    const typist = room.join();
    await room.clock.advance(100);
    for (let i = 0; i < 201; i++) room.server.push(1, Y.encodeStateAsUpdate(typist.provider.doc));
    const joiner = room.join();
    while (!joiner.store.calls.some((call) => call.method === 'compact')) await room.clock.advance(1);
    // The compaction is on its way. This push gets there first.
    typist.transport.setOnline(false);
    const before = Y.encodeStateVector(typist.provider.doc);
    typist.provider.text.insert(0, 'typed ');
    room.server.push(1, Y.encodeStateAsUpdate(typist.provider.doc, before));
    await room.clock.advance(100);
    expect(room.server.logLength).toBe(1);
    expect(room.server.replay()).toBe('typed seed');
  });
});

describe('destroy', () => {
  it('flushes, frees everything, and can be called twice', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    void b.provider.destroy();
    a.provider.text.insert(0, 'last words ');
    const remove = vi.spyOn(a.page, 'removeEventListener');
    const done = a.provider.destroy();
    expect(a.provider.destroy()).toBe(done);
    expect(a.transport.listenerCount).toBe(0);
    expect(a.transport.status).toBe('closed');
    expect(remove).toHaveBeenCalledTimes(5);
    expect(a.provider.getStatus().state).toBe('closed');
    await room.clock.advance(100);
    expect(await done).toBe(true);
    expect(room.server.replay()).toBe('last words seed');
    expect(room.clock.pendingTimers).toBe(0);
    a.page.dispatchEvent(new Event('focus'));
    a.provider.retry();
    a.provider.checkStore();
    expect(room.clock.pendingTimers).toBe(0);
  });

  it('says so when the last edits could not be stored', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.store.mode = 'fail';
    a.provider.text.insert(0, 'x');
    const done = a.provider.destroy();
    await room.clock.advance(100);
    expect(await done).toBe(false);
  });

  it('survives React strict mode: mount, unmount, mount', async () => {
    const room = new Room();
    const first = room.join();
    void first.provider.destroy();
    const second = room.join();
    await room.clock.advance(1_000);
    expect(textOf(second)).toBe('seed');
    expect(room.server.seedCount).toBe(1);
    expect(listPeers(second.provider.awareness)).toHaveLength(1);
    void second.provider.destroy();
    await room.clock.advance(1_000);
    expect(room.clock.pendingTimers).toBe(0);
  });

  it('comes back after the browser restores a hidden page', async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    a.page.dispatchEvent(new Event('pagehide'));
    await room.clock.advance(100);
    expect(listPeers(b.provider.awareness)).toHaveLength(1);
    a.page.dispatchEvent(new Event('pageshow'));
    await room.clock.advance(200);
    expect(listPeers(b.provider.awareness)).toHaveLength(2);
  });
});

it('saves again after a peer stored the edit that this client failed to store for them', async () => {
  const room = new Room({ seed: 3 });
  const a = room.join({ initialText: 'ab' });
  const b = room.join({ initialText: 'xy' });
  await room.clock.advance(2000);
  a.store.mode = b.store.mode = 'fail';
  a.provider.text.insert(0, '1');
  // b tries to store a's edit, and fails.
  while (!b.store.calls.some((call) => call.method === 'push')) await room.clock.advance(100);
  await room.clock.advance(200);
  a.store.mode = b.store.mode = 'ok';
  a.provider.retry(); // a stores it first and says so
  await room.clock.advance(5000);
  b.provider.text.insert(0, '2');
  await room.clock.advance(5000);
  expect(b.provider.getStatus()).toMatchObject({ state: 'saved', unsaved: false });
  expect(room.server.replay()).toBe(textOf(b));
});

describe('saying what a commit contains', () => {
  /** The text that log entries up to `seq` give. */
  const upTo = (room: Room, seq: number) => {
    const { snapshot, updates } = room.server.open(null)!;
    const doc = new Y.Doc();
    Y.applyUpdate(doc, snapshot!);
    updates.slice(0, seq).forEach((update) => Y.applyUpdate(doc, update));
    return doc.getText(TEXT_NAME).toString();
  };

  it('has no cursor before it is loaded or after it ended', async () => {
    const room = new Room();
    const a = room.join();
    expect(a.provider.cursor).toBeNull();
    await room.clock.advance(100);
    expect(a.provider.cursor).toEqual({ generation: 1, seq: 0 });
    room.server.reset(createSeed('new'));
    a.provider.checkStore();
    await room.clock.advance(100);
    expect(a.provider.getStatus().state).toBe('stale');
    expect(a.provider.cursor).toBeNull();
  });

  it("does not claim a peer's edits that it has not seen", async () => {
    const room = new Room();
    const [a, b] = [room.join(), room.join()];
    await room.clock.advance(1_000);
    a.transport.setOnline(false);
    b.provider.text.insert(0, 'B');
    await room.clock.advance(2_000);
    a.provider.text.insert(4, 'A');
    await room.clock.advance(1_600);
    // The last push result was 2, but entry 1 is unknown here.
    expect(room.server.open(null)!.seq).toBe(2);
    expect(textOf(a)).toBe('seedA');
    expect(a.provider.cursor!.seq).toBe(0);

    const flushed = a.provider.flush();
    await room.clock.advance(200);
    expect(await flushed).toBe(true);
    expect(textOf(a)).toBe('BseedA');
    expect(a.provider.cursor!.seq).toBe(2);
  });

  it('flush() stores pending edits first, also while a push is under way', async () => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.provider.text.insert(0, '1');
    await room.clock.advance(1_510); // the push has just started
    a.provider.text.insert(0, '2');
    const flushed = a.provider.flush();
    await room.clock.advance(500);
    expect(await flushed).toBe(true);
    expect(a.provider.getStatus()).toMatchObject({ state: 'saved', unsaved: false });
    expect(room.server.replay()).toBe('21seed');
    expect(a.provider.cursor!.seq).toBe(room.server.open(null)!.seq);
  });

  it.each(['fail', 'reject'] as const)('flush() reports a store that would %s, and works later', async (mode) => {
    const room = new Room();
    const a = room.join();
    await room.clock.advance(100);
    a.provider.text.insert(0, 'x');
    a.store.mode = mode;
    const failed = a.provider.flush();
    await room.clock.advance(200);
    expect(await failed).toBe(false);
    a.store.mode = 'ok';
    const flushed = a.provider.flush();
    await room.clock.advance(200);
    expect(await flushed).toBe(true);
    expect(room.server.replay()).toBe('xseed');
  });

  it('flush() reports a draft that has ended, with or without edits', async () => {
    for (const edit of [true, false]) {
      const room = new Room();
      const a = room.join();
      await room.clock.advance(100);
      if (edit) a.provider.text.insert(0, 'x');
      room.server.reset(createSeed('new'));
      const flushed = a.provider.flush();
      await room.clock.advance(200);
      expect(await flushed).toBe(false);
      expect(a.provider.getStatus().state).toBe('stale');
    }
  });

  it('the text always contains the log up to the cursor', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer(),
        fc.array(fc.tuple(fc.nat(2), fc.integer({ min: 0, max: 1_800 })), { minLength: 5, maxLength: 25 }),
        async (seed, steps) => {
          const room = new Room({ seed, drop: 0.4, reorder: 0.3, failRate: 0.2 });
          const clients = [room.join(), room.join(), room.join()];
          // With failures, loading can take any number of attempts.
          while (!clients.every(({ provider }) => provider.isReady)) await room.clock.advance(1_000);
          for (const [index, [who, pause]] of steps.entries()) {
            // Only insertions of unique words, so that containing them can be checked.
            clients[who].provider.text.insert(0, `<${index}>`);
            await room.clock.advance(pause);
            for (const client of clients) {
              const words = upTo(room, client.provider.cursor!.seq).match(/<\d+>/g) ?? [];
              words.forEach((word) => expect(textOf(client)).toContain(word));
            }
          }
        }
      ),
      { numRuns: 25 }
    );
  });
});

describe('message rate', () => {
  it('stays near 80 deliveries a second however many people type at once', () => {
    expect(messageInterval(1, 80)).toBe(80);
    expect(messageInterval(2, 80)).toBe(80);
    for (const clients of [3, 4, 5, 8]) {
      const perSecond = ((1_000 / messageInterval(clients, 80)) * clients) * clients;
      expect(perSecond).toBeLessThanOrEqual(80);
    }
    expect(messageInterval(50, 80)).toBe(1_000);
  });
});
