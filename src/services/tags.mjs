import { all, get, nowIso, run, tx } from '../db.mjs';
import { AppError } from '../lib/errors.mjs';
import { requireUser } from '../auth.mjs';
import { isSource } from '../adapters/registry.mjs';
import { bookFromRow, bookKey, decorateBooks, ensureCatalogBook } from './catalog.mjs';

const MAX_TAGS_PER_BOOK = 30;
const MAX_TAG_LENGTH = 20;

export function normalizeTagName(input) {
  let raw = String(input ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#+\s*/, '')
    .trim();
  if (!raw) throw new AppError('标签不能为空。', { status: 400, code: 'INVALID_TAG' });
  raw = raw.normalize('NFKC');
  const chars = Array.from(raw);
  if (chars.length > MAX_TAG_LENGTH) {
    throw new AppError(`标签最多 ${MAX_TAG_LENGTH} 个字符。`, { status: 400, code: 'TAG_TOO_LONG' });
  }
  if (!/[\p{L}\p{N}]/u.test(raw)) {
    throw new AppError('标签里至少要有一个文字或数字。', { status: 400, code: 'INVALID_TAG' });
  }
  return { name: raw, normalized: raw.toLowerCase() };
}

function assertExternalRef(source, rawBookId) {
  if (source === 'local') {
    throw new AppError('本地导入的书是私人书架内容，不参与公开标签。', {
      status: 400,
      code: 'LOCAL_NOT_TAGGABLE',
    });
  }
  if (!isSource(source)) {
    throw new AppError('暂不支持这个书源。', { status: 400, code: 'BAD_SOURCE' });
  }
  return { source, bookId: String(rawBookId || '').trim() };
}

function mapTagRow(row) {
  const myVote = Number(row.my_vote) === 1 ? 1 : Number(row.my_vote) === -1 ? -1 : 0;
  return {
    bookTagId: Number(row.book_tag_id),
    id: Number(row.tag_id),
    name: String(row.name),
    agreeCount: Number(row.agree_count || 0),
    disagreeCount: Number(row.disagree_count || 0),
    myVote,
    createdAt: String(row.created_at || ''),
    createdBy: String(row.creator_name || '读者'),
  };
}

export function listBookTags(source, rawBookId, userId = null) {
  const { source: safeSource, bookId } = assertExternalRef(source, rawBookId);
  const key = bookKey(safeSource, bookId);
  const rows = all(
    `SELECT bt.id AS book_tag_id, bt.created_at, t.id AS tag_id, t.name, u.name AS creator_name,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = 1) AS agree_count,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = -1) AS disagree_count,
            (SELECT v.vote FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.user_id = ?) AS my_vote
     FROM book_tags bt
     JOIN tags t ON t.id = bt.tag_id
     LEFT JOIN users u ON u.id = bt.created_by
     WHERE bt.book_key = ?
     ORDER BY agree_count DESC, disagree_count ASC, bt.created_at ASC, bt.id ASC`,
    Number(userId) || 0,
    key,
  );
  return rows.map(mapTagRow);
}

export async function addBookTag(user, source, rawBookId, rawTagName) {
  requireUser(user);
  const { source: safeSource, bookId } = assertExternalRef(source, rawBookId);
  const tagName = normalizeTagName(rawTagName);
  const book = await ensureCatalogBook(safeSource, bookId);
  const key = bookKey(book.source, book.bookId);
  const now = nowIso();

  const bookTagId = tx(() => {
    let tag = get('SELECT * FROM tags WHERE normalized = ?', tagName.normalized);
    if (!tag) {
      const result = run(
        'INSERT INTO tags (normalized, name, created_by, created_at) VALUES (?, ?, ?, ?)',
        tagName.normalized,
        tagName.name,
        user.id,
        now,
      );
      tag = get('SELECT * FROM tags WHERE id = ?', Number(result.lastInsertRowid));
    }

    const existing = get(
      'SELECT id FROM book_tags WHERE book_key = ? AND tag_id = ?',
      key,
      Number(tag.id),
    );
    if (existing) {
      throw new AppError('这本书已经有这个标签了，可以直接为它投票。', {
        status: 409,
        code: 'TAG_EXISTS',
        extra: { bookTagId: Number(existing.id) },
      });
    }

    const count = get('SELECT COUNT(*) AS total FROM book_tags WHERE book_key = ?', key);
    if (Number(count.total) >= MAX_TAGS_PER_BOOK) {
      throw new AppError(`一本书最多添加 ${MAX_TAGS_PER_BOOK} 个标签，可以先给已有标签投票。`, {
        status: 400,
        code: 'TAG_LIMIT',
      });
    }

    const inserted = run(
      'INSERT INTO book_tags (book_key, tag_id, created_by, created_at) VALUES (?, ?, ?, ?)',
      key,
      Number(tag.id),
      user.id,
      now,
    );
    const newBookTagId = Number(inserted.lastInsertRowid);
    run(
      'INSERT INTO tag_votes (book_tag_id, user_id, vote, created_at) VALUES (?, ?, 1, ?)',
      newBookTagId,
      user.id,
      now,
    );
    return newBookTagId;
  });

  return { bookTagId, tags: listBookTags(safeSource, book.bookId, user.id) };
}

export function voteBookTag(user, source, rawBookId, rawBookTagId, rawVote) {
  requireUser(user);
  const { source: safeSource, bookId } = assertExternalRef(source, rawBookId);
  const vote = Number(rawVote);
  if (![1, -1, 0].includes(vote)) {
    throw new AppError('投票只能是同意、反对或取消。', { status: 400, code: 'INVALID_VOTE' });
  }
  const bookTagId = Number(rawBookTagId);
  if (!Number.isInteger(bookTagId) || bookTagId <= 0) {
    throw new AppError('没有找到这个标签。', { status: 404, code: 'TAG_NOT_FOUND' });
  }
  const key = bookKey(safeSource, bookId);
  const row = get('SELECT * FROM book_tags WHERE id = ? AND book_key = ?', bookTagId, key);
  if (!row) {
    throw new AppError('没有找到这个标签。', { status: 404, code: 'TAG_NOT_FOUND' });
  }
  tx(() => {
    if (vote === 0) {
      run('DELETE FROM tag_votes WHERE book_tag_id = ? AND user_id = ?', bookTagId, user.id);
    } else {
      run(
        `INSERT INTO tag_votes (book_tag_id, user_id, vote, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(book_tag_id, user_id) DO UPDATE SET
           vote = excluded.vote, created_at = excluded.created_at`,
        bookTagId,
        user.id,
        vote,
        nowIso(),
      );
    }
  });
  return { tags: listBookTags(safeSource, bookId, user.id) };
}

export function listPopularTags({ q = '', limit = 30 } = {}) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
  const query = String(q || '').trim().normalize('NFKC').toLowerCase();
  const where = query ? 'WHERE instr(t.normalized, ?) > 0' : '';
  const params = [];
  if (query) params.push(query);
  params.push(safeLimit);
  const rows = all(
    `SELECT t.id, t.name, t.normalized,
            COUNT(DISTINCT bt.book_key) AS book_count,
            COALESCE(SUM((SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = 1)), 0) AS agree_count,
            COALESCE(SUM((SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = -1)), 0) AS disagree_count
     FROM tags t JOIN book_tags bt ON bt.tag_id = t.id
     ${where}
     GROUP BY t.id
     ORDER BY agree_count DESC, book_count DESC, t.normalized ASC
     LIMIT ?`,
    ...params,
  );
  return {
    tags: rows.map((row) => ({
      id: Number(row.id),
      name: String(row.name),
      normalized: String(row.normalized),
      bookCount: Number(row.book_count || 0),
      agreeCount: Number(row.agree_count || 0),
      disagreeCount: Number(row.disagree_count || 0),
    })),
  };
}

