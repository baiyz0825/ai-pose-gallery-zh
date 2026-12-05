import Database from 'better-sqlite3';
import { applySchemaMigrations } from './migrations.js';

export type SqliteDatabase = Database.Database;

const UTC_ISO_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

export function utcNow(): string {
  return new Date().toISOString();
}

export function assertUtcIso(value: string, fieldName: string): void {
  const match = UTC_ISO_PATTERN.exec(value);
  if (!match) throw new Error(`${fieldName} must be a valid UTC ISO timestamp ending in Z`);

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const daysInMonth = month === 2
    ? (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28)
    : ([4, 6, 9, 11].includes(month) ? 30 : 31);

  if (
    month < 1 || month > 12 ||
    day < 1 || day > daysInMonth ||
    hour > 23 || minute > 59 || second > 59
  ) {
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
