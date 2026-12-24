// In-memory stand-in for the supabase-js query builder, for unit tests.
//
// Supports only what our server code uses: from(table) with select / insert / delete,
// eq / ilike / in filters, order, range, single / maybeSingle, and awaiting the builder.
// rpc() has simple versions of the functions in 0004 and 0007 that repo-files.ts calls.
// They skip permissions, limits, path rules and live drafts (p_docs, p_force), which
// supabase/tests/2x_* and 4x_* cover.
//
// It is intentionally loose (rows are plain objects); the code under test is what
// gets type-checked.
//
//   const { client, db } = createFakeSupabase({ unique: { file_tree: ['path', 'commit_id'] } });
//   db.projects = [{ id: 'p', head_commit_id: null }];
//   await createCommit(client, { ... });

import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ilike } from './ilike';

export type Row = Record<string, any>;
export type FakeDb = Record<string, Row[]>;

export interface FakeSupabaseOptions {
  /** Initial rows per table. Tables are created on first use if missing. */
  tables?: FakeDb;
  /** Unique constraints per table: inserting a row that collides returns an error. */
  unique?: Record<string, string[]>;
  /** Most rows a response can have, like PostgREST's max-rows. */
  maxRows?: number;
}

type Result = { data: any; error: { message: string; code?: string } | null; count?: number | null };

