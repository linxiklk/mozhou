import { all, get, nowIso, parseJson, run } from '../db.mjs';
import { AppError } from '../lib/errors.mjs';
import { cleanText } from '../lib/text.mjs';
import { requireUser, publicUser } from '../auth.mjs';
import { isSource } from '../adapters/registry.mjs';
import { bookFromRow, bookKey, decorateBooks, ensureCatalogBook, toInt } from './catalog.mjs';

export const DEFAULT_READER_SETTINGS = Object.freeze({
  theme: 'paper',
  fontSize: 20,
  lineHeight: 'normal',
  fontFamily: 'serif',
  width: 'normal',
});

const THEMES = new Set(['paper', 'sepia', 'green', 'dark']);
const LINE_HEIGHTS = new Set(['compact', 'normal', 'loose']);
const FONT_FAMILIES = new Set(['serif', 'sans']);
const WIDTHS = new Set(['narrow', 'normal', 'wide']);

export function sanitizeSettings(input, base = DEFAULT_READER_SETTINGS) {
  const result = { ...DEFAULT_READER_SETTINGS, ...(base || {}) };
  if (!input || typeof input !== 'object') return result;
  if (THEMES.has(input.theme)) result.theme = input.theme;
  if (LINE_HEIGHTS.has(input.lineHeight)) result.lineHeight = input.lineHeight;
  if (FONT_FAMILIES.has(input.fontFamily)) result.fontFamily = input.fontFamily;
  if (WIDTHS.has(input.width)) result.width = input.width;
  if (Number.isFinite(Number(input.fontSize))) {
    result.fontSize = Math.min(32, Math.max(16, Math.round(Number(input.fontSize))));
  }
  return result;
}

export function getUserSettings(userId) {
  const row = get('SELECT settings_json FROM users WHERE id = ?', Number(userId));
  return sanitizeSettings(parseJson(row?.settings_json, null));
}

export function updateUserSettings(userId, incoming) {
  const next = sanitizeSettings(incoming, getUserSettings(userId));
  run('UPDATE users SET settings_json = ? WHERE id = ?', JSON.stringify(next), Number(userId));
  return next;
}

function progressFromRow(row) {
  if (!row) return null;
  return {
    chapterId: String(row.chapter_id),
    chapterTitle: String(row.chapter_title || ''),
    chapterIndex: Number(row.chapter_index || 0),
    position: Number(row.position || 0),
    totalChapters: Number(row.total_chapters || 0),
    updatedAt: String(row.updated_at || ''),
  };
}

function getProgressMap(userId, keys = null) {
  let rows;
  if (Array.isArray(keys) && keys.length) {
    const placeholders = keys.map(() => '?').join(', ');
    rows = all(
      `SELECT * FROM reading_progress WHERE user_id = ? AND book_key IN (${placeholders})`,
      Number(userId),
      ...keys,
    );
  } else {
    rows = all('SELECT * FROM reading_progress WHERE user_id = ?', Number(userId));
  }
  return new Map(rows.map((row) => [row.book_key, progressFromRow(row)]));
}

function getOwnedLocalBook(userId, rawBookId) {
  const bookId = String(rawBookId || '').trim();
  const row = get(
    `SELECT b.* FROM books b JOIN imports i ON i.book_key = b.book_key AND i.user_id = ?
     WHERE b.source = 'local' AND b.source_id = ?`,
    Number(userId),
    bookId,
  );
  if (!row) throw new AppError('没有找到这本书，可能已被删除。', { status: 404, code: 'BOOK_NOT_FOUND' });
  return row;
}

function assertSource(source) {
  if (!isSource(source) && source !== 'local') {
    throw new AppError('暂不支持这个书源。', { status: 400, code: 'BAD_SOURCE' });
  }
}

function buildItems(userId, rows, progressMap) {
  const books = decorateBooks(
    rows.map((row) => bookFromRow(row)),
    { tagLimit: 3 },
  );
  return books.map((book, index) => {
    const row = rows[index];
    const key = bookKey(book.source, book.bookId);
    return {
      ...book,
      addedAt: row.added_at || null,
      progress: progressMap.get(key) || null,
    };
  });
}

export function getShelfItems(userId) {
  const rows = all(
    `SELECT b.*, s.added_at FROM shelf_items s JOIN books b ON b.book_key = s.book_key
     WHERE s.user_id = ? ORDER BY s.added_at DESC`,
    Number(userId),
  );
  return buildItems(userId, rows, getProgressMap(userId));
}

