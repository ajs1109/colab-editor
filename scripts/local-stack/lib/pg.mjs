// A small PostgreSQL client (wire protocol 3, text format), so the stack needs no npm package.
//
// It only ever connects through a unix socket, which is what makes it impossible to point
// the stack at a remote database.
import net from 'node:net';
import path from 'node:path';

const PARSERS = {
  16: (v) => v === 't', // bool
  20: Number, 21: Number, 23: Number, 26: Number, // int8, int2, int4, oid
  114: JSON.parse, 3802: JSON.parse, // json, jsonb
};

export class PgError extends Error {
  constructor(fields) {
    super(fields.M);
    Object.assign(this, { code: fields.C, detail: fields.D, hint: fields.H, where: fields.W, position: fields.P });
  }
}

const cstr = (text) => Buffer.from(`${text}\0`);
const int16 = (n) => { const b = Buffer.alloc(2); b.writeInt16BE(n); return b; };
const int32 = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const message = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);
};

function toText(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export class PgClient {
  /** @param {{ socketDir: string, port: number, user: string, database?: string, onNotify?: Function, onNotice?: Function }} options */
  static async connect(options) {
    if (!path.isAbsolute(options.socketDir ?? '')) {
      throw new Error('local-stack: refusing to connect to anything but a local unix socket');
    }
    const client = new PgClient(options);
    await client.ready;
    return client;
  }

  constructor({ socketDir, port, user, database = 'postgres', onNotify, onNotice }) {
    this.onNotify = onNotify;
    this.onNotice = onNotice;
    this.queue = [];
    this.current = null;
    this.buffer = Buffer.alloc(0);
    this.closed = null;
    this.socket = net.connect(path.join(socketDir, `.s.PGSQL.${port}`));
    this.ready = new Promise((resolve, reject) => {
      this.current = { resolve, reject, rows: [], error: null };
    });
    this.socket.on('connect', () => {
      const body = Buffer.concat([
        int32(196608), cstr('user'), cstr(user), cstr('database'), cstr(database),
        cstr('client_encoding'), cstr('UTF8'), cstr('application_name'), cstr('local-stack'), cstr(''),
      ]);
      // cstr('') is the terminator: a lone zero byte.
      this.socket.write(Buffer.concat([int32(body.length + 4), body]));
    });
    this.socket.on('data', (chunk) => this.#read(chunk));
    const fail = (error) => {
      this.closed ??= error ?? new Error('database connection closed');
      for (const job of [this.current, ...this.queue]) job?.reject(this.closed);
      this.current = null;
      this.queue = [];
    };
    this.socket.on('error', fail);
    this.socket.on('close', () => fail());
  }

  /** One statement with parameters, or (without `params`) a script of several. */
  query(sql, params) {
    if (this.closed) return Promise.reject(this.closed);
    return new Promise((resolve, reject) => {
      this.queue.push({ sql, params, resolve, reject, rows: [], columns: [], error: null });
      this.#next();
    });
  }

  /** Runs `work(this)` in a transaction; `work` must not overlap with other use of this client. */
  async transaction(work, { rollback = false } = {}) {
    await this.query('begin');
    try {
      const result = await work(this);
      await this.query(rollback ? 'rollback' : 'commit');
      return result;
    } catch (error) {
      if (!this.closed) await this.query('rollback');
      throw error;
    }
  }

  end() {
    if (!this.closed) this.socket.end(message('X'));
  }

  #next() {
    if (this.current || !this.queue.length) return;
    const job = (this.current = this.queue.shift());
    if (!job.params) {
      this.socket.write(message('Q', cstr(job.sql)));
      return;
    }
    const values = job.params.map(toText).map((v) => (v === null ? null : Buffer.from(v)));
    this.socket.write(Buffer.concat([
      message('P', cstr(''), cstr(job.sql), int16(0)),
      message('B', cstr(''), cstr(''), int16(0), int16(values.length),
        ...values.flatMap((v) => (v === null ? [int32(-1)] : [int32(v.length), v])), int16(0)),
      message('D', Buffer.from('P'), cstr('')),
      message('E', cstr(''), int32(0)),
      message('S'),
    ]));
  }

  #read(chunk) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    let offset = 0;
    while (this.buffer.length - offset >= 5) {
      const length = this.buffer.readInt32BE(offset + 1) + 1;
      if (this.buffer.length - offset < length) break;
      this.#handle(String.fromCharCode(this.buffer[offset]), this.buffer.subarray(offset + 5, offset + length));
      offset += length;
    }
    this.buffer = this.buffer.subarray(offset);
  }

  #handle(type, body) {
    const job = this.current;
    switch (type) {
      case 'R':
        if (body.readInt32BE(0) !== 0) this.socket.destroy(new Error('unexpected authentication request'));
        break;
      case 'T': {
        job.columns = [];
        job.rows = []; // a script returns the rows of its last statement
        let at = 2;
        for (let i = body.readInt16BE(0); i > 0; i--) {
          const end = body.indexOf(0, at);
          job.columns.push({ name: body.toString('utf8', at, end), type: body.readInt32BE(end + 7) });
          at = end + 19;
        }
        break;
      }
      case 'D': {
        const row = {};
        let at = 2;
        for (const { name, type: oid } of job.columns) {
          const length = body.readInt32BE(at);
          at += 4;
          if (length < 0) { row[name] = null; continue; }
          const text = body.toString('utf8', at, at + length);
          row[name] = PARSERS[oid] ? PARSERS[oid](text) : text;
          at += length;
        }
        job.rows.push(row);
        break;
      }
      case 'E':
      case 'N': {
        const fields = {};
        for (const part of body.toString('utf8').split('\0')) if (part) fields[part[0]] = part.slice(1);
        if (type === 'N') this.onNotice?.(fields);
        else if (job) job.error = new PgError(fields);
        break;
      }
      case 'A': {
        const [channel, payload] = body.toString('utf8', 4).split('\0');
        this.onNotify?.(channel, payload);
        break;
      }
      case 'Z':
        this.current = null;
        if (job?.error) job.reject(job.error);
        else job?.resolve(job.rows);
        this.#next();
        break;
    }
  }
}

/** A few connections for short transactions. */
export class PgPool {
  constructor(options, size = 4) {
    this.options = options;
    this.free = size;
    this.idle = [];
    this.waiting = [];
    this.ended = false;
  }

  async #take() {
    if (this.free === 0) await new Promise((resolve) => this.waiting.push(resolve));
    else this.free--;
    const client = this.idle.pop();
    return client && !client.closed ? client : PgClient.connect(this.options);
  }

  #give(client) {
    if (client && !client.closed) this.ended ? client.end() : this.idle.push(client);
    const next = this.waiting.shift();
    if (next) next();
    else this.free++;
  }

  async transaction(work, options) {
    let client;
    try {
      client = await this.#take();
      return await client.transaction(work, options);
    } finally {
      this.#give(client);
    }
  }

  query(sql, params) {
    return this.transaction((client) => client.query(sql, params));
  }

  end() {
    this.ended = true;
    for (const client of this.idle) client.end();
    this.idle = [];
  }
}

/** Makes the rest of the transaction run as the owner of a verified token, like PostgREST does. */
export async function actAs(client, claims, extra = {}) {
  const settings = {
    'request.jwt.claims': JSON.stringify(claims),
    'request.jwt.claim.sub': claims.sub ?? '',
    'request.jwt.claim.role': claims.role,
    ...extra,
    role: claims.role, // last: afterwards we no longer have our own rights
  };
  for (const [name, value] of Object.entries(settings)) {
    await client.query('select set_config($1, $2, true)', [name, value]);
  }
}