export function createFakeSupabase(options: FakeSupabaseOptions = {}) {
  const db: FakeDb = { ...(options.tables ?? {}) };
  const unique = options.unique ?? {};
  // Monotonic counters so generated ids and created_at values are deterministic
  // and strictly increasing in insertion order.
  let idCounter = 0;
  let createdAt = Date.UTC(2023, 0, 1);

  const table = (name: string) => (db[name] ??= []);

  function from(name: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let order: [string, boolean] | null = null;
    let range: [number, number] | null = null;
    let op: 'select' | 'insert' | 'delete' = 'select';
    let inserted: Row[] = [];
    let error: Result['error'] = null;

    const run = (): Row[] => {
      if (error) return [];
      if (op === 'insert') return inserted;
      let out = table(name).filter((r) => filters.every((f) => f(r)));
      if (op === 'delete') {
        db[name] = table(name).filter((r) => !out.includes(r));
        return [];
      }
      if (order) {
        const [col, asc] = order;
        out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
      }
      if (range) out = out.slice(range[0], range[1] + 1);
      return out;
    };
    const result = (pick: (rows: Row[]) => any): Result => {
      const rows = run();
      return error ? { data: null, error } : { data: pick(rows), error: null };
    };

    const builder: any = {
      select: () => builder,
      eq(col: string, value: any) {
        filters.push((r) => r[col] === value);
        return builder;
      },
      ilike(column: string, pattern: string) {
        filters.push((row) => ilike(row[column], pattern));
        return builder;
      },
      in(col: string, values: any[]) {
        filters.push((r) => values.includes(r[col]));
        return builder;
      },
      order(col: string, opts: { ascending?: boolean } = {}) {
        order = [col, opts.ascending ?? true];
        return builder;
      },
      range(a: number, b: number) {
        range = [a, b];
        return builder;
      },
      insert(value: Row | Row[]) {
        op = 'insert';
        const rows = (Array.isArray(value) ? value : [value]).map((r) => ({
          id: `${name}-${++idCounter}`,
          created_at: new Date(createdAt++).toISOString(),
          ...r,
        }));
        const keys = unique[name];
        if (keys) {
          const key = (r: Row) => JSON.stringify(keys.map((k) => r[k]));
          const seen = new Set(table(name).map(key));
          for (const r of rows) {
            if (seen.has(key(r))) {
              error = { message: `duplicate key value violates unique constraint on ${name} (${keys.join(', ')})` };
              return builder;
            }
            seen.add(key(r));
          }
        }
        inserted = rows;
        table(name).push(...rows);
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      single: () => Promise.resolve(result((rows) => rows[0])),
      maybeSingle: () => Promise.resolve(result((rows) => rows[0] ?? null)),
      then: (onFulfilled: (r: Result) => any, onRejected?: (e: unknown) => any) =>
        Promise.resolve(result((rows) => rows)).then(onFulfilled, onRejected),
    };
    return builder;
  }

  const fail = (code: string, message: string): never => {
    throw { code, message };
  };

  // Newest row per path at or before the commit, tombstones included.
  function newestRows(projectId: string, commitId: string | null) {
    const id = commitId ?? table('projects').find((p) => p.id === projectId)?.head_commit_id;
    const commit = table('commits').find((c) => c.id === id && c.project_id === projectId);
    if (!commit && commitId) fail('PT404', 'commit not found');
    const newest = new Map<string, Row>();
    for (const row of table('file_tree')) {
      if (!commit || row.project_id !== projectId || row.commit_seq > commit.seq) continue;
      if (row.commit_seq > (newest.get(row.path)?.commit_seq ?? 0)) newest.set(row.path, row);
    }
    return newest;
  }
  const blob = (projectId: string, sha: string | null) =>
    table('blobs').find((b) => b.project_id === projectId && b.sha256 === sha);

  const functions: Record<string, (args: any) => any> = {
    files_at_commit: ({ p_project_id, p_commit_id = null }) =>
      Array.from(newestRows(p_project_id, p_commit_id).values())
        .filter((r) => !r.is_deleted)
        .map(({ id, path, name, type, size, extension, blob_sha }) => ({
          id, path, name, type, size, extension, blob_sha,
        })),

    file_at_commit: ({ p_project_id, p_path, p_commit_id = null }) => {
      const row = newestRows(p_project_id, p_commit_id).get(p_path);
      if (!row || row.is_deleted) return [];
      const { id, path, name, type, size, extension, blob_sha } = row;
      const content = blob(p_project_id, blob_sha)?.content ?? null;
      const commit_id = p_commit_id ?? table('projects').find((p) => p.id === p_project_id)?.head_commit_id;
      return [{ id, path, name, type, size, extension, blob_sha, content, commit_id }];
    },

    create_commit: ({ p_project_id, p_message, p_parent_commit_id, p_tree, p_changes }) => {
      const project = table('projects').find((p) => p.id === p_project_id);
      if (!project) return fail('PT404', 'project not found');
      if (project.head_commit_id !== p_parent_commit_id) fail('PT409', 'stale parent commit');

      const parent = newestRows(p_project_id, p_parent_commit_id);
      const seq = table('commits').filter((c) => c.project_id === p_project_id).length + 1;
      const commitId = `commit-${++idCounter}`;
      const created: Record<string, Row> = {};
      const blobs: Row[] = [];
      for (const { content, blob_sha = null, is_deleted = false, ...row } of p_tree as Row[]) {
        const live = row.type === 'file' && !is_deleted;
        if (created[row.path]) fail('PT422', 'duplicate path');
        if (live ? (content === undefined) === (blob_sha === null) : content !== undefined || blob_sha) {
          fail('PT422', 'needs content or blob_sha');
        }
        if (blob_sha && !blob(p_project_id, blob_sha)) fail('PT422', 'unknown blob_sha');
        const sha = content === undefined ? blob_sha : createHash('sha256').update(content).digest('hex');
        if (content !== undefined) blobs.push({ project_id: p_project_id, sha256: sha, content });
        created[row.path] = {
          ...row,
          id: `file_tree-${++idCounter}`,
          project_id: p_project_id,
          commit_id: commitId,
          commit_seq: seq,
          size: content === undefined ? 0 : Buffer.byteLength(content),
          extension: null,
          is_deleted,
          blob_sha: sha,
        };
      }
      const changes = (p_changes as Row[]).map(({ path, ...change }) => {
        if (!created[path]) fail('PT422', 'inconsistent change');
        return {
          ...change,
          id: `file_changes-${++idCounter}`,
          commit_id: commitId,
          file_id: created[path].id,
          old_blob_sha: change.old_path ? parent.get(change.old_path)?.blob_sha ?? null : null,
          new_blob_sha: created[path].blob_sha,
        };
      });

      table('blobs').push(...blobs.filter((b, i) =>
        !blob(p_project_id, b.sha256) && blobs.findIndex((x) => x.sha256 === b.sha256) === i));
      table('file_tree').push(...Object.values(created));
      table('file_changes').push(...changes);
      table('commits').push({
        id: commitId, project_id: p_project_id, message: p_message, parent_commit_id: p_parent_commit_id, seq,
      });
      project.head_commit_id = commitId;
      return commitId;
    },
  };

  // The result of a function that returns a table can be ordered and paged.
  function rpc(name: string, args: Row = {}, opts: { count?: 'exact' } = {}) {
    let order: string | null = null;
    let range: [number, number] = [0, Infinity];
    const run = (): Result => {
      if (!functions[name]) return { data: null, error: { code: 'PGRST202', message: `no function ${name}` } };
      let data: any;
      try {
        data = functions[name](args);
      } catch (error: any) {
        if (!error.code) throw error;
        return { data: null, error };
      }
      if (!Array.isArray(data)) return { data, error: null };
      const count = opts.count ? data.length : null;
      const col = order;
      if (col) data = [...data].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0));
      const end = Math.min(range[1] + 1, range[0] + (options.maxRows ?? 1000));
      return { data: data.slice(range[0], end), error: null, count };
    };
    const builder: any = {
      order(col: string) {
        order = col;
        return builder;
      },
      range(a: number, b: number) {
        range = [a, b];
        return builder;
      },
      then: (onFulfilled: (r: Result) => any, onRejected?: (e: unknown) => any) =>
        Promise.resolve().then(run).then(onFulfilled, onRejected),
    };
    return builder;
  }

  const client = { from, rpc } as unknown as SupabaseClient;
  return { client, db };
}
