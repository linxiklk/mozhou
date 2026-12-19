import { all, get, nowIso, parseJson, run } from '../db.mjs';
import { AppError } from '../lib/errors.mjs';
import { cleanText, unique } from '../lib/text.mjs';
import { officialBookUrl, sourceMeta } from '../lib/sources.mjs';
import { ADAPTERS, getAdapter, isSource } from '../adapters/registry.mjs';

export function bookKey(source, sourceId) {
  return `${source}:${sourceId}`;
}

export function parseBookKey(key) {
  const index = String(key || '').indexOf(':');
  if (index <= 0) return null;
  return { source: key.slice(0, index), bookId: key.slice(index + 1) };
}

function toInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

function normalizeTags(tags) {
  return unique(
    (Array.isArray(tags) ? tags : [])
      .map((tag) => cleanText(tag, 30))
      .filter(Boolean),
  ).slice(0, 24);
}

export function bookFromRow(row) {
  if (!row) return null;
  const meta = sourceMeta(row.source);
  const isLocal = row.source === 'local';
  return {
    source: row.source,
    sourceName: isLocal ? '本地导入' : meta.name,
    bookId: String(row.source_id),
    title: String(row.title),
    author: String(row.author || '佚名'),
    cover: row.cover || null,
    intro: String(row.intro || ''),
    category: String(row.category || ''),
    tags: normalizeTags(parseJson(row.platform_tags, [])),
    status: String(row.status || ''),
    words: String(row.words || ''),
    wordCount: row.word_count == null ? null : Number(row.word_count),
    popularity: String(row.popularity || ''),
    freeCount: Number(row.free_count || 0),
    totalChapters: Number(row.total_chapters || 0),
    paidCount: Number(row.paid_count || 0),
    isFullyFree: Number(row.paid_count || 0) === 0 && Number(row.total_chapters || 0) > 0,
    readable: Boolean(row.readable),
    isLocal,
    officialUrl: String(row.official_url || ''),
    firstChapterId: row.first_chapter_id == null ? null : String(row.first_chapter_id),
  };
}

export function upsertBookFromAdapter(detail) {
  const source = String(detail?.source || '');
  const sourceId = String(detail?.bookId || '');
  if (!isSource(source) || !sourceId) {
    throw new AppError('书源信息不完整。', { status: 400, code: 'BAD_BOOK' });
  }
  const adapter = getAdapter(source);
  const key = bookKey(source, sourceId);
  const now = nowIso();
  const cover = detail.cover && /^\/api\/image\?/.test(String(detail.cover)) ? String(detail.cover) : null;
  const title = cleanText(detail.title, 120) || '未命名';
  const existing = get('SELECT * FROM books WHERE book_key = ?', key);
  const freeCount = toInt(detail.freeCount, 0);
  const totalChapters = toInt(detail.totalChapters, 0);
  const paidCount = toInt(detail.paidCount, 0);
  const tags = normalizeTags(detail.tags);
  const readable = adapter.capabilities.readable ? 1 : 0;

  run(
    `INSERT INTO books (
       book_key, source, source_id, title, author, cover, intro, category, platform_tags,
       status, words, word_count, popularity, free_count, total_chapters, paid_count,
       readable, official_url, first_chapter_id, extra_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(book_key) DO UPDATE SET
       title = excluded.title, author = excluded.author, cover = excluded.cover,
       intro = excluded.intro, category = excluded.category, platform_tags = excluded.platform_tags,
       status = excluded.status, words = excluded.words, word_count = excluded.word_count,
       popularity = excluded.popularity, free_count = excluded.free_count,
       total_chapters = excluded.total_chapters, paid_count = excluded.paid_count,
       readable = excluded.readable, official_url = excluded.official_url,
       first_chapter_id = excluded.first_chapter_id, extra_json = excluded.extra_json,
       updated_at = excluded.updated_at`,
    key,
    source,
    sourceId,
    title,
    cleanText(detail.author, 60) || '佚名',
    cover || existing?.cover || null,
    cleanText(detail.intro, 2000),
    cleanText(detail.category, 80),
    JSON.stringify(tags),
    cleanText(detail.status, 20),
    cleanText(detail.words, 24),
    detail.wordCount == null ? null : toInt(detail.wordCount, 0),
    cleanText(detail.popularity, 80),
    freeCount,
    totalChapters,
    paidCount,
    readable,
    officialBookUrl(source, sourceId),
    detail.firstChapterId == null ? existing?.first_chapter_id ?? null : String(detail.firstChapterId),
    JSON.stringify({ isVip: detail.isVip ?? null, score: detail.score ?? '', platform: source }),
    existing?.created_at || now,
    now,
  );
  return bookFromRow(get('SELECT * FROM books WHERE book_key = ?', key));
}

