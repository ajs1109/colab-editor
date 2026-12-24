// Who else is here. Peers describe themselves, so nothing they send is used as is.

import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { Awareness } from 'y-protocols/awareness';
import { TEXT_NAME } from './text';

export interface CollabUser {
  id: string;
  name: string;
}

/** JSON form of a Yjs relative position in our text. */
export interface RelativePositionJSON {
  tname: string | null;
  item: { client: number; clock: number } | null;
  assoc: number;
}

export interface PeerState {
  user: CollabUser;
  selection: { anchor: RelativePositionJSON; head: RelativePositionJSON } | null;
}

export interface Peer extends CollabUser {
  clientId: number;
  color: string;
  isSelf: boolean;
}

const MAX_AWARENESS_BYTES = 4_096;
const MAX_ID_LENGTH = 64;
const MAX_NAME_LENGTH = 40;

/** Derived locally so that a peer cannot put CSS into our page. */
export function colorForUser(userId: string) {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) hash = (hash * 31 + userId.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(hash) % 360}, 75%, 60%)`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isClock = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function parsePosition(value: unknown): RelativePositionJSON | null {
  if (!isRecord(value)) return null;
  const assoc = value.assoc === -1 ? -1 : 0;
  const { item } = value;
  if (isRecord(item)) {
    if (!isClock(item.client) || !isClock(item.clock)) return null;
    return { tname: null, item: { client: item.client, clock: item.clock }, assoc };
  }
  // Resolving a position creates the root type it names, so accept only ours.
  return value.tname === TEXT_NAME ? { tname: TEXT_NAME, item: null, assoc } : null;
}

export function parsePeerState(value: unknown): PeerState | null {
  if (!isRecord(value) || !isRecord(value.user)) return null;
  const { id, name } = value.user;
  if (typeof id !== 'string' || !id || id.length > MAX_ID_LENGTH || typeof name !== 'string') return null;
  const anchor = isRecord(value.selection) ? parsePosition(value.selection.anchor) : null;
  const head = isRecord(value.selection) ? parsePosition(value.selection.head) : null;
  return {
    user: { id, name: name.slice(0, MAX_NAME_LENGTH) },
    selection: anchor && head ? { anchor, head } : null,
  };
}

/**
 * Reads an awareness message and rebuilds it from checked fields, ready for
 * `applyAwarenessUpdate`. Clients only ever describe themselves, so one entry is allowed.
 */
export function parseAwarenessUpdate(
  payload: Uint8Array
): { clientId: number; state: PeerState | null; update: Uint8Array } | null {
  try {
    if (payload.length > MAX_AWARENESS_BYTES) return null;
    const decoder = decoding.createDecoder(payload);
    if (decoding.readVarUint(decoder) !== 1) return null;
    const clientId = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    const raw: unknown = JSON.parse(decoding.readVarString(decoder));
    const state = raw === null ? null : parsePeerState(raw);
    if (raw !== null && !state) return null;

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, clientId);
    encoding.writeVarUint(encoder, clock);
    encoding.writeVarString(encoder, JSON.stringify(state));
    return { clientId, state, update: encoding.toUint8Array(encoder) };
  } catch {
    return null;
  }
}

/** Everyone in the file, this client included, for avatars. One person may have several clients. */
export function listPeers(awareness: Awareness): Peer[] {
  const peers: Peer[] = [];
  awareness.getStates().forEach((value, clientId) => {
    const state = parsePeerState(value);
    if (state) {
      peers.push({ ...state.user, clientId, color: colorForUser(state.user.id), isSelf: clientId === awareness.clientID });
    }
  });
  return peers.sort((a, b) => a.clientId - b.clientId);
}