export function searchBooksByTags({ tags, mode = 'all', limit = 48 }) {
  const rawList = Array.isArray(tags) ? tags : String(tags || '').split(/[,，]/);
  const requested = [];
  const seen = new Set();
  for (const raw of rawList) {
    const text = String(raw || '').trim();
    if (!text) continue;
    let normalized;
    try {
      normalized = normalizeTagName(text).normalized;
    } catch {
      continue;
    }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    requested.push(normalized);
  }
  if (!requested.length) {
    throw new AppError('请至少提供一个标签。', { status: 400, code: 'EMPTY_TAGS' });
  }
  if (requested.length > 5) {
    throw new AppError('一次最多按 5 个标签查书。', { status: 400, code: 'TOO_MANY_TAGS' });
  }
  const safeMode = mode === 'any' ? 'any' : 'all';
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 48));
  const placeholders = requested.map(() => '?').join(', ');
  const tagRows = all(`SELECT * FROM tags WHERE normalized IN (${placeholders})`, ...requested);
  if (!tagRows.length) {
    return { tags: [], missing: requested, mode: safeMode, books: [], total: 0 };
  }
  const foundNormalized = new Set(tagRows.map((tag) => String(tag.normalized)));
  const missing = requested.filter((name) => !foundNormalized.has(name));
  const tagIds = tagRows.map((tag) => Number(tag.id));
  const tagIdPlaceholders = tagIds.map(() => '?').join(', ');

  const matches = all(
    `SELECT bt.book_key, bt.id AS book_tag_id, t.id AS tag_id, t.name, t.normalized,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = 1) AS agree_count,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = -1) AS disagree_count
     FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
     WHERE bt.tag_id IN (${tagIdPlaceholders})`,
    ...tagIds,
  );

  const perBook = new Map();
  for (const row of matches) {
    const entry = perBook.get(row.book_key) || [];
    entry.push({
      id: Number(row.tag_id),
      name: String(row.name),
      normalized: String(row.normalized),
      agreeCount: Number(row.agree_count || 0),
      disagreeCount: Number(row.disagree_count || 0),
    });
    perBook.set(row.book_key, entry);
  }

  const requiredCount = safeMode === 'all' ? requested.length : 1;
  const matched = [...perBook.entries()]
    .filter(([, list]) => new Set(list.map((tag) => tag.normalized)).size >= requiredCount)
    .map(([key, list]) => ({
      key,
      list: list.sort(
        (a, b) =>
          b.agreeCount - a.agreeCount ||
          a.disagreeCount - b.disagreeCount ||
          a.name.localeCompare(b.name, 'zh-Hans-CN'),
      ),
      agreeSum: list.reduce((sum, tag) => sum + tag.agreeCount, 0),
    }));

  if (!matched.length) {
    return {
      tags: tagRows.map((row) => ({ id: Number(row.id), name: row.name, normalized: row.normalized })),
      missing,
      mode: safeMode,
      books: [],
      total: 0,
    };
  }

  const keys = matched.map((item) => item.key);
  const keyPlaceholders = keys.map(() => '?').join(', ');
  const bookRows = all(`SELECT * FROM books WHERE book_key IN (${keyPlaceholders})`, ...keys);
  const bookMap = new Map(bookRows.map((row) => [row.book_key, bookFromRow(row)]));
  const matchMap = new Map(matched.map((item) => [item.key, item]));
  const books = decorateBooks(
    keys.map((key) => bookMap.get(key)).filter(Boolean),
    { tagLimit: 3 },
  ).map((book) => {
    const item = matchMap.get(bookKey(book.source, book.bookId));
    return { ...book, matchedTags: item ? item.list : [] };
  });

  books.sort(
    (a, b) =>
      (matchMap.get(bookKey(b.source, b.bookId))?.agreeSum || 0) -
        (matchMap.get(bookKey(a.source, a.bookId))?.agreeSum || 0) ||
      b.readers - a.readers ||
      a.title.localeCompare(b.title, 'zh-Hans-CN'),
  );

  return {
    tags: tagRows.map((row) => ({ id: Number(row.id), name: row.name, normalized: row.normalized })),
    missing,
    mode: safeMode,
    books: books.slice(0, safeLimit),
    total: books.length,
  };
}
