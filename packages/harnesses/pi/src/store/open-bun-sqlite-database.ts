/* oxlint-disable typescript/no-unnecessary-type-parameters -- a row's type is the one the caller's statement names, which only the caller knows */
import { Database } from 'bun:sqlite';
import type { SQLQueryBindings } from 'bun:sqlite';
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from '@earendil-works/chord/sqlite';

// A writer waits this long for another connection's lock before its statement fails.
const BUSY_TIMEOUT_MS = 5000;

type RunOperation = <T>(operation: () => T) => Promise<T>;

// pi-durable's SQLite database over bun:sqlite. Every call waits for the calls and the transaction
// before it, so a transaction's statements never interleave with another caller's.
export function openBunSqliteDatabase(path: string): SqliteDatabase {
  const database = new Database(path, { create: true });

  database.run('PRAGMA journal_mode = WAL');
  database.run('PRAGMA synchronous = NORMAL');
  database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);

  let tail = Promise.resolve();

  const runInTurn = async <T>(operation: () => T | Promise<T>): Promise<T> => {
    const previous = tail;
    const done = Promise.withResolvers<void>();

    tail = done.promise;

    try {
      await previous;

      return await operation();
    } finally {
      done.resolve();
    }
  };

  const runTransaction = async <T>(work: (transaction: SqliteExecutor) => Promise<T>) => {
    const scope = { isActive: true };

    const runWhileActive: RunOperation = (operation) =>
      new Promise((resolve) => {
        if (!scope.isActive) {
          throw new Error('the SQLite transaction handle is no longer active');
        }

        resolve(operation());
      });

    database.run('BEGIN IMMEDIATE');

    try {
      const result = await work(buildExecutor(database, runWhileActive));

      scope.isActive = false;

      database.run('COMMIT');

      return result;
    } catch (error) {
      scope.isActive = false;

      try {
        database.run('ROLLBACK');
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'the SQLite transaction failed, and so did its rollback',
          { cause: rollbackError },
        );
      }

      throw error;
    }
  };

  return {
    ...buildExecutor(database, runInTurn),
    transaction: (work) => runInTurn(() => runTransaction(work)),
    close: () =>
      runInTurn(() => {
        try {
          database.run('PRAGMA wal_checkpoint(TRUNCATE)');
        } finally {
          database.close();
        }
      }),
  };
}

function buildExecutor(database: Database, runOperation: RunOperation): SqliteExecutor {
  const readRows = <T extends object>(sql: string, params: readonly SqliteValue[]): T[] =>
    database
      .query(sql)
      .all(...toBindings(params))
      .filter((row) => isRow<T>(row));

  const readRow = <T extends object>(
    sql: string,
    params: readonly SqliteValue[],
  ): T | undefined => {
    const row = database.query(sql).get(...toBindings(params));

    return isRow<T>(row) ? row : undefined;
  };

  return {
    exec: (sql) =>
      runOperation(() => {
        database.run(sql);
      }),
    run: (sql, ...params) =>
      runOperation(() => {
        database.query(sql).run(...toBindings(params));
      }),
    runCounted: (sql, ...params) =>
      runOperation(() => database.query(sql).run(...toBindings(params)).changes),

    // bun:sqlite reads no row as null, where pi-durable reads undefined.
    get: (sql, ...params) => runOperation(() => readRow(sql, params)),
    all: (sql, ...params) => runOperation(() => readRows(sql, params)),
  };
}

function toBindings(params: readonly SqliteValue[]): SQLQueryBindings[] {
  return [...params];
}

// pi-durable names each row's columns in its own statements, so a row has the shape it asks for.
function isRow<T extends object>(row: unknown): row is T {
  return typeof row === 'object' && row !== null;
}