export function getProgressItems(userId) {
  const rows = all(
    `SELECT b.*, p.chapter_id, p.chapter_title, p.chapter_index, p.position,
            p.total_chapters AS progress_total, p.updated_at AS progress_updated_at,
            p.book_key AS progress_book_key, p.user_id AS progress_user_id
     FROM reading_progress p JOIN books b ON b.book_key = p.book_key
     WHERE p.user_id = ? ORDER BY p.updated_at DESC`,
    Number(userId),
  );
  const progressMap = new Map(
    rows.map((row) => [
      row.progress_book_key,
      progressFromRow({
        chapter_id: row.chapter_id,
        chapter_title: row.chapter_title,
        chapter_index: row.chapter_index,
        position: row.position,
        total_chapters: row.progress_total,
        updated_at: row.progress_updated_at,
      }),
    ]),
  );
  return buildItems(userId, rows, progressMap);
}

export async function addShelfItem(user, source, rawBookId) {
  requireUser(user);
  assertSource(source);
  const bookId = String(rawBookId || '').trim();
  if (source === 'local') getOwnedLocalBook(user.id, bookId);
  else await ensureCatalogBook(source, bookId);
  const key = bookKey(source, bookId);
  run(
    'INSERT INTO shelf_items (user_id, book_key, added_at) VALUES (?, ?, ?) ON CONFLICT(user_id, book_key) DO NOTHING',
    Number(user.id),
    key,
    nowIso(),
  );
  const row = get(
    `SELECT b.*, s.added_at FROM shelf_items s JOIN books b ON b.book_key = s.book_key
     WHERE s.user_id = ? AND s.book_key = ?`,
    Number(user.id),
    key,
  );
  if (!row) throw new AppError('加入书架失败，请稍后再试。', { status: 500, code: 'SHELF_FAILED' });
  const progressMap = getProgressMap(user.id, [key]);
  return buildItems(user.id, [row], progressMap)[0];
}

export function removeShelfItem(user, source, rawBookId) {
  requireUser(user);
  assertSource(source);
  const key = bookKey(source, String(rawBookId || '').trim());
  const result = run('DELETE FROM shelf_items WHERE user_id = ? AND book_key = ?', Number(user.id), key);
  return { removed: Number(result.changes) > 0 };
}

export async function saveProgress(user, payload = {}) {
  requireUser(user);
  const source = String(payload.source || '');
  assertSource(source);
  const bookId = String(payload.bookId || '').trim();
  if (!bookId) throw new AppError('缺少书籍编号。', { status: 400, code: 'BAD_BOOK' });
  if (source === 'local') getOwnedLocalBook(user.id, bookId);
  else await ensureCatalogBook(source, bookId);

  const chapterId = String(payload.chapterId || '').trim().slice(0, 80);
  if (!chapterId) throw new AppError('缺少章节编号。', { status: 400, code: 'BAD_CHAPTER' });
  const key = bookKey(source, bookId);
  const now = nowIso();
  const chapterTitle = cleanText(payload.chapterTitle, 120);
  const chapterIndex = toInt(payload.chapterIndex, 0);
  const position = toInt(payload.position, 1);
  const bookRow = get('SELECT * FROM books WHERE book_key = ?', key);
  const totalChapters = toInt(payload.totalChapters, toInt(bookRow?.total_chapters, 0));
  run(
    `INSERT INTO reading_progress (
       user_id, book_key, chapter_id, chapter_title, chapter_index, position, total_chapters, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, book_key) DO UPDATE SET
       chapter_id = excluded.chapter_id, chapter_title = excluded.chapter_title,
       chapter_index = excluded.chapter_index, position = excluded.position,
       total_chapters = excluded.total_chapters, updated_at = excluded.updated_at`,
    Number(user.id),
    key,
    chapterId,
    chapterTitle,
    chapterIndex,
    position,
    totalChapters,
    now,
  );
  return {
    bookKey: key,
    chapterId,
    chapterTitle,
    chapterIndex,
    position,
    totalChapters,
    updatedAt: now,
  };
}

export function removeProgress(user, source, rawBookId) {
  requireUser(user);
  assertSource(source);
  const key = bookKey(source, String(rawBookId || '').trim());
  const result = run('DELETE FROM reading_progress WHERE user_id = ? AND book_key = ?', Number(user.id), key);
  return { removed: Number(result.changes) > 0 };
}

export function cloudSync(user) {
  requireUser(user);
  const shelf = getShelfItems(user.id);
  const progress = getProgressItems(user.id);
  return {
    user: publicUser(user),
    shelf,
    progress,
    settings: getUserSettings(user.id),
    stats: {
      shelfCount: shelf.length,
      progressCount: progress.length,
    },
  };
}
