import { createRequire } from 'module';
import type { DatabaseSync as NodeDatabaseSync } from 'node:sqlite';

const nodeRequire = createRequire(
  typeof __filename !== 'undefined' ? __filename : process.cwd() + '/index.js'
);
const { DatabaseSync, backup } = nodeRequire('node:sqlite') as typeof import('node:sqlite');

export interface RunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface StatementCompat {
  run(...params: unknown[]): RunResult;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqliteDatabase {
  readonly open: boolean;
  exec(sql: string): void;
  pragma(sql: string): unknown;
  prepare(sql: string): StatementCompat;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
  backup(destPath: string): Promise<number>;
  close(): void;
}

function normalizeValue(v: unknown): unknown {
  if (v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === null) {
    return { ...(v as Record<string, unknown>) };
  }
  return v;
}

class CompatWrapper implements SqliteDatabase {
  private txDepth = 0;

  constructor(private readonly inner: NodeDatabaseSync) {}

  get open(): boolean {
    return this.inner.isOpen;
  }

  exec(sql: string): void {
    this.inner.exec(sql);
  }

  pragma(str: string): unknown {
    return this.inner.prepare(`PRAGMA ${str}`).all();
  }

  prepare(sql: string): StatementCompat {
    const stmt = this.inner.prepare(sql);
    return {
      run: (...params: unknown[]): RunResult => {
        const res = stmt.run(...(params as never[]));
        return {
          changes: Number(res.changes),
          lastInsertRowid: Number(res.lastInsertRowid),
        };
      },
      get: (...params: unknown[]): unknown => {
        return normalizeValue(stmt.get(...(params as never[])));
      },
      all: (...params: unknown[]): unknown[] => {
        return stmt.all(...(params as never[])).map(normalizeValue);
      },
    };
  }

  transaction<T extends (...args: never[]) => unknown>(fn: T): T {
    const wrapper = ((...args: Parameters<T>) => {
      const spName = `sp_${this.txDepth}`;
      const isOuter = this.txDepth === 0;
      this.txDepth++;
      this.inner.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${spName}`);
      try {
        const result = fn(...args);
        this.inner.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${spName}`);
        return result;
      } catch (err) {
        try {
          this.inner.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${spName}`);
          if (!isOuter) this.inner.exec(`RELEASE SAVEPOINT ${spName}`);
        } catch {
          // ignore rollback cleanup failure
        }
        throw err;
      } finally {
        this.txDepth--;
      }
    }) as T;
    return wrapper;
  }

  async backup(destPath: string): Promise<number> {
    return backup(this.inner, destPath);
  }

  close(): void {
    if (this.inner.isOpen) {
      this.inner.close();
    }
  }
}

export function openSqliteDatabase(
  dbPath: string,
  options: { readonly?: boolean } = {}
): SqliteDatabase {
  const inner = new DatabaseSync(dbPath, {
    readOnly: Boolean(options.readonly),
  });
  return new CompatWrapper(inner);
}
