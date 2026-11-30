// Runtime-portable SQLite.
//
// On Bun this is bun:sqlite; on Node (>=22.5) it is the built-in node:sqlite.
// Only the slice of the bun:sqlite API this app uses is exposed —
// query()/prepare()/get()/all()/run()/exec() — so db.ts stays unchanged.

const IS_BUN = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";

// Concatenated so neither tsc nor a bundler tries to resolve the other
// runtime's module; only the branch taken at run time is ever imported.
const sqliteSpecifier = IS_BUN ? "bun:sqlite" : "node:" + "sqlite";
const mod = (await import(sqliteSpecifier)) as any;

// bun:sqlite accepts booleans and undefined; node:sqlite accepts neither.
function bindable(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === undefined) return null;
  return value;
}

class Statement {
  inner: any;

  constructor(inner: any) {
    this.inner = inner;
  }

  // bun:sqlite takes positional values directly, and also accepts a single
  // array of them. node:sqlite reads a lone argument as a named-parameter
  // object, so it needs an explicit empty named slot in front of the values.
  bind(params: unknown[]) {
    const flat =
      params.length === 1 && Array.isArray(params[0])
        ? (params[0] as unknown[])
        : params;
    const values = flat.map(bindable);
    return IS_BUN ? values : [{}, ...values];
  }

  get(...params: unknown[]) {
    const row = this.inner.get(...this.bind(params));
    // bun:sqlite returns null for no row, node:sqlite returns undefined.
    return row === undefined ? null : row;
  }

  all(...params: unknown[]) {
    return this.inner.all(...this.bind(params));
  }

  run(...params: unknown[]) {
    return this.inner.run(...this.bind(params));
  }
}

export class Database {
  db: any;

  constructor(path: string) {
    this.db = IS_BUN ? new mod.Database(path) : new mod.DatabaseSync(path);
  }

  query(sql: string) {
    return new Statement(this.db.prepare(sql));
  }

  prepare(sql: string) {
    return this.query(sql);
  }

  run(sql: string, ...params: unknown[]) {
    if (params.length > 0) return this.query(sql).run(...params);
    try {
      return this.db.prepare(sql).run();
    } catch {
      // Statements that produce rows (e.g. PRAGMA journal_mode) and
      // multi-statement DDL go through exec().
      return this.db.exec(sql);
    }
  }

  exec(sql: string) {
    return this.db.exec(sql);
  }
}
