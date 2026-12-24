// Supabase Realtime, as far as supabase-js uses it: broadcast (JSON and binary), presence,
// private channels and messages sent by the database. Protocol: node_modules/@supabase/
// realtime-js/src/lib/serializer.ts and phoenix's channel protocol, versions 1.0.0 and 2.0.0.
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { verify } from './jwt.mjs';
import { PgClient, actAs } from './pg.mjs';

const TOPIC_PREFIX = 'realtime:';
const KIND_PUSH = 3;
const KIND_BROADCAST = 4;
const BINARY = 0;
const JSON_TEXT = 1;

// Wire format -----------------------------------------------------------------------

/** @returns {{ joinRef, ref, topic, event, payload }} with payload.payload a Buffer if it was binary */
export function decodeMessage(data, isBinary, vsn) {
  if (!isBinary) {
    const message = JSON.parse(data.toString('utf8'));
    if (vsn === '1.0.0') return { joinRef: message.join_ref, ...message };
    const [joinRef, ref, topic, event, payload] = message;
    return { joinRef, ref, topic, event, payload };
  }
  if (data[0] !== KIND_PUSH) throw new Error(`unknown binary message kind ${data[0]}`);
  const sizes = [...data.subarray(1, 6)];
  let at = 7;
  const [joinRef, ref, topic, event, metadata] = sizes.map((size) => data.toString('utf8', at, (at += size)));
  const body = data.subarray(at);
  return {
    joinRef: joinRef || null,
    ref: ref || null,
    topic,
    event: 'broadcast',
    payload: {
      ...(metadata ? JSON.parse(metadata) : {}),
      type: 'broadcast',
      event,
      payload: data[6] === JSON_TEXT ? JSON.parse(body.toString('utf8')) : body,
    },
  };
}

export function encodeMessage({ joinRef = null, ref = null, topic, event, payload }, vsn) {
  return vsn === '1.0.0'
    ? JSON.stringify({ join_ref: joinRef, ref, topic, event, payload })
    : JSON.stringify([joinRef, ref, topic, event, payload]);
}

/** A broadcast for one client, or null if its protocol version can't carry it. */
export function encodeBroadcast(topic, event, payload, vsn) {
  const isBinary = Buffer.isBuffer(payload);
  if (vsn === '1.0.0') {
    return isBinary ? null : encodeMessage({ topic, event: 'broadcast', payload: { type: 'broadcast', event, payload } }, vsn);
  }
  const names = [Buffer.from(topic), Buffer.from(event)];
  const body = isBinary ? payload : Buffer.from(JSON.stringify(payload ?? {}));
  return Buffer.concat([
    Buffer.from([KIND_BROADCAST, names[0].length, names[1].length, 0, isBinary ? BINARY : JSON_TEXT]),
    ...names,
    body,
  ]);
}

// Policies --------------------------------------------------------------------------
// Like Supabase: try to read, or to insert, a message on the topic as the user, inside a
// transaction that is always rolled back.

const settingsFor = (topic) => ({ 'realtime.topic': topic, 'request.headers': '{}' });

export async function probeRead(pool, topic, claims) {
  const ids = { broadcast: randomUUID(), presence: randomUUID() };
  const rows = await pool.transaction(async (client) => {
    await client.query(
      `insert into realtime.messages (id, topic, extension, private)
       values ($1, $3, 'broadcast', true), ($2, $3, 'presence', true)`,
      [ids.broadcast, ids.presence, topic]
    );
    await actAs(client, claims, settingsFor(topic));
    return client.query('select extension from realtime.messages where id in ($1, $2)', [ids.broadcast, ids.presence]);
  }, { rollback: true });
  const readable = rows.map((row) => row.extension);
  return { broadcast: readable.includes('broadcast'), presence: readable.includes('presence') };
}

export async function probeWrite(pool, topic, claims, extension) {
  try {
    await pool.transaction(async (client) => {
      await actAs(client, claims, settingsFor(topic));
      await client.query('insert into realtime.messages (topic, extension, private) values ($1, $2, true)', [topic, extension]);
    }, { rollback: true });
    return true;
  } catch (error) {
    if (error.code === '42501') return false; // insufficient_privilege: refused by the policies
    throw error;
  }
}

