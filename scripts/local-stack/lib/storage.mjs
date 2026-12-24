// The part of Supabase Storage that supabase-js uses for uploads, downloads, listing and
// removal. Metadata is in Postgres and every access runs there as the user, so the policies
// on storage.objects decide. Contents are plain files.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { actAs } from './pg.mjs';

export class StorageError extends Error {
  constructor(status, error, message) {
    super(message);
    Object.assign(this, { status, body: { statusCode: String(status), error, message } });
  }
}

const NOT_FOUND = () => new StorageError(404, 'not_found', 'Object not found');
// What Supabase Storage accepts as a key (the characters S3 calls safe).
const VALID_KEY = /^(\w|\/|!|-|\.|\*|'|\(|\)| |&|\$|@|=|;|:|\+|,|\?)+$/;

function databaseError(error) {
  if (error instanceof StorageError) return error;
  if (error.code === '42501') return new StorageError(403, 'Unauthorized', error.message);
  if (error.code === '23505') return new StorageError(409, 'Duplicate', 'The resource already exists');
  return new StorageError(500, 'Internal', error.message);
}

const typeMatches = (type, allowed) =>
  allowed.some((pattern) => pattern === type || pattern === '*/*' || (pattern.endsWith('/*') && type.startsWith(pattern.slice(0, -1))));

export class Storage {
  constructor(pool, dir) {
    this.pool = pool;
    this.dir = dir;
  }

  #file = (version) => path.join(this.dir, version);

  async #asUser(claims, work) {
    try {
      return await this.pool.transaction(async (client) => {
        await actAs(client, claims);
        return work(client);
      });
    } catch (error) {
      throw databaseError(error);
    }
  }

  async #bucket(id) {
    const [bucket] = await this.pool.query(
      `select id, public, file_size_limit, to_jsonb(allowed_mime_types) as types from storage.buckets where id = $1`,
      [id]
    );
    if (!bucket) throw new StorageError(404, 'Bucket not found', 'Bucket not found');
    return bucket;
  }

  /** @param {{ bucketId, name, body: Buffer, type, cacheControl, claims, mode: 'insert'|'upsert'|'update' }} upload */
  async upload({ bucketId, name, body, type, cacheControl, claims, mode }) {
    const bucket = await this.#bucket(bucketId);
    if (!VALID_KEY.test(name)) throw new StorageError(400, 'InvalidKey', `Invalid key: ${name}`);
    if (bucket.file_size_limit && body.length > bucket.file_size_limit) {
      throw new StorageError(413, 'Payload too large', 'The object exceeded the maximum allowed size');
    }
    const mime = type.split(';')[0].trim();
    if (bucket.types && !typeMatches(mime, bucket.types)) {
      throw new StorageError(415, 'invalid_mime_type', `mime type ${mime} is not supported`);
    }

    const id = randomUUID();
    const version = randomUUID();
    const now = new Date().toISOString();
    const metadata = {
      eTag: `"${version.replaceAll('-', '')}"`, size: body.length, mimetype: type, cacheControl,
      lastModified: now, contentLength: body.length, httpStatusCode: 200,
    };
    await mkdir(this.dir, { recursive: true });
    await writeFile(this.#file(version), body);

    const owner = claims.sub ?? null;
    let replaced;
    try {
      const [before] = await this.pool.query(
        'select id, version from storage.objects where bucket_id = $1 and name = $2', [bucketId, name]
      );
      replaced = before;
      await this.#asUser(claims, async (client) => {
        if (mode === 'update') {
          const rows = await client.query(
            `update storage.objects set version = $3, metadata = $4, owner_id = $5, owner = ($5::text)::uuid, updated_at = now()
              where bucket_id = $1 and name = $2 returning id`,
            [bucketId, name, version, metadata, owner]
          );
          if (!rows.length) throw NOT_FOUND();
        } else {
          // Without "returning", so that plain uploads need no select policy, as on Supabase.
          await client.query(
            `insert into storage.objects (id, bucket_id, name, version, metadata, owner_id, owner)
             values ($1, $2, $3, $4, $5, $6, ($6::text)::uuid)` +
              (mode === 'upsert'
                ? ` on conflict (bucket_id, name) do update
                    set version = excluded.version, metadata = excluded.metadata, owner_id = excluded.owner_id,
                        owner = excluded.owner, updated_at = now()`
                : ''),
            [id, bucketId, name, version, metadata, owner]
          );
        }
      });
    } catch (error) {
      await rm(this.#file(version), { force: true });
      throw error;
    }
    if (replaced?.version) await rm(this.#file(replaced.version), { force: true });
    return { Id: replaced?.id ?? id, Key: `${bucketId}/${name}` };
  }

  /** `claims` null: the public URL, which only works for public buckets and skips the policies. */
  async download(bucketId, name, claims) {
    const sql = 'select version, metadata from storage.objects where bucket_id = $1 and name = $2';
    let row;
    if (claims) {
      [row] = await this.#asUser(claims, (client) => client.query(sql, [bucketId, name]));
    } else {
      if (!(await this.#bucket(bucketId)).public) throw new StorageError(404, 'Bucket not found', 'Bucket not found');
      [row] = await this.pool.query(sql, [bucketId, name]);
    }
    if (!row) throw NOT_FOUND();
    return { body: await readFile(this.#file(row.version)), metadata: row.metadata };
  }

  /** Rows the user can't both see and delete are skipped silently, as on Supabase. */
  async remove(bucketId, names, claims) {
    const rows = await this.#asUser(claims, async (client) => {
      await client.query(`select set_config('storage.allow_delete_query', 'true', true)`);
      return client.query(
        `delete from storage.objects
          where bucket_id = $1 and name in (select jsonb_array_elements_text($2::jsonb))
          returning id, bucket_id, name, version, metadata, created_at, updated_at`,
        [bucketId, names]
      );
    });
    await Promise.all(rows.map((row) => rm(this.#file(row.version), { force: true })));
    return rows;
  }

  async list(bucketId, { prefix = '', limit = 100, offset = 0 }, claims) {
    const folder = prefix.replace(/^\/+|\/+$/g, '');
    const start = folder ? `${folder}/` : '';
    const rows = await this.#asUser(claims, (client) =>
      client.query(
        `select id, name, metadata, created_at, updated_at from storage.objects
          where bucket_id = $1 and starts_with(name, $2) order by name`,
        [bucketId, start]
      )
    );
    const entries = new Map();
    for (const row of rows) {
      const rest = row.name.slice(start.length);
      const slash = rest.indexOf('/');
      if (slash < 0) entries.set(rest, { ...row, name: rest });
      else entries.set(rest.slice(0, slash), { id: null, name: rest.slice(0, slash), metadata: null, created_at: null, updated_at: null });
    }
    return [...entries.values()].slice(offset, offset + limit);
  }

  async clear() {
    await rm(this.dir, { recursive: true, force: true });
  }
}
