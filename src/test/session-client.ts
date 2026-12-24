// In-memory Supabase client for the settings, members and invitation routes. Unlike
// fake-supabase.ts it has updates, and writes return the rows they changed, so tests can
// tell a write that row-level security refused (no rows, no error) from one that worked.
import { ilike } from './ilike';
import { vi } from 'vitest';

type Row = Record<string, any>;

export interface Write {
  table: string;
  op: 'update' | 'delete';
  values?: Row;
  ids: string[];
}

export function createSessionClient(db: Record<string, Row[]>, userId: string | null) {
  const writes: Write[] = [];
  const selects: string[] = [];
  const state = {
    /** Set to make every write match no rows, as RLS does. */
    refuseWrites: false,
    writeError: null as { code: string; message: string } | null,
  };
  const rpc = vi.fn(async (_name: string, _args?: Row): Promise<{ data: any; error: any }> => ({ data: null, error: null }));

  const from = (table: string) => {
    const filters: ((row: Row) => boolean)[] = [];
    let op: 'select' | 'update' | 'delete' = 'select';
    let values: Row | undefined;

    const run = () => {
      const rows = (db[table] ?? []).filter((row) => filters.every((filter) => filter(row)));
      if (op === 'select') return { data: rows, error: null };
      if (state.writeError) return { data: null, error: state.writeError };
      if (state.refuseWrites) return { data: [], error: null };
      writes.push({ table, op, values, ids: rows.map((row) => row.id) });
      return { data: rows.map((row) => ({ ...row, ...values })), error: null };
    };
    const builder: any = {
      select: (columns = '*') => (selects.push(`${table}: ${columns}`), builder),
      update: (next: Row) => ((op = 'update'), (values = next), builder),
      delete: () => ((op = 'delete'), builder),
      order: () => builder,
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), builder),
      ilike: (column: string, pattern: string) => (filters.push((row) => ilike(row[column], pattern)), builder),
      in: (column: string, list: unknown[]) => (filters.push((row) => list.includes(row[column])), builder),
      maybeSingle: async () => {
        const { data, error } = run();
        return { data: data?.[0] ?? null, error };
      },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return builder;
  };

  const user = userId && { id: userId, email: `${userId}@example.com` };
  const auth = { getUser: async () => ({ data: { user }, error: null }) };
  return { client: { from, rpc, auth } as any, rpc, writes, selects, state };
}

/** Calls a route handler and returns its status and JSON. */
export async function call(
  handler: (req: Request, context: { params: Promise<any> }) => Promise<Response>,
  params: Record<string, string>,
  body?: unknown
) {
  const res = await handler(
    new Request('http://localhost/api', {
      method: 'POST', // the handlers don't look at it
      ...(body !== undefined && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
    { params: Promise.resolve(params) }
  );
  return { status: res.status, json: await res.json() };
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Ids used by sampleDb. */
export const ids = {
  owner: id(1), admin: id(2), reader: id(3), outsider: id(4), invited: id(5),
  ownerRow: id(11), adminRow: id(12), readerRow: id(13), invitedRow: id(15), emailRow: id(16), elsewhereRow: id(17),
  priv: id(21), pub: id(22),
};

export const sampleDb = () => ({
  users: [
    { id: ids.owner, name: 'olivia', avatar: null },
    { id: ids.admin, name: 'adam', avatar: null },
    { id: ids.reader, name: 'rita', avatar: null },
    { id: ids.outsider, name: 'oscar', avatar: null },
  ],
  projects: [
    { id: ids.priv, name: 'secret', created_by: ids.owner, is_public: false },
    { id: ids.pub, name: 'open', created_by: ids.owner, is_public: true },
  ],
  project_members: [
    { id: ids.ownerRow, project_id: ids.priv, user_id: ids.owner, role: 'admin', invitationStatus: 'accepted' },
    { id: ids.adminRow, project_id: ids.priv, user_id: ids.admin, role: 'admin', invitationStatus: 'accepted' },
    { id: ids.readerRow, project_id: ids.priv, user_id: ids.reader, role: 'read', invitationStatus: 'accepted' },
    { id: ids.invitedRow, project_id: ids.priv, user_id: ids.invited, role: 'read', invitationStatus: 'invited' },
    { id: ids.emailRow, project_id: ids.priv, user_id: null, role: 'read', invitationStatus: 'invited' },
    { id: ids.elsewhereRow, project_id: ids.pub, user_id: ids.outsider, role: 'read', invitationStatus: 'accepted' },
  ],
});
