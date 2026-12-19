import { all, get } from '../db.mjs';
import { AppError } from '../lib/errors.mjs';
import { bookFromRow, decorateBooks } from './catalog.mjs';
import { normalizeTagName } from './tags.mjs';

export const TOTAL_ALGORITHM = {
  title: '阅读总榜',
  metric: '去重阅读人数',
  rule: '按在墨舟打开过正文的去重读者数从高到低排序；同一账号或同一设备多次阅读只计 1 人。读者数相同时，依次比较近 7 日活跃读者、章节打开次数和最近阅读时间。',
  notes: '只统计可在墨舟阅读的书源（番茄小说、起点中文网的官方免费章节）；仅打开过详情或搜索不会计入阅读人数。',
};

export const TAG_ALGORITHM = {
  title: '标签榜',
  metric: '标签同意票数',
  rule: '在所选标签下，按每本书获得的“同意”票数从高到低排序；同意票相同时，依次比较反对票更少、阅读人数更多、最近阅读时间更晚的书。',
  notes: '每个账号对同一本书的同一标签只能投一票（同意、反对或取消）；新增标签会自动视为创建者投了一张同意票。',
};

function clampLimit(value, fallback = 50) {
  return Math.min(100, Math.max(1, Number(value) || fallback));
}

function attachStats(rows) {
  const decorated = decorateBooks(
    rows.map((row) => bookFromRow(row)),
    { tagLimit: 3 },
  );
  return decorated.map((book, index) => {
    const row = rows[index];
    return {
      rank: index + 1,
      ...book,
      readers: Number(row.readers || 0),
      weekReaders: Number(row.week_readers || 0),
      opens: Number(row.opens || 0),
      lastReadAt: row.last_read_at || null,
    };
  });
}

export function totalRanking({ limit = 50 } = {}) {
  const safeLimit = clampLimit(limit);
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const rows = all(
    `SELECT b.*,
            COUNT(br.reader_key) AS readers,
            COALESCE(SUM(CASE WHEN br.last_read_at >= ? THEN 1 ELSE 0 END), 0) AS week_readers,
            COALESCE(SUM(br.opens), 0) AS opens,
            MAX(br.last_read_at) AS last_read_at
     FROM books b JOIN book_readers br ON br.book_key = b.book_key
     WHERE b.readable = 1 AND b.source <> 'local'
     GROUP BY b.book_key
     ORDER BY readers DESC, week_readers DESC, opens DESC, last_read_at DESC, b.title COLLATE NOCASE ASC
     LIMIT ?`,
    weekAgo,
    safeLimit,
  );
  return {
    type: 'total',
    algorithm: TOTAL_ALGORITHM,
    generatedAt: new Date().toISOString(),
    items: attachStats(rows),
  };
}

function tagSummary(tagId) {
  const row = get(
    `SELECT COUNT(*) AS book_count,
            COALESCE(SUM((SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = 1)), 0) AS agree_count,
            COALESCE(SUM((SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = -1)), 0) AS disagree_count
     FROM book_tags bt WHERE bt.tag_id = ?`,
    tagId,
  );
  return {
    bookCount: Number(row?.book_count || 0),
    agreeCount: Number(row?.agree_count || 0),
    disagreeCount: Number(row?.disagree_count || 0),
  };
}

export function tagRanking({ tag, limit = 50 } = {}) {
  if (!tag || !String(tag).trim()) {
    throw new AppError('请选择一个标签。', { status: 400, code: 'BAD_TAG' });
  }
  const name = normalizeTagName(tag);
  const safeLimit = clampLimit(limit);
  const tagRow = get('SELECT * FROM tags WHERE normalized = ?', name.normalized);
  const generatedAt = new Date().toISOString();
  if (!tagRow) {
    return { type: 'tag', tag: null, algorithm: TAG_ALGORITHM, generatedAt, items: [] };
  }
  const rows = all(
    `SELECT b.*, bt.id AS book_tag_id,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = 1) AS agree_count,
            (SELECT COUNT(*) FROM tag_votes v WHERE v.book_tag_id = bt.id AND v.vote = -1) AS disagree_count,
            COALESCE(rc.readers, 0) AS readers,
            COALESCE(rc.opens, 0) AS opens,
            rc.last_read_at AS last_read_at
     FROM book_tags bt
     JOIN books b ON b.book_key = bt.book_key
     LEFT JOIN (
       SELECT book_key, COUNT(*) AS readers, SUM(opens) AS opens, MAX(last_read_at) AS last_read_at
       FROM book_readers GROUP BY book_key
     ) rc ON rc.book_key = bt.book_key
     WHERE bt.tag_id = ?
     ORDER BY agree_count DESC, disagree_count ASC, readers DESC, last_read_at DESC, b.title COLLATE NOCASE ASC
     LIMIT ?`,
    Number(tagRow.id),
    safeLimit,
  );
  const summary = tagSummary(Number(tagRow.id));
  return {
    type: 'tag',
    tag: {
      id: Number(tagRow.id),
      name: String(tagRow.name),
      normalized: String(tagRow.normalized),
      ...summary,
    },
    algorithm: TAG_ALGORITHM,
    generatedAt,
    items: attachStats(rows).map((item, index) => ({
      ...item,
      rank: index + 1,
      agreeCount: Number(rows[index].agree_count || 0),
      disagreeCount: Number(rows[index].disagree_count || 0),
    })),
  };
}
