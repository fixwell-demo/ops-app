import { vi } from 'vitest';
import type { Role } from '@/lib/auth/session';
import type { createClient } from '@/lib/supabase/server';

export const COMPANY_ID = '11111111-0000-4000-8000-000000000000';

export type Result = {
  data: unknown;
  error: { code: string; message: string } | null;
  count?: number;
};
type Operation = 'select' | 'insert' | 'update' | 'delete';
export type StorageCall = { bucket: string; method: string; args: unknown[] };
export type StorageResult = {
  data: unknown;
  error: { statusCode: string; message: string } | null;
};
export type Query = {
  table: string;
  operation: Operation;
  values?: unknown;
  filters: Record<string, unknown>;
};

/**
 * A stand-in for the session client. It provides the source of the session, so the real
 * requireRole decides, and records every query an action makes after that.
 */
export function fakeSupabase(role: Role | null) {
  const queries: Query[] = [];
  const calls: { name: string; args: unknown }[] = [];
  const results = new Map<string, Result>();
  const queued = new Map<string, Result[]>();
  const storageCalls: StorageCall[] = [];
  const storageResults = new Map<string, StorageResult>();
  /** Table and storage operations in the order they were made. */
  const log: string[] = [];

  const bucketApi = (bucket: string) =>
    Object.fromEntries(
      ['upload', 'remove', 'createSignedUrl', 'list'].map((method) => [
        method,
        async (...args: unknown[]): Promise<StorageResult> => {
          storageCalls.push({ bucket, method, args });
          log.push(`storage.${method}`);
          return storageResults.get(method) ?? { data: null, error: null };
        },
      ]),
    );

  function from(table: string) {
    const query: Query = { table, operation: 'select', filters: {} };
    let isSessionLookup = false;

    const settle = (): Result => {
      if (isSessionLookup) {
        return {
          data: role && {
            company_id: COMPANY_ID,
            role,
            display_name: 'Someone',
            companies: { name: 'A company' },
          },
          error: null,
        };
      }
      queries.push(query);
      log.push(`${table}.${query.operation}`);
      const key = `${table}.${query.operation}`;
      return queued.get(key)?.shift() ?? results.get(key) ?? { data: null, error: null };
    };
    const write = (operation: Operation, values?: unknown) => {
      query.operation = operation;
      query.values = values;
      return builder;
    };
    const builder = {
      select: (columns?: string) => {
        if (columns?.includes('companies(')) isSessionLookup = true;
        return builder;
      },
      insert: (values: unknown) => write('insert', values),
      update: (values: unknown) => write('update', values),
      delete: () => write('delete'),
      eq: (column: string, value: unknown) => {
        query.filters[column] = value;
        return builder;
      },
      neq: (column: string, value: unknown) => {
        query.filters[`${column}.neq`] = value;
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      single: async () => settle(),
      maybeSingle: async () => settle(),
      then: (resolve: (result: Result) => unknown) => Promise.resolve(settle()).then(resolve),
    };
    return builder;
  }

  const client = {
    auth: {
      getClaims: async () => ({
        data: role ? { claims: { sub: fake.userId } } : null,
        error: null,
      }),
    },
    from: vi.fn(from),
    storage: { from: bucketApi },
    rpc: vi.fn(async (name: string, args: unknown): Promise<Result> => {
      calls.push({ name, args });
      return results.get(`rpc.${name}`) ?? { data: null, error: null };
    }),
  };

  const fake = {
    /** Who the session says is signed in. */
    userId: 'user-1',
    client: client as unknown as Awaited<ReturnType<typeof createClient>>,
    queries,
    calls,
    storageCalls,
    log,
    respondStorage: (method: string, result: Partial<StorageResult>) =>
      storageResults.set(method, { data: null, error: null, ...result }),
    respondRpc: (name: string, result: Partial<Result>) =>
      results.set(`rpc.${name}`, { data: null, error: null, ...result }),
    writes: () => queries.filter((query) => query.operation !== 'select'),
    respond: (key: `${string}.${Operation}`, result: Partial<Result>) =>
      results.set(key, { data: null, error: null, ...result }),
    /** Answers one query, ahead of the standing answer of `respond`. */
    respondOnce: (key: `${string}.${Operation}`, result: Partial<Result>) =>
      queued.set(key, [...(queued.get(key) ?? []), { data: null, error: null, ...result }]),
  };
  return fake;
}

export function formData(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}
