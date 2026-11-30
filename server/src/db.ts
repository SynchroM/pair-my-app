import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type RelayDatabase = Database.Database;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pairings (
  pair_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  desktop_token TEXT NOT NULL UNIQUE,
  mobile_token TEXT NOT NULL UNIQUE,
  desktop_name TEXT NOT NULL,
  mobile_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pairings_last_seen_at ON pairings (last_seen_at);
CREATE INDEX IF NOT EXISTS idx_pairings_app_id ON pairings (app_id);
`;

export function createDatabase(dbPath: string): RelayDatabase {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  return db;
}

export function isDatabaseHealthy(db: RelayDatabase): boolean {
  if (!db.open) {
    return false;
  }

  try {
    db.prepare('SELECT 1').get();
    return true;
  } catch {
    return false;
  }
}
