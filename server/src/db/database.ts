import Database from 'better-sqlite3';
import { applySchemaMigrations } from './migrations.js';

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
  applySchemaMigrations(database, utcNow);
  return database;
}