export async function ensureCatalogBook(source, sourceId) {
  const id = String(sourceId || '').trim();
  if (!isSource(source)) {
    throw new AppError('暂不支持这个书源。', { status: 400, code: 'BAD_SOURCE' });
  }
  if (!id || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) {
    throw new AppError('书籍编号不正确。', { status: 400, code: 'BAD_BOOK' });
  }
  const key = bookKey(source, id);
  const existing = get('SELECT * FROM books WHERE book_key = ?', key);
  if (existing) return bookFromRow(existing);
  const adapter = getAdapter(source);
  let detail;
  try {
    detail = await adapter.getBookDetail(id);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('暂时拿不到这本书的资料，请稍后再试。', {
      status: 502,
      code: 'UPSTREAM_UNAVAILABLE',
      extra: { detail: String(error?.message || error).slice(0, 160) },
    });
  }
  return upsertBookFromAdapter(detail);
}

function getBookRowsByKeys(keys) {
  if (!keys.length) return new Map();
  const placeholders = keys.map(() => '?').join(', ');
  const rows = all(`SELECT * FROM books WHERE book_key IN (${placeholders})`, ...keys);
  return new Map(rows.map((row) => [row.book_key, row]));
}

function getTopTagsByKeys(keys, limit = 3) {
  const map = new Map();
  if (!keys.length) return map;
  const placeholders = keys.map(() => '?').join(', ');
  const rows = all(
    `SELECT bt.book_key, bt.id AS book_tag_id, t.id AS tag_id, t.name,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = 1) AS agree_count,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = -1) AS disagree_count
     FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
     WHERE bt.book_key IN (${placeholders})`,
    ...keys,
  );
  for (const row of rows) {
    const list = map.get(row.book_key) || [];
    list.push({
      bookTagId: Number(row.book_tag_id),
      id: Number(row.tag_id),
      name: row.name,
      agreeCount: Number(row.agree_count || 0),
      disagreeCount: Number(row.disagree_count || 0),
    });
    map.set(row.book_key, list);
  }
  for (const [key, list] of map.entries()) {
    list.sort(
      (a, b) =>
        b.agreeCount - a.agreeCount ||
        a.disagreeCount - b.disagreeCount ||
        a.name.localeCompare(b.name, 'zh-Hans-CN'),
    );
    map.set(key, list.slice(0, limit));
  }
  return map;
}

function getReaderCountsByKeys(keys) {
  const map = new Map();
  if (!keys.length) return map;
  const placeholders = keys.map(() => '?').join(', ');
  const rows = all(
    `SELECT book_key, COUNT(*) AS readers FROM book_readers
     WHERE book_key IN (${placeholders}) GROUP BY book_key`,
    ...keys,
  );
  rows.forEach((row) => map.set(row.book_key, Number(row.readers || 0)));
  return map;
}

/**
 * 给书城列表/详情补充社区标签与阅读人数。
 */
export function decorateBooks(books, { tagLimit = 3 } = {}) {
  const list = (Array.isArray(books) ? books : []).filter(Boolean);
  if (!list.length) return [];
  const keys = [...new Set(list.map((book) => bookKey(book.source, book.bookId)))];
  const tags = getTopTagsByKeys(keys, tagLimit);
  const counts = getReaderCountsByKeys(keys);
  return list.map((book) => {
    const key = bookKey(book.source, book.bookId);
    return {
      ...book,
      topTags: tags.get(key) || [],
      readers: counts.get(key) || 0,
    };
  });
}

export function decorateBook(book, options) {
  return decorateBooks(book ? [book] : [], options)[0] || null;
}

export function recordBookOpen(key, readerKey) {
  const now = nowIso();
  run(
    `INSERT INTO book_readers (book_key, reader_key, first_read_at, last_read_at, opens)
     VALUES (?, ?, ?, ?, 1)
     ON CONFLICT(book_key, reader_key) DO UPDATE SET
       last_read_at = excluded.last_read_at,
       opens = book_readers.opens + 1`,
    key,
    readerKey,
    now,
    now,
  );
}

export { toInt };
