/**
 * A SMALL IN-MEMORY DATABASE FOR THE NOTES TESTS (2026-12-03)
 *
 * The notes panel, the one writer, the library's paged read and the export
 * and import all speak to `supabase.from(...)`. Each test used to hand-roll
 * a builder that answered one fixed shape per method, which pinned how a
 * read was spelled rather than what it asked for. This fake holds rows and
 * answers the query that was actually sent: filters, order, range, count,
 * insert, update, upsert and delete.
 *
 * It implements only what the notes code uses. An operator it does not know
 * throws, so a new query shape fails loudly instead of matching everything.
 */

export type Row = Record<string, unknown>;

export interface FakeCall {
  table: string;
  op: 'select' | 'insert' | 'update' | 'upsert' | 'delete';
  columns?: string;
  payload?: unknown;
  filters: string[];
  order: Array<[string, Record<string, unknown> | undefined]>;
  range?: [number, number];
  limit?: number;
  head?: boolean;
}

export interface FakeDb {
  tables: Record<string, Row[]>;
  /** Every query that was sent, in order. */
  calls: FakeCall[];
  /** Return an error to refuse a query; null lets it through. */
  fail: (call: FakeCall) => { message: string; code?: string } | null;
  /** Tables that answer "relation does not exist". */
  missing: Set<string>;
  /** Resolves each query after this promise, when set (for stale-read tests). */
  gate: ((call: FakeCall) => Promise<void> | void) | null;
  reset: () => void;
}

export function createFakeDb(): FakeDb {
  const db: FakeDb = {
    tables: {},
    calls: [],
    fail: () => null,
    missing: new Set(),
    gate: null,
    reset() {
      db.tables = {};
      db.calls.length = 0;
      db.fail = () => null;
      db.missing = new Set();
      db.gate = null;
    },
  };
  return db;
}

type Predicate = (row: Row) => boolean;

const unquote = (value: string) =>
  value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value;

/** Splits on commas that are not inside quotes, braces or parentheses. */
function splitTop(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let current = '';
  for (let i = 0; i < list.length; i += 1) {
    const char = list[i];
    if (quoted && char === '\\') {
      current += char + list[i + 1];
      i += 1;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === '(' || char === '{')) depth += 1;
    if (!quoted && (char === ')' || char === '}')) depth -= 1;
    if (char === ',' && depth === 0 && !quoted) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  if (current) parts.push(current);
  return parts;
}

function ilike(pattern: string): (value: unknown) => boolean {
  // `\%`, `\_` and `\\` are literals; a bare % is "anything".
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '\\' && i + 1 < pattern.length) {
      source += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    } else if (char === '%') source += '[\\s\\S]*';
    else if (char === '_') source += '[\\s\\S]';
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  const matcher = new RegExp(`^${source}$`, 'i');
  return (value) => matcher.test(String(value ?? ''));
}

function orPredicate(filter: string): Predicate {
  const parts = splitTop(filter).map((part): Predicate => {
    const dot = part.indexOf('.');
    const column = part.slice(0, dot);
    const rest = part.slice(dot + 1);
    const opEnd = rest.indexOf('.');
    const op = rest.slice(0, opEnd);
    const value = rest.slice(opEnd + 1);
    if (op === 'ilike') {
      const test = ilike(unquote(value));
      return (row) => test(row[column]);
    }
    if (op === 'ov') {
      const wanted = splitTop(value.slice(1, -1)).map(unquote);
      return (row) => wanted.some((tag) => ((row[column] as string[]) || []).includes(tag));
    }
    if (op === 'in') {
      const wanted = splitTop(value.slice(1, -1)).map(unquote);
      return (row) => wanted.includes(String(row[column]));
    }
    throw new Error(`notesFakeDb: unknown or() operator ${op}`);
  });
  return (row) => parts.some((test) => test(row));
}

let nextId = 1;

