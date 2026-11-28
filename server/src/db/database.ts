import fs from 'node:fs';
import Database from 'better-sqlite3';

const INITIAL_SCHEMA_VERSION = 1;
const INITIAL_SCHEMA_NAME = 'initial_business_schema';
const schemaSql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

export type SqliteDatabase = Database.Database;

export function utcNow(): string {
  return new Date().toISOString();
}

function applySchemaMigration(database: SqliteDatabase): void {
  const apply = database.transaction(() => {
    const existing = database
      .prepare('SELECT version, name FROM schema_migrations WHERE version = ?')
      .get(INITIAL_SCHEMA_VERSION) as { version: number; name: string } | undefined;

    if (existing) {
      if (existing.name !== INITIAL_SCHEMA_NAME) {
        throw new Error(
          `Schema migration ${INITIAL_SCHEMA_VERSION} has name ${existing.name}, expected ${INITIAL_SCHEMA_NAME}`,
        );
      }
      return;
    }

    database
      .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
      .run(INITIAL_SCHEMA_VERSION, INITIAL_SCHEMA_NAME, utcNow());
  });

  apply();
}

export function createDatabase(databasePath = ':memory:'): SqliteDatabase {
  const database = new Database(databasePath);
  database.pragma('foreign_keys = ON');
  database.pragma('busy_timeout = 5000');

  if (databasePath !== ':memory:' && !databasePath.startsWith('file::memory:')) {
    database.pragma('journal_mode = WAL');
  }

  database.exec(schemaSql);
  applySchemaMigration(database);
  return database;
}
