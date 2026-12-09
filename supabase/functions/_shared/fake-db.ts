// Base Supabase simulée en mémoire, pour les tests des fonctions (aucune RLS : les tests portent sur la logique).
import type { SupabaseClient } from '@supabase/supabase-js';

export type Row = Record<string, unknown>;

const DEFAULTS: Record<string, Row> = { tasks: { status: 'todo', position: 0, description: '' } };

/** Fonctions SQL simulées (supabase.rpc) : nom → calcul sur les arguments. */
export type FakeRpcs = Record<string, (args: Row) => unknown>;

export function fakeDb(tables: Record<string, Row[]>, rpcs: FakeRpcs = {}) {
  let seq = 0;
  return {
    rpc(name: string, args: Row = {}) {
      const run = rpcs[name];
      if (!run) return Promise.resolve({ data: null, error: { message: `fonction inconnue : ${name}` } });
      return Promise.resolve({ data: run(args), error: null });
    },
    from(table: string) {
      let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
      let payload: Row = {};
      let single = false;
      let limit = Infinity;
      const filters: ((r: Row) => boolean)[] = [];
      const builder = {
        select: () => builder,
        insert: (p: Row) => ((op = 'insert'), (payload = p), builder),
        update: (p: Row) => ((op = 'update'), (payload = p), builder),
        delete: () => ((op = 'delete'), builder),
        in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), builder),
        is: (k: string, v: null) => (filters.push((r) => (r[k] ?? null) === v), builder),
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), builder),
        neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), builder),
        gte: (k: string, v: string) => (filters.push((r) => String(r[k]) >= v), builder),
        not: (k: string, _op: 'is', v: null) => (filters.push((r) => r[k] !== v && r[k] !== undefined), builder),
        order: () => builder,
        limit: (n: number) => ((limit = n), builder),
        single: () => ((single = true), builder),
        then(resolve: (v: { data: unknown; error: { message: string } | null }) => void) {
          const rows = (tables[table] ??= []);
          let out: Row[];
          if (op === 'insert') {
            const row = {
              id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`,
              created_at: new Date().toISOString(),
              ...(DEFAULTS[table] ?? {}),
              ...payload,
            };
            rows.push(row);
            out = [row];
          } else {
            out = rows.filter((r) => filters.every((f) => f(r))).slice(0, limit);
            if (op === 'update') out.forEach((r) => Object.assign(r, payload));
            if (op === 'delete') for (const r of out) rows.splice(rows.indexOf(r), 1);
          }
          if (single && out.length !== 1) return resolve({ data: null, error: { message: 'not found' } });
          resolve({ data: single ? out[0] : out, error: null });
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
}

export function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