export function fakeSupabase(db: FakeDb) {
  const from = (table: string) => {
    const call: FakeCall = { table, op: 'select', filters: [], order: [] };
    const tests: Predicate[] = [];
    let single = false;
    let wantCount = false;
    let returning = false;
    let conflict: string[] | null = null;

    const run = async () => {
      db.calls.push(call);
      if (db.gate) await db.gate(call);
      if (db.missing.has(table)) {
        return {
          data: null,
          error: { code: '42P01', message: `relation "public.${table}" does not exist` },
          count: null,
        };
      }
      const error = db.fail(call);
      if (error) return { data: null, error, count: null };
      const rows = (db.tables[table] ||= []);
      const match = (row: Row) => tests.every((test) => test(row));

      if (call.op === 'insert' || call.op === 'upsert') {
        const list = (Array.isArray(call.payload) ? call.payload : [call.payload]) as Row[];
        const written: Row[] = [];
        for (const item of list) {
          const hit = conflict
            ? rows.find((row) => conflict!.every((column) => row[column] === item[column]))
            : undefined;
          if (hit) {
            Object.assign(hit, item);
            written.push(hit);
          } else {
            const now = new Date().toISOString();
            const row: Row = {
              id: `row-${nextId++}`,
              created_at: now,
              updated_at: now,
              last_seen_at: null,
              ...item,
            };
            rows.push(row);
            written.push(row);
          }
        }
        return { data: returning ? written : null, error: null, count: null };
      }
      if (call.op === 'update') {
        const hit = rows.filter(match);
        for (const row of hit) Object.assign(row, call.payload as Row);
        return { data: returning ? hit : null, error: null, count: null };
      }
      if (call.op === 'delete') {
        const hit = rows.filter(match);
        db.tables[table] = rows.filter((row) => !match(row));
        return { data: returning ? hit : null, error: null, count: null };
      }

      let found = rows.filter(match);
      if (call.order.length > 0) {
        found = [...found].sort((a, b) => {
          for (const [column, options] of call.order) {
            const ascending = options?.ascending !== false;
            // PostgreSQL: NULLS LAST ascending, NULLS FIRST descending, by default.
            const nullsFirst =
              typeof options?.nullsFirst === 'boolean' ? options.nullsFirst : !ascending;
            const x = a[column];
            const y = b[column];
            if (x == null && y == null) continue;
            if (x == null || y == null) return (x == null) === nullsFirst ? -1 : 1;
            if (x < y) return ascending ? -1 : 1;
            if (x > y) return ascending ? 1 : -1;
          }
          return 0;
        });
      }
      const total = found.length;
      if (call.range) found = found.slice(call.range[0], call.range[1] + 1);
      else if (call.limit !== undefined) found = found.slice(0, call.limit);
      const copies = found.map((row) => ({ ...row }));
      if (call.head) return { data: null, error: null, count: wantCount ? total : null };
      if (single) {
        if (copies.length > 1) {
          return {
            data: null,
            error: { code: 'PGRST116', message: 'more than one row' },
            count: null,
          };
        }
        return { data: copies[0] ?? null, error: null, count: null };
      }
      return { data: copies, error: null, count: wantCount ? total : null };
    };

    const builder: Record<string, any> = {
      select(columns?: string, options?: { count?: string; head?: boolean }) {
        if (call.op === 'select') {
          call.columns = columns;
          wantCount = options?.count === 'exact';
          call.head = !!options?.head;
        } else returning = true;
        return builder;
      },
      insert(payload: unknown) {
        call.op = 'insert';
        call.payload = payload;
        return builder;
      },
      upsert(payload: unknown, options?: { onConflict?: string }) {
        call.op = 'upsert';
        call.payload = payload;
        conflict = options?.onConflict ? options.onConflict.split(',') : ['id'];
        return builder;
      },
      update(payload: unknown) {
        call.op = 'update';
        call.payload = payload;
        return builder;
      },
      delete() {
        call.op = 'delete';
        return builder;
      },
      eq(column: string, value: unknown) {
        call.filters.push(`${column}=eq.${String(value)}`);
        tests.push((row) => row[column] === value);
        return builder;
      },
      gt(column: string, value: string) {
        call.filters.push(`${column}=gt.${value}`);
        tests.push((row) => String(row[column]) > value);
        return builder;
      },
      in(column: string, values: unknown[]) {
        call.filters.push(`${column}=in.(${values.join(',')})`);
        tests.push((row) => values.includes(row[column]));
        return builder;
      },
      not(column: string, operator: string, value: unknown) {
        if (operator !== 'is' || value !== null) {
          throw new Error(`notesFakeDb: unknown not() ${operator}`);
        }
        call.filters.push(`${column}=not.is.null`);
        tests.push((row) => row[column] != null);
        return builder;
      },
      or(filter: string) {
        call.filters.push(`or=(${filter})`);
        tests.push(orPredicate(filter));
        return builder;
      },
      order(column: string, options?: Record<string, unknown>) {
        call.order.push([column, options]);
        return builder;
      },
      limit(count: number) {
        call.limit = count;
        return builder;
      },
      range(first: number, last: number) {
        call.range = [first, last];
        return builder;
      },
      maybeSingle() {
        single = true;
        return run();
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return run().then(resolve, reject);
      },
    };
    return builder;
  };
  return { from, rpc: async () => ({ data: null, error: null }) };
}
