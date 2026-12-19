import crypto from 'node:crypto';
import path from 'node:path';
import iconv from 'iconv-lite';
import { unzipSync } from 'fflate';
import { all, get, nowIso, parseJson, run, tx } from '../db.mjs';
import { AppError } from '../lib/errors.mjs';
import { cleanText, decodeEntities, charCount, formatCount } from '../lib/text.mjs';
import { requireUser } from '../auth.mjs';
import { bookFromRow, bookKey, decorateBook } from './catalog.mjs';
import { toInt } from './catalog.mjs';

const MAX_CHAPTERS = 2000;
const HEADING_RE =
  /^(?:正文\s+)?(?:第[零〇一二三四五六七八九十百千万两0-9]{1,12}[章节回卷集部篇](?:\s|$|[：:、.．])[^\n]{0,60}|第[零〇一二三四五六七八九十百千万两0-9]{1,12}[章节回卷集部篇]|(?:序章|楔子|引子|前言|尾声|终章|后记|番外(?:篇)?)(?:[\s：:·].{0,50})?|Chapter\s+\d+[^\n]{0,60})$/i;

function importError(message, code = 'INVALID_FILE') {
  return new AppError(message, { status: 400, code });
}

function safeFilename(value) {
  const base = path.basename(String(value || 'book'));
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[\\/:*?"<>|]/g, '_').trim();
  return (cleaned || 'book').slice(0, 160);
}

function decodeTextBuffer(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer).replace(/^\uFEFF/, '');
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return iconv.decode(buffer, 'utf16le').replace(/^\uFEFF/, '');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return iconv.decode(buffer, 'utf16be').replace(/^\uFEFF/, '');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return iconv.decode(buffer, 'gb18030');
  }
}

