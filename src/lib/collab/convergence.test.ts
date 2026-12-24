import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type Client, Room, textOf } from './test-room';

type Step =
  | { kind: 'insert'; who: number; at: number; length: number }
  | { kind: 'delete'; who: number; at: number; length: number }
  | { kind: 'offline' | 'online' | 'store-down' | 'store-up' | 'crash'; who: number };
type TimedStep = Step & { wait: number };

const who = fc.nat(2);
const wait = fc.oneof(fc.nat(120), fc.nat(3_000));
const at = fc.double({ min: 0, max: 1, noNaN: true });
const insert = fc.record({ kind: fc.constant('insert' as const), who, at, length: fc.integer({ min: 1, max: 4 }), wait });
const remove = fc.record({ kind: fc.constant('delete' as const), who, at, length: fc.integer({ min: 1, max: 3 }), wait });
const fault = (kind: 'offline' | 'online' | 'store-down' | 'store-up' | 'crash') =>
  fc.record({ kind: fc.constant(kind), who, wait });

const SEED_TEXT = 'ab';

/** Runs the steps and returns every character that must be in the final text. */
async function play(room: Room, steps: TimedStep[], lateAt: number) {
  const clients: Client[] = [room.join({ initialText: SEED_TEXT }), room.join({ initialText: SEED_TEXT })];
  const expected = new Set(SEED_TEXT);
  let nextChar = 0x4e00; // every inserted character is unique, so loss and duplication both show

  await room.clock.advance(100);
  for (const [i, step] of steps.entries()) {
    if (i === lateAt) clients.push(room.join({ initialText: SEED_TEXT }));
    const client = clients[step.who % clients.length];
    const { provider } = client;
    const { text } = provider;
    if (step.kind === 'insert' && provider.isReady) {
      const chars = Array.from({ length: step.length }, () => String.fromCharCode(nextChar++));
      text.insert(Math.floor(step.at * text.length), chars.join(''));
      chars.forEach((char) => expected.add(char));
    } else if (step.kind === 'delete' && provider.isReady && text.length) {
      const start = Math.floor(step.at * (text.length - 1));
      const count = Math.min(step.length, text.length - start);
      for (const char of text.toString().slice(start, start + count)) expected.delete(char);
      text.delete(start, count);
    } else if (step.kind === 'offline') client.transport.setOnline(false);
    else if (step.kind === 'online') client.transport.setOnline(true);
    else if (step.kind === 'store-down') client.store.mode = 'fail';
    else if (step.kind === 'store-up') client.store.mode = 'ok';
    else if (step.kind === 'crash') {
      room.crash(client);
      clients[clients.indexOf(client)] = room.join({ initialText: SEED_TEXT });
    }
    await room.clock.advance(step.wait);
  }
  if (clients.length < 3) clients.push(room.join({ initialText: SEED_TEXT }));
  return { clients, expected };
}

/** The store works again; broadcasts stay as bad as before. */
async function settle(room: Room, clients: Client[]) {
  clients.forEach(({ store, transport }) => {
    store.mode = 'ok';
    store.failRate = 0;
    transport.setOnline(true);
  });
  await room.clock.advance(90_000);
}

function expectConverged(room: Room, clients: Client[]) {
  const replay = room.server.replay();
  clients.forEach((client) => {
    expect(textOf(client)).toBe(replay);
    expect(client.provider.getStatus()).toMatchObject({ state: 'saved', unsaved: false });
  });
  expect(room.server.seedCount).toBe(1);
  return replay;
}

// About a second each, but far longer on a busy machine.
const SLOW = 60_000;

describe('convergence', () => {
  it('3 clients on a bad network end with the same text, which is what the store replays', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer(),
        fc.array(fc.oneof({ weight: 3, arbitrary: insert }, { weight: 1, arbitrary: remove }), { maxLength: 40 }),
        fc.nat(20),
        async (seed, steps, lateAt) => {
          const room = new Room({ seed, drop: 0.2, duplicate: 0.2, reorder: 0.2, failRate: 0.2 });
          const { clients, expected } = await play(room, steps, lateAt);
          await settle(room, clients);
          const replay = expectConverged(room, clients);
          // Nothing lost, nothing twice.
          expect([...replay].sort()).toEqual([...expected].sort());
        }
      ),
      { numRuns: 150, seed: 20261224 }
    );
  }, SLOW);

  it('still converges with clients going offline, crashing and losing the store', async () => {
    const step: fc.Arbitrary<TimedStep> = fc.oneof(
      { weight: 8, arbitrary: insert },
      { weight: 3, arbitrary: remove },
      ...(['offline', 'online', 'store-down', 'store-up', 'crash'] as const).map((kind) => ({
        weight: 1,
        arbitrary: fault(kind),
      }))
    );
    await fc.assert(
      fc.asyncProperty(fc.integer(), fc.array(step, { maxLength: 60 }), fc.nat(20), async (seed, steps, lateAt) => {
        const room = new Room({ seed, drop: 0.2, duplicate: 0.2, reorder: 0.2, failRate: 0.1 });
        const { clients, expected } = await play(room, steps, lateAt);
        await settle(room, clients);
        const replay = expectConverged(room, clients);
        expect(new Set(replay).size).toBe(replay.length);
        // A crash may lose what nobody else had seen yet, but only a crash may.
        if (!steps.some(({ kind }) => kind === 'crash')) expect([...replay].sort()).toEqual([...expected].sort());
      }),
      { numRuns: 150, seed: 20261224 }
    );
  }, SLOW);
});
