import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Minimal D1-compatible adapter over a real in-memory SQLite database,
 *  so integration tests execute the production SQL (incl. migrations)
 *  instead of a hand-written fake. Only the surface used by src/ is
 *  implemented: prepare(sql).bind(...).{run,first,all} + batch/sqlite helpers. */
export class FakeD1 {
  readonly db: InstanceType<typeof DatabaseSync>;

  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.applyMigrations();
  }

  private applyMigrations(): void {
    const dir = join(process.cwd(), "migrations");
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const f of files) {
      this.db.exec(readFileSync(join(dir, f), "utf8"));
    }
  }

  prepare(sql: string) {
    const db = this.db;
    const statement = db.prepare(sql);
    const bound: unknown[] = [];
    const stmt: any = {
      bind(...params: unknown[]) {
        bound.push(...params);
        return stmt;
      },
      async run() {
        const info = statement.run(...(bound as never[]));
        return {
          success: true,
          meta: {
            changes: Number(info.changes ?? 0),
            last_row_id: Number(info.lastInsertRowid ?? 0),
            rows_read: 0,
            rows_written: Number(info.changes ?? 0),
          },
        };
      },
      async first<T = Record<string, unknown>>(): Promise<T | null> {
        const row = statement.get(...(bound as never[]));
        return (row ?? null) as T | null;
      },
      async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: boolean; meta: Record<string, unknown> }> {
        const rows = statement.all(...(bound as never[]));
        return { results: rows as T[], success: true, meta: {} };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const rows = statement.all(...(bound as never[])) as Array<Record<string, unknown>>;
        return rows.map((r) => Object.values(r)) as T[];
      },
    };
    return stmt;
  }

  async batch(statements: Array<{ sql: string; params: unknown[] }>) {
    return statements.map((s) => {
      const info = this.db.prepare(s.sql).run(...(s.params as never[]));
      return { success: true, meta: { changes: Number(info.changes ?? 0), last_row_id: Number(info.lastInsertRowid ?? 0) } };
    });
  }

  /** Direct row access for assertions inside tests. */
  query<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
    return this.db.prepare(sql).all(...(params as never[])) as T[];
  }

  queryOne<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
    return this.db.prepare(sql).get(...(params as never[])) as T | undefined;
  }

  exec(sql: string, ...params: unknown[]): unknown {
    return (this.db.prepare(sql) as any).run(...(params as never[]));
  }
}
