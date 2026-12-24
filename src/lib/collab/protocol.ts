// Wire format shared by all clients. Every byte that arrives here is untrusted.

import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';
import { TEXT_NAME } from './text';

export const COLLAB_EVENTS = {
  /** A Yjs update. */
  update: 'update',
  /** "This is what I have": whoever has more answers with an `update`. */
  sync: 'sync',
  /** "The store has at least this": whoever has less pulls from the store. */
  stored: 'stored',
  /** One client's cursor and name. */
  awareness: 'awareness',
} as const;
export type CollabEvent = (typeof COLLAB_EVENTS)[keyof typeof COLLAB_EVENTS];

const VERSION = 1;

/** Updates above this go through the store, because Supabase caps the size of a broadcast. */
export const MAX_BROADCAST_BYTES = 150_000;
const MAX_FRAME_BYTES = MAX_BROADCAST_BYTES + 1_000;

/** Every message names its generation: updates of two generations must never be merged. */
export function encodeFrame(generation: number, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, VERSION);
  encoding.writeVarUint(encoder, generation);
  encoding.writeUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

export function decodeFrame(bytes: Uint8Array): { generation: number; payload: Uint8Array } | null {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_FRAME_BYTES) return null;
    const decoder = decoding.createDecoder(bytes);
    if (decoding.readVarUint(decoder) !== VERSION) return null;
    return { generation: decoding.readVarUint(decoder), payload: decoding.readTailAsUint8Array(decoder) };
  } catch {
    return null;
  }
}

/**
 * Yjs applies an update while still parsing it, so bad bytes could leave a doc half-changed.
 * Check the whole update first, and accept only plain text in our one root: an embed or a
 * CR would count differently in Yjs and in Monaco and shift every later edit.
 */
export function isValidUpdate(update: Uint8Array): boolean {
  try {
    return Y.decodeUpdate(update).structs.every((struct) => {
      if (!(struct.length > 0)) return false;
      if (struct instanceof Y.GC || struct instanceof Y.Skip) return true;
      // An item next to one that its own author writes only later: Yjs crashes on that. If the
      // other one is by someone else, it waits for it.
      const { client, clock } = struct.id;
      const isAhead = (id: Y.ID | null) => id !== null && id.client === client && id.clock >= clock;
      if (isAhead(struct.origin) || isAhead(struct.rightOrigin)) return false;
      if (struct.parentSub !== null) return false;
      const parent = struct.parent as unknown;
      if (parent != null && parent !== TEXT_NAME) return false;
      if (struct.content instanceof Y.ContentDeleted) return true;
      return struct.content instanceof Y.ContentString && !struct.content.str.includes('\r');
    });
  } catch {
    return false;
  }
}

/**
 * A snapshot is a state vector plus the set of deletions. Plain state vectors would miss a
 * lost delete, because deleting does not advance them.
 */
export function encodeSnapshot(snapshot: Y.Snapshot, hello = false): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, hello ? 1 : 0);
  encoding.writeUint8Array(encoder, Y.encodeSnapshot(snapshot));
  return encoding.toUint8Array(encoder);
}

export function decodeSnapshot(payload: Uint8Array): { snapshot: Y.Snapshot; hello: boolean } | null {
  try {
    const decoder = decoding.createDecoder(payload);
    const hello = decoding.readVarUint(decoder) === 1;
    return { hello, snapshot: Y.decodeSnapshot(decoding.readTailAsUint8Array(decoder)) };
  } catch {
    return null;
  }
}

/** True if `a` contains everything in `b`. */
export function snapshotCovers(a: Y.Snapshot, b: Y.Snapshot): boolean {
  let covers = true;
  b.sv.forEach((clock, client) => {
    if ((a.sv.get(client) ?? 0) < clock) covers = false;
  });
  return covers && Y.equalDeleteSets(Y.mergeDeleteSets([a.ds]), Y.mergeDeleteSets([a.ds, b.ds]));
}