// Faults ----------------------------------------------------------------------------

/** Rules for tests, by topic ('*' for every topic). They affect broadcasts to clients only. */
export class Faults {
  #rules = new Map();

  set({ topic = '*', delayMs = 0, jitterMs = 0, drop = 0, seed = 1 }) {
    this.#rules.set(topic, { delayMs, jitterMs, drop, state: seed >>> 0 });
  }

  clear(topic) {
    if (topic) this.#rules.delete(topic);
    else this.#rules.clear();
  }

  /** @returns {number|null} ms to wait before delivering, or null to drop the message */
  next(topic) {
    const rule = this.#rules.get(topic) ?? this.#rules.get('*');
    if (!rule) return 0;
    const random = () => {
      // mulberry32: the same seed always gives the same run
      let t = (rule.state = (rule.state + 0x6d2b79f5) >>> 0);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
    if (random() < rule.drop) return null;
    return rule.delayMs + random() * rule.jitterMs;
  }
}

// Server ----------------------------------------------------------------------------

export class RealtimeServer {
  constructor({ db, pool, jwtSecret, maxBytes = 256 * 1024, log = () => {} }) {
    Object.assign(this, { db, pool, jwtSecret, maxBytes, log });
    this.faults = new Faults();
    this.connections = new Set();
    /** `private:topic` or `public:topic` -> { members: Set, presence: Map<key, Map<member, meta>> } */
    this.rooms = new Map();
    this.presenceRef = 0;
    this.accepting = true;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  }

  /** Delivers what realtime.send() stored, once its transaction has committed. */
  async listen() {
    let queue = Promise.resolve();
    this.listener = await PgClient.connect({
      ...this.db,
      onNotify: (_channel, id) => {
        queue = queue.then(() => this.#deliverStored(id)).catch((error) => this.log(`realtime.send: ${error.message}`));
      },
    });
    await this.listener.query('listen local_stack_realtime');
  }

  async #deliverStored(id) {
    const [row] = await this.pool.query('select topic, event, payload, private from realtime.messages where id = $1', [id]);
    if (row) this.#broadcast(row.private, row.topic, row.event, row.payload);
  }

  close() {
    this.listener?.end();
    this.disconnect();
    this.wss.close();
  }

  handleUpgrade(request, socket, head, url) {
    let claims;
    try {
      claims = verify(url.searchParams.get('apikey'), this.jwtSecret);
    } catch {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
      return;
    }
    if (!this.accepting) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\n\r\n');
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => {
      const vsn = url.searchParams.get('vsn') === '2.0.0' ? '2.0.0' : '1.0.0';
      this.#accept({ ws, vsn, claims, members: new Map(), work: Promise.resolve() });
    });
  }

  /** Drops connections as a network failure would. Clients reconnect by themselves. */
  disconnect(topic) {
    for (const connection of this.connections) {
      if (!topic || connection.members.has(topic)) connection.ws.terminate();
    }
  }

  #accept(connection) {
    this.connections.add(connection);
    connection.ws.on('message', (data, isBinary) => {
      // One at a time and in order, although some need the database.
      connection.work = connection.work
        .then(() => this.#handle(connection, decodeMessage(data, isBinary, connection.vsn), data.length))
        .catch((error) => this.log(`realtime: ${error.stack}`));
    });
    connection.ws.on('error', () => {});
    connection.ws.on('close', () => {
      this.connections.delete(connection);
      connection.work = connection.work.then(() => {
        for (const member of [...connection.members.values()]) this.#remove(member);
      });
    });
  }

