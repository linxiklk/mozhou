import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { COVER_CACHE_DIR, DB_PATH, STORAGE_DIR, UPLOADS_DIR } from './config.mjs';

mkdirSync(STORAGE_DIR, { recursive: true });
mkdirSync(UPLOADS_DIR, { recursive: true });
mkdirSync(COVER_CACHE_DIR, { recursive: true });
mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');
db.exec('PRAGMA synchronous = NORMAL');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  settings_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS books (
  book_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '佚名',
  cover TEXT,
  intro TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  platform_tags TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT '',
  words TEXT NOT NULL DEFAULT '',
  word_count INTEGER,
  popularity TEXT NOT NULL DEFAULT '',
  free_count INTEGER NOT NULL DEFAULT 0,
  total_chapters INTEGER NOT NULL DEFAULT 0,
  paid_count INTEGER NOT NULL DEFAULT 0,
  readable INTEGER NOT NULL DEFAULT 0,
  official_url TEXT NOT NULL DEFAULT '',
  first_chapter_id TEXT,
  extra_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_books_source ON books(source, updated_at);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  normalized TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS book_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  book_key TEXT NOT NULL REFERENCES books(book_key) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (book_key, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags(tag_id);
CREATE INDEX IF NOT EXISTS idx_book_tags_book ON book_tags(book_key);

CREATE TABLE IF NOT EXISTS tag_votes (
  book_tag_id INTEGER NOT NULL REFERENCES book_tags(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (book_tag_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tag_votes_user ON tag_votes(user_id);

CREATE TABLE IF NOT EXISTS shelf_items (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_key TEXT NOT NULL REFERENCES books(book_key) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (user_id, book_key)
);

CREATE TABLE IF NOT EXISTS reading_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_key TEXT NOT NULL REFERENCES books(book_key) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  chapter_index INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  total_chapters INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, book_key)
);
CREATE INDEX IF NOT EXISTS idx_progress_user_time ON reading_progress(user_id, updated_at);

CREATE TABLE IF NOT EXISTS book_readers (
  book_key TEXT NOT NULL REFERENCES books(book_key) ON DELETE CASCADE,
  reader_key TEXT NOT NULL,
  first_read_at TEXT NOT NULL,
  last_read_at TEXT NOT NULL,
  opens INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (book_key, reader_key)
);
CREATE INDEX IF NOT EXISTS idx_readers_last ON book_readers(last_read_at);

CREATE TABLE IF NOT EXISTS imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_key TEXT NOT NULL REFERENCES books(book_key) ON DELETE CASCADE,
  filename TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT 'txt',
  size INTEGER NOT NULL DEFAULT 0,
  chapter_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_imports_user ON imports(user_id, created_at);

CREATE TABLE IF NOT EXISTS local_chapters (
  book_key TEXT NOT NULL REFERENCES books(book_key) ON DELETE CASCADE,
  id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  title TEXT NOT NULL,
  paragraphs_json TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (book_key, id)
);
CREATE INDEX IF NOT EXISTS idx_local_chapters_order ON local_chapters(book_key, idx);
`;

db.exec(SCHEMA);

export function nowIso() {
  return new Date().toISOString();
}

export function all(sql, ...params) {
  return db.prepare(sql).all(...params);
}

export function get(sql, ...params) {
  return db.prepare(sql).get(...params);
}

export function run(sql, ...params) {
  return db.prepare(sql).run(...params);
}

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw error;
  }
}

export function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