function metadataFromFilename(filename) {
  const base = String(filename || '')
    .replace(/\.[^.]+$/, '')
    .replace(/_+/g, ' ')
    .trim();
  const bracketed = base.match(/《([^》]+)》/);
  let title = bracketed ? bracketed[1] : base;
  const authorMatch = base.match(/作者\s*[：:_\-\s]\s*([^\s（(【\[《]+)/);
  const author = authorMatch ? authorMatch[1] : '佚名';
  if (!bracketed) {
    title = base.replace(/[\s_-]*作者\s*[：:_\-\s].*$/, '').trim() || base;
  }
  return {
    title: cleanText(title, 80) || '未命名书籍',
    author: cleanText(author, 40) || '佚名',
  };
}

function chunkPlainText(paragraphs) {
  const chunks = [];
  let current = [];
  let size = 0;
  const flush = () => {
    if (current.length) {
      chunks.push({ title: '', paragraphs: current });
      current = [];
      size = 0;
    }
  };
  for (const raw of paragraphs) {
    let paragraph = raw;
    while (paragraph.length > 8000) {
      flush();
      chunks.push({ title: '', paragraphs: [paragraph.slice(0, 8000)] });
      paragraph = paragraph.slice(8000);
    }
    if (size + paragraph.length > 6000 && current.length) flush();
    current.push(paragraph);
    size += paragraph.length;
  }
  flush();
  return chunks.map((chunk, index) => ({ title: `第 ${index + 1} 节`, paragraphs: chunk.paragraphs }));
}

function splitTxtChapters(text) {
  const normalized = String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '');
  const lines = normalized.split('\n');
  const sections = [];
  let current = { title: '前言', lines: [] };
  let headingCount = 0;
  for (const rawLine of lines) {
    const line = rawLine.replace(/[ \t\u3000]+$/g, '');
    const trimmed = line.trim();
    if (trimmed && trimmed.length <= 80 && HEADING_RE.test(trimmed)) {
      if (current.lines.some((item) => item.trim())) sections.push(current);
      current = { title: trimmed.slice(0, 80), lines: [] };
      headingCount += 1;
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.some((item) => item.trim())) sections.push(current);

  const toParagraphs = (list) =>
    list
      .map((line) => line.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '').replace(/[ \t]+/g, ' '))
      .filter((line) => line.length > 0);

  if (headingCount === 0) {
    return chunkPlainText(toParagraphs(lines));
  }
  const chapters = sections
    .map((section) => ({ title: cleanText(section.title, 80) || '未命名章节', paragraphs: toParagraphs(section.lines) }))
    .filter((chapter) => chapter.paragraphs.length > 0);
  if (chapters.length > MAX_CHAPTERS) {
    throw importError(`章节数超过 ${MAX_CHAPTERS}，请先拆分文件后再导入。`, 'TOO_MANY_CHAPTERS');
  }
  return chapters;
}

export function parseTxt(buffer, filename) {
  const text = decodeTextBuffer(buffer);
  const chapters = splitTxtChapters(text);
  if (!chapters.length) throw importError('文件里没有可阅读的文字。', 'EMPTY_BOOK');
  const meta = metadataFromFilename(filename);
  return { ...meta, intro: '', chapters, format: 'txt' };
}

/* ------------------------------- EPUB ---------------------------------- */

function parseAttrs(tag) {
  const attrs = {};
  for (const match of String(tag || '').matchAll(/([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function normalizeZipPath(value) {
  let pathname = String(value || '').replace(/\\/g, '/').split('#')[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // keep raw
  }
  return pathname.replace(/^\.?\//, '');
}

function findZipEntry(files, wanted) {
  const normalized = normalizeZipPath(wanted);
  if (files[normalized]) return files[normalized];
  const lower = normalized.toLowerCase();
  const key = Object.keys(files).find((name) => normalizeZipPath(name).toLowerCase() === lower);
  return key ? files[key] : null;
}

function resolveZipPath(baseDir, href) {
  const clean = normalizeZipPath(href);
  if (clean.startsWith('/')) return clean.replace(/^\/+/, '');
  return path.posix.normalize(path.posix.join(baseDir, clean)).replace(/^\.?\//, '');
}

function xhtmlToParagraphs(html, { includeHeadings = false } = {}) {
  let source = String(html || '');
  const body = source.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (body) source = body[1];
  if (!includeHeadings) {
    source = source.replace(/<h[1-6]\b[^>]*>[\s\S]*?<\/h[1-6]>/gi, '\n');
  }
  source = source
    .replace(/<(?:script|style|head)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(?:p|div|section|article|h[1-6]|li|ul|ol|blockquote|tr|table|pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  source = decodeEntities(source).replace(/\u00a0/g, ' ');
  return source
    .replace(/\r/g, '')
    .split(/\n+/)
    .map((line) => line.replace(/[ \t\u3000]+/g, ' ').trim())
    .filter(Boolean);
}

export function parseEpub(buffer, filename) {
  let files;
  try {
    files = unzipSync(new Uint8Array(buffer));
  } catch {
    throw importError('这个 EPUB 文件无法解压，可能已损坏。', 'INVALID_EPUB');
  }
  const names = Object.keys(files);
  if (names.length > 6000) throw importError('EPUB 内部文件过多，已拒绝导入。', 'INVALID_EPUB');
  let totalBytes = 0;
  for (const name of names) totalBytes += files[name].length;
  if (totalBytes > 180 * 1024 * 1024) {
    throw importError('EPUB 解压后体积过大，已拒绝导入。', 'INVALID_EPUB');
  }
  const decodeEntry = (bytes) => new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');

  let opfPath = '';
  const container = findZipEntry(files, 'META-INF/container.xml');
  if (container) {
    const containerXml = decodeEntry(container);
    opfPath = normalizeZipPath(containerXml.match(/<rootfile\b[^>]*full-path\s*=\s*["']([^"']+)["']/i)?.[1] || '');
  }
  if (!opfPath) opfPath = names.find((name) => name.toLowerCase().endsWith('.opf')) || '';
  const opfBytes = opfPath ? findZipEntry(files, opfPath) : null;
  if (!opfBytes) throw importError('EPUB 缺少内容描述文件（OPF）。', 'INVALID_EPUB');
  const opf = decodeEntry(opfBytes);
  const opfDir = path.posix.dirname(normalizeZipPath(opfPath));
  const baseDir = opfDir === '.' ? '' : `${opfDir}/`;

  const metadataSeg = opf.match(/<(?:\w+:)?metadata\b[^>]*>([\s\S]*?)<\/(?:\w+:)?metadata>/i)?.[1] || opf;
  const pickMeta = (name) => {
    const match = metadataSeg.match(
      new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${name}>`, 'i'),
    );
    return cleanText(match?.[1], 1200);
  };

  const manifestSeg = opf.match(/<(?:\w+:)?manifest\b[^>]*>([\s\S]*?)<\/(?:\w+:)?manifest>/i)?.[1] || '';
  const manifest = new Map();
  const manifestOrder = [];
  for (const match of manifestSeg.matchAll(/<(?:\w+:)?item\b[^>]*\/?>/gi)) {
    const attrs = parseAttrs(match[0]);
    if (!attrs.id || !attrs.href) continue;
    const item = {
      id: attrs.id,
      href: attrs.href,
      mediaType: (attrs['media-type'] || '').toLowerCase(),
      properties: (attrs.properties || '').toLowerCase(),
    };
    manifest.set(item.id, item);
    manifestOrder.push(item);
  }
  const spineSeg = opf.match(/<(?:\w+:)?spine\b[^>]*>([\s\S]*?)<\/(?:\w+:)?spine>/i)?.[1] || '';
  const spineIds = [...spineSeg.matchAll(/<(?:\w+:)?itemref\b[^>]*\/?>/gi)]
    .map((match) => parseAttrs(match[0]).idref)
    .filter(Boolean);
  const ordered = spineIds.map((id) => manifest.get(id)).filter(Boolean);
  const docItems = (ordered.length ? ordered : manifestOrder).filter(
    (item) => item.mediaType === 'application/xhtml+xml' || item.mediaType === 'text/html',
  );

  const chapters = [];
  let ordinal = 0;
  for (const item of docItems) {
    const fullPath = resolveZipPath(baseDir, item.href);
    const bytes = findZipEntry(files, fullPath);
    if (!bytes) continue;
    const html = decodeEntry(bytes);
    const heading =
      html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
      html.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)?.[1] ||
      html.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/i)?.[1] ||
      html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ||
      '';
    const headingText = cleanText(heading, 80);
    const paragraphs = xhtmlToParagraphs(html);
    if (!paragraphs.length) continue;
    ordinal += 1;
    if (headingText && paragraphs[0] && cleanText(paragraphs[0], 80) === headingText) paragraphs.shift();
    if (!paragraphs.length) continue;
    chapters.push({ title: headingText || `第 ${ordinal} 节`, paragraphs });
  }

  if (!chapters.length) throw importError('EPUB 里没有找到可阅读的章节。', 'EMPTY_BOOK');
  if (chapters.length > MAX_CHAPTERS) {
    throw importError(`章节数超过 ${MAX_CHAPTERS}，请先拆分文件后再导入。`, 'TOO_MANY_CHAPTERS');
  }
  const meta = metadataFromFilename(filename);
  return {
    title: cleanText(pickMeta('title'), 80) || meta.title,
    author: cleanText(pickMeta('creator'), 40) || meta.author,
    intro: cleanText(pickMeta('description'), 1200),
    chapters,
    format: 'epub',
  };
}

/* ---------------------------- Local book CRUD ---------------------------- */

function ownedLocalRow(userId, bookId) {
  const row = get(
    `SELECT b.* FROM books b JOIN imports i ON i.book_key = b.book_key AND i.user_id = ?
     WHERE b.source = 'local' AND b.source_id = ?`,
    Number(userId),
    String(bookId || '').trim(),
  );
  if (!row) throw new AppError('没有找到这本书，可能已被删除。', { status: 404, code: 'BOOK_NOT_FOUND' });
  return row;
}

export function importLocalBook(user, { filename: rawFilename, buffer }) {
  requireUser(user);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw importError('请选择一个非空的 TXT 或 EPUB 文件。', 'EMPTY_FILE');
  }
  const filename = safeFilename(rawFilename);
  const ext = path.extname(filename).toLowerCase();
  let parsed;
  if (ext === '.txt') parsed = parseTxt(buffer, filename);
  else if (ext === '.epub') parsed = parseEpub(buffer, filename);
  else throw importError('目前只支持 TXT 和 EPUB 文件。', 'UNSUPPORTED_FORMAT');

  const paragraphs = parsed.chapters.flatMap((chapter) => chapter.paragraphs.map((text) => ({ text, chapter })));
  const totalChars = parsed.chapters.reduce(
    (sum, chapter) => sum + chapter.paragraphs.reduce((acc, text) => acc + charCount(text), 0),
    0,
  );
  if (!totalChars) throw importError('文件里没有可阅读的文字。', 'EMPTY_BOOK');

  const first = parsed.chapters[0];
  const intro = cleanText(parsed.intro, 1200) || cleanText(paragraphs.slice(0, 6).map((item) => item.text).join(' '), 180);
  const bookId = crypto.randomBytes(8).toString('hex');
  const key = bookKey('local', bookId);
  const now = nowIso();
  const wordCount = totalChars;
  const firstChapterId = 'c1';
  const prepared = parsed.chapters.map((chapter, index) => ({
    id: `c${index + 1}`,
    idx: index + 1,
    title: chapter.title,
    paragraphs: chapter.paragraphs,
    wordCount: chapter.paragraphs.reduce((sum, text) => sum + charCount(text), 0),
  }));

  tx(() => {
    run(
      `INSERT INTO books (
         book_key, source, source_id, title, author, cover, intro, category, platform_tags,
         status, words, word_count, popularity, free_count, total_chapters, paid_count,
         readable, official_url, first_chapter_id, extra_json, created_at, updated_at
       ) VALUES (?, 'local', ?, ?, ?, NULL, ?, '本地导入', '[]', '本地导入', ?, ?, '', ?, ?, 0, 1, '', ?, ?, ?, ?)`,
      key,
      bookId,
      cleanText(parsed.title, 120) || '未命名书籍',
      cleanText(parsed.author, 60) || '佚名',
      intro,
      `${formatCount(wordCount)}字`,
      wordCount,
      prepared.length,
      prepared.length,
      firstChapterId,
      JSON.stringify({ format: parsed.format, filename, originalSize: buffer.length }),
      now,
      now,
    );
    for (const chapter of prepared) {
      run(
        `INSERT INTO local_chapters (book_key, id, idx, title, paragraphs_json, word_count)
         VALUES (?, ?, ?, ?, ?, ?)`,
        key,
        chapter.id,
        chapter.idx,
        chapter.title,
        JSON.stringify(chapter.paragraphs),
        chapter.wordCount,
      );
    }
    run(
      'INSERT INTO imports (user_id, book_key, filename, format, size, chapter_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      Number(user.id),
      key,
      filename,
      parsed.format,
      buffer.length,
      prepared.length,
      now,
    );
    run(
      'INSERT INTO shelf_items (user_id, book_key, added_at) VALUES (?, ?, ?) ON CONFLICT(user_id, book_key) DO NOTHING',
      Number(user.id),
      key,
      now,
    );
  });

  return getLocalBookDetail(user, bookId);
}

export function getLocalBookDetail(user, rawBookId) {
  requireUser(user);
  const row = ownedLocalRow(user.id, rawBookId);
  const key = row.book_key;
  const base = decorateBook(bookFromRow(row), { tagLimit: 0 });
  const chapterRows = all(
    'SELECT id, idx, title, word_count FROM local_chapters WHERE book_key = ? ORDER BY idx ASC',
    key,
  );
  const chapters = chapterRows.map((chapter) => ({
    id: String(chapter.id),
    title: String(chapter.title),
    index: Number(chapter.idx),
    wordCount: Number(chapter.word_count || 0),
  }));
  return {
    ...base,
    totalChapters: chapters.length,
    freeCount: chapters.length,
    paidCount: 0,
    isFullyFree: true,
    readable: true,
    catalog: [{ name: '本地导入', total: chapters.length, freeCount: chapters.length, chapters }],
  };
}

export function getLocalChapter(user, rawBookId, rawChapterId) {
  requireUser(user);
  const row = ownedLocalRow(user.id, rawBookId);
  const key = row.book_key;
  const chapterRows = all(
    'SELECT id, idx, title, paragraphs_json, word_count FROM local_chapters WHERE book_key = ? ORDER BY idx ASC',
    key,
  );
  const index = chapterRows.findIndex((chapter) => String(chapter.id) === String(rawChapterId));
  if (index < 0) {
    throw new AppError('没有找到这一章。', { status: 404, code: 'CHAPTER_NOT_FOUND' });
  }
  const chapterRow = chapterRows[index];
  const toNav = (item) =>
    item
      ? { id: String(item.id), title: String(item.title), index: Number(item.idx), skipped: 0 }
      : null;
  const base = bookFromRow(row);
  return {
    book: {
      source: 'local',
      sourceName: '本地导入',
      bookId: bookIdFromKey(key),
      title: base.title,
      author: base.author,
      cover: base.cover,
      officialUrl: '',
      freeCount: chapterRows.length,
      totalChapters: chapterRows.length,
      paidCount: 0,
      category: '本地导入',
    },
    chapter: {
      id: String(chapterRow.id),
      title: String(chapterRow.title),
      index: Number(chapterRow.idx),
      volumeName: '本地导入',
      paragraphs: parseJson(chapterRow.paragraphs_json, []).map((text) => String(text)),
      wordCount: Number(chapterRow.word_count || 0),
      warnings: [],
      authorSay: '',
    },
    nav: {
      prev: toNav(chapterRows[index - 1]),
      next: toNav(chapterRows[index + 1]),
      position: index + 1,
      total: chapterRows.length,
    },
    freeTotal: chapterRows.length,
    paidRemaining: 0,
    isLocal: true,
  };
}

function bookIdFromKey(key) {
  const index = String(key).indexOf(':');
  return index >= 0 ? String(key).slice(index + 1) : String(key);
}

export function listImports(user) {
  requireUser(user);
  const rows = all(
    `SELECT b.*, i.filename, i.format, i.size, i.chapter_count AS import_chapters, i.created_at AS imported_at
     FROM imports i JOIN books b ON b.book_key = i.book_key
     WHERE i.user_id = ? ORDER BY i.created_at DESC`,
    Number(user.id),
  );
  return rows.map((row) => ({
    ...bookFromRow(row),
    totalChapters: Number(row.import_chapters || 0),
    freeCount: Number(row.import_chapters || 0),
    importInfo: {
      filename: String(row.filename || ''),
      format: String(row.format || ''),
      size: Number(row.size || 0),
      chapterCount: Number(row.import_chapters || 0),
      importedAt: String(row.imported_at || ''),
    },
  }));
}

export function deleteLocalBook(user, rawBookId) {
  requireUser(user);
  const row = ownedLocalRow(user.id, rawBookId);
  run('DELETE FROM books WHERE book_key = ?', row.book_key);
  return { removed: true };
}

export { toInt };