  #send(connection, message) {
    if (connection.ws.readyState === 1) connection.ws.send(encodeMessage(message, connection.vsn));
  }

  async #handle(connection, message, size) {
    const { ref, topic, event, payload } = message;
    const reply = (status, response = {}) =>
      this.#send(connection, { ...message, event: 'phx_reply', payload: { status, response } });

    if (topic === 'phoenix') return reply('ok'); // heartbeat
    if (!topic?.startsWith(TOPIC_PREFIX) || topic === TOPIC_PREFIX) return reply('error', { reason: 'unmatched topic' });
    const name = topic.slice(TOPIC_PREFIX.length);

    if (event === 'phx_join') return this.#join(connection, message, name, reply);
    const member = connection.members.get(name);
    if (!member) return reply('error', { reason: 'unmatched topic' });

    switch (event) {
      case 'phx_leave':
        this.#remove(member);
        reply('ok');
        this.#send(connection, { joinRef: member.joinRef, ref: member.joinRef, topic, event: 'phx_close', payload: {} });
        return;
      case 'access_token':
        return this.#refreshToken(member, payload?.access_token);
      case 'broadcast': {
        if (size > this.maxBytes) {
          this.log(`realtime: dropped a broadcast of ${size} bytes on ${name}`);
          return member.ack ? reply('error', { reason: 'Payload size exceeds tenant limit' }) : undefined;
        }
        // Supabase stays silent when a policy refuses the message; `ack` then times out.
        if (!(await this.#mayWrite(member, 'broadcast'))) return;
        this.#broadcast(member.private, name, payload.event, payload.payload, member);
        return member.ack ? reply('ok') : undefined;
      }
      case 'presence': {
        const action = String(payload?.event).toLowerCase();
        if (action === 'untrack') this.#untrack(member);
        else if (action !== 'track') return reply('error', { reason: `unknown presence event ${action}` });
        else if (!(await this.#mayWrite(member, 'presence'))) {
          return reply('error', { reason: `You do not have permissions to write presence on this Channel topic: ${name}` });
        } else this.#track(member, payload.payload ?? {});
        return reply('ok');
      }
      default:
        this.log(`realtime: ignored event ${event} (ref ${ref})`);
    }
  }

  async #join(connection, { joinRef, topic, payload }, name, reply) {
    const config = payload?.config ?? {};
    const token = payload?.access_token;
    let claims = connection.claims;
    try {
      if (token) claims = verify(token, this.jwtSecret);
    } catch (error) {
      return reply('error', { reason: error.message });
    }
    if (config.postgres_changes?.length) {
      return reply('error', { reason: 'postgres_changes is not supported by the local stack' });
    }

    const member = {
      connection, name, topic, joinRef, claims, token,
      private: !!config.private,
      ack: !!config.broadcast?.ack,
      self: !!config.broadcast?.self,
      presenceEnabled: !!config.presence?.enabled,
      presenceKey: config.presence?.key || randomUUID(),
      read: { broadcast: true, presence: true },
      write: {}, // filled when first needed, and forgotten when the token changes
    };
    if (member.private) {
      try {
        member.read = await probeRead(this.pool, name, claims);
      } catch (error) {
        // A policy that fails (say, on a bad cast) is a bug in the policy: make it easy to see.
        this.log(`realtime: policies on realtime.messages failed for "${name}": ${error.message}`);
        return reply('error', { reason: `Policy error: ${error.message}` });
      }
      if (!member.read.broadcast) {
        return reply('error', { reason: `Unauthorized: You do not have permissions to read from this Channel topic: ${name}` });
      }
    }

    const previous = connection.members.get(name);
    if (previous) this.#remove(previous);
    if (!this.connections.has(connection)) return; // went away meanwhile
    connection.members.set(name, member);
    this.#room(member).members.add(member);
    this.#armExpiry(member);
    reply('ok', { postgres_changes: [] });
    if (this.#seesPresence(member)) this.#sendPresenceState(member);
  }

  #roomKey = (isPrivate, name) => `${isPrivate ? 'private' : 'public'}:${name}`;

  #room(member) {
    const key = this.#roomKey(member.private, member.name);
    let room = this.rooms.get(key);
    if (!room) this.rooms.set(key, (room = { members: new Set(), presence: new Map() }));
    return room;
  }

  #remove(member) {
    clearTimeout(member.expiry);
    const room = this.#room(member);
    room.members.delete(member);
    if (member.connection.members.get(member.name) === member) member.connection.members.delete(member.name);
    this.#untrack(member);
    if (!room.members.size) this.rooms.delete(this.#roomKey(member.private, member.name));
  }

  /** Ends the subscription from our side; the client doesn't try again. */
  #shutDown(member, reason) {
    this.#remove(member);
    const { connection, topic, joinRef, name } = member;
    this.#send(connection, {
      joinRef, topic, event: 'system',
      payload: { extension: 'system', status: 'error', message: reason, channel: name },
    });
    this.#send(connection, { joinRef, ref: joinRef, topic, event: 'phx_close', payload: {} });
  }

  #armExpiry(member) {
    clearTimeout(member.expiry);
    if (!member.claims.exp) return;
    const ms = member.claims.exp * 1000 - Date.now();
    if (ms > 2 ** 31 - 1) return;
    member.expiry = setTimeout(() => this.#shutDown(member, 'Token has expired 0 seconds ago'), ms);
    member.expiry.unref();
  }

  async #refreshToken(member, token) {
    if (!token || token === member.token) return;
    try {
      const claims = verify(token, this.jwtSecret);
      Object.assign(member, { token, claims, write: {} });
      if (member.private) member.read = await probeRead(this.pool, member.name, claims);
    } catch (error) {
      return this.#shutDown(member, error.message);
    }
    if (!member.read.broadcast) {
      return this.#shutDown(member, `You do not have permissions to read from this Channel topic: ${member.name}`);
    }
    this.#armExpiry(member);
  }

  async #mayWrite(member, extension) {
    if (!member.private) return true;
    try {
      return (member.write[extension] ??= await probeWrite(this.pool, member.name, member.claims, extension));
    } catch (error) {
      this.log(`realtime: policies on realtime.messages failed for "${member.name}": ${error.message}`);
      return false;
    }
  }

  // Broadcast

  #broadcast(isPrivate, name, event, payload, sender) {
    const room = this.rooms.get(this.#roomKey(isPrivate, name));
    if (!room) return;
    const encoded = new Map(); // by protocol version
    for (const member of room.members) {
      if (member === sender && !member.self) continue;
      const { ws, vsn } = member.connection;
      if (!encoded.has(vsn)) encoded.set(vsn, encodeBroadcast(member.topic, event, payload, vsn));
      const frame = encoded.get(vsn);
      const delay = frame === null ? null : this.faults.next(name);
      if (delay === null) continue;
      const deliver = () => {
        if (ws.readyState === 1 && room.members.has(member)) ws.send(frame);
      };
      if (delay) setTimeout(deliver, delay);
      else deliver();
    }
  }

  /** POST /api/broadcast. `messages`: [{ topic, event, payload, private }] */
  async broadcastOverHttp(messages, claims) {
    for (const { topic, event, payload, private: isPrivate } of messages) {
      if (isPrivate && !(await probeWrite(this.pool, topic, claims, 'broadcast'))) continue;
      this.#broadcast(!!isPrivate, topic, event, payload);
    }
  }

  // Presence

  #seesPresence = (member) => member.presenceEnabled && member.read.presence;

  #sendPresenceState(member) {
    const state = {};
    for (const [key, metas] of this.#room(member).presence) state[key] = { metas: [...metas.values()] };
    this.#send(member.connection, { joinRef: member.joinRef, topic: member.topic, event: 'presence_state', payload: state });
  }

  #presenceDiff(member, joins, leaves) {
    for (const other of this.#room(member).members) {
      if (!this.#seesPresence(other)) continue;
      this.#send(other.connection, { topic: other.topic, event: 'presence_diff', payload: { joins, leaves } });
    }
  }

  #track(member, payload) {
    const { presence } = this.#room(member);
    if (!member.presenceEnabled) {
      member.presenceEnabled = true;
      if (member.read.presence) this.#sendPresenceState(member);
    }
    const key = member.presenceKey;
    if (!presence.has(key)) presence.set(key, new Map());
    const old = presence.get(key).get(member);
    const meta = { phx_ref: `ls${++this.presenceRef}`, ...payload };
    if (old) meta.phx_ref_prev = old.phx_ref;
    presence.get(key).set(member, meta);
    this.#presenceDiff(member, { [key]: { metas: [meta] } }, old ? { [key]: { metas: [old] } } : {});
  }

  #untrack(member) {
    const { presence } = this.#room(member);
    const key = member.presenceKey;
    const meta = presence.get(key)?.get(member);
    if (!meta) return;
    presence.get(key).delete(member);
    if (!presence.get(key).size) presence.delete(key);
    this.#presenceDiff(member, {}, { [key]: { metas: [meta] } });
  }
}
