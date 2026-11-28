import fs from 'node:fs';
import Database from 'better-sqlite3';

const INITIAL_SCHEMA_VERSION = 1;
const INITIAL_SCHEMA_NAME = 'initial_business_schema';
const schemaSql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

type SchemaMigrationDefinition = {
  version: number;
  name: string;
  sql: string;
};

const migrations: SchemaMigrationDefinition[] = [
  { version: INITIAL_SCHEMA_VERSION, name: INITIAL_SCHEMA_NAME, sql: schemaSql },
];

export type SqliteDatabase = Database.Database;

const UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

export function utcNow(): string {
  return new Date().toISOString();
}

export function assertUtcIso(value: string, fieldName: string): void {
  if (!UTC_ISO_PATTERN.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${fieldName} must be a valid UTC ISO timestamp ending in Z`);
  }
}

function applySchemaMigrations(database: SqliteDatabase): void {
  const apply = database.transaction(() => {
    for (const migration of migrations.sort((left, right) => left.version - right.version)) {
      const existing = database
        .prepare('SELECT version, name FROM schema_migrations WHERE version = ?')
        .get(migration.version) as { version: number; name: string } | undefined;

      if (existing) {
        if (existing.name !== migration.name) {
          throw new Error(
            `Schema migration ${migration.version} has name ${existing.name}, expected ${migration.name}`,
          );
        }
        continue;
      }

      database.exec(migration.sql);
      database
        .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, migration.name, utcNow());
    }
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

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
  applySchemaMigrations(database);
  return database;
}
