import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  COVER_CACHE_DIR,
  HOST,
  IMAGE_HOST_ALLOWLIST,
  MAX_IMAGE_BYTES,
  MAX_IMPORT_BYTES,
  MAX_JSON_BYTES,
  PORT,
  PUBLIC_DIR,
  VERSION,
} from './src/config.mjs';
import './src/db.mjs';
import { all, get, nowIso, run } from './src/db.mjs';
import {
  appendSessionCookie,
  cleanupSessions,
  clearSessionCookie,
  createSession,
  destroySession,
  getReaderKey,
  getUserByToken,
  hashPassword,
  normalizeDisplayName,
  normalizeEmail,
  publicUser,
  requestToken,
  requireUser,
  validatePassword,
  verifyPassword,
} from './src/auth.mjs';
import { AppError, errorPayload } from './src/lib/errors.mjs';
import { UA_DESKTOP } from './src/lib/http.mjs';
import { sourceMeta } from './src/lib/sources.mjs';
import { ADAPTERS, HOME_SOURCE_IDS, SOURCE_IDS, getAdapter, isSource, listSources } from './src/adapters/registry.mjs';
import { bookKey, decorateBook, decorateBooks, ensureCatalogBook, recordBookOpen, upsertBookFromAdapter } from './src/services/catalog.mjs';
import { addBookTag, listBookTags, listPopularTags, searchBooksByTags, voteBookTag } from './src/services/tags.mjs';
import { tagRanking, totalRanking } from './src/services/rankings.mjs';
import {
  addShelfItem,
  cloudSync,
  getProgressItems,
  getShelfItems,
  getUserSettings,
  removeProgress,
  removeShelfItem,
  saveProgress,
  updateUserSettings,
} from './src/services/library.mjs';
import {
  deleteLocalBook,
  getLocalBookDetail,
  getLocalChapter,
  importLocalBook,
  listImports,
} from './src/services/import.mjs';
import { MEDIA_PAYLOAD } from './src/services/media.mjs';

/* ----------------------------- HTTP helpers ----------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
};

const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "media-src 'self' blob:",
].join('; ');

function commonHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
}

function sendJson(res, status, payload, headers = {}) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', headers = {}) {
  if (res.writableEnded) return;
  const body = Buffer.from(String(text));
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendApiError(res, error) {
  if (res.writableEnded) return;
  const payload = errorPayload(error);
  if (!(error instanceof AppError) || payload.status >= 500) {
    console.error('[api] error:', error?.stack || error);
  }
  if (res.headersSent) {
    try {
      res.end();
    } catch {
      // ignore
    }
    return;
  }
  sendJson(res, payload.status, payload.body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(new AppError('请求内容过大。', { status: 413, code: 'PAYLOAD_TOO_LARGE' }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, size));
    });
    req.on('error', fail);
    req.on('aborted', () => fail(new AppError('请求被中断，请重试。', { status: 400, code: 'REQUEST_ABORTED' })));
  });
}

async function readJson(ctx, limit = MAX_JSON_BYTES) {
  const buffer = await readBody(ctx.req, limit);
  if (!buffer.length) return {};
  let data;
  try {
    data = JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new AppError('提交的数据格式不正确。', { status: 400, code: 'INVALID_JSON' });
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new AppError('提交的数据格式不正确。', { status: 400, code: 'INVALID_JSON' });
  }
  return data;
}

/* ------------------------------- Static --------------------------------- */

function normalizePathname(pathname) {
  if (!pathname || pathname === '/') return '/';
  const collapsed = pathname.replace(/\/+/g, '/');
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') : collapsed;
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes('\0')) return false;
  let relative = decoded === '/' ? '/index.html' : decoded;
  const filePath = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) return false;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' || ext === '.webmanifest' || relative === '/sw.js' ? 'no-cache' : 'public, max-age=300',
  };
  if (ext === '.html') headers['Content-Security-Policy'] = CSP;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
  return true;
}

/* ------------------------------ Image proxy ------------------------------ */

const imageMemory = new Map();
const IMAGE_MEMORY_LIMIT = 160;

function isAllowedImageUrl(url) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '80' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  return IMAGE_HOST_ALLOWLIST.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function sniffImageType(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  const ascii = buffer.subarray(0, 12).toString('ascii');
  if (ascii.startsWith('GIF87a') || ascii.startsWith('GIF89a')) return 'image/gif';
  if (ascii.startsWith('RIFF') && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buffer.subarray(4, 12).toString('ascii') === 'ftypavif' || buffer.subarray(4, 12).toString('ascii') === 'ftypavis') return 'image/avif';
  return null;
}

function refererForImage(host) {
  if (host.endsWith('byteimg.com') || host.endsWith('bytecdn.cn') || host.endsWith('fanqiesdkpic.com')) {
    return 'https://fanqienovel.com/';
  }
  if (host.endsWith('yuewen.com') || host.endsWith('qidian.com') || host.endsWith('qpic.cn')) return 'https://www.qidian.com/';
  if (host.endsWith('zongheng.com')) return 'https://www.zongheng.com/';
  if (host.endsWith('jjwxc.net') || host.endsWith('jjwxc.com')) return 'https://www.jjwxc.net/';
  return '';
}

class ImageError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

async function fetchRemoteImage(remoteUrl) {
  let current;
  try {
    current = new URL(remoteUrl);
  } catch {
    throw new ImageError('图片地址不正确。', 400);
  }
  for (let hop = 0; hop < 5; hop += 1) {
    if (!isAllowedImageUrl(current)) throw new ImageError('图片来源不在允许的范围内。', 400);
    const host = current.hostname.toLowerCase();
    let response;
    try {
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'user-agent': UA_DESKTOP,
          accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          referer: refererForImage(host),
        },
        signal: AbortSignal.timeout(12000),
      });
    } catch (error) {
      throw new ImageError(`封面加载失败：${String(error?.message || error).slice(0, 80)}`, 502);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new ImageError('封面地址跳转失败。', 502);
      try {
        current = new URL(location, current);
      } catch {
        throw new ImageError('封面地址跳转失败。', 502);
      }
      continue;
    }
    if (!response.ok) throw new ImageError('封面暂时无法加载。', response.status === 404 ? 404 : 502);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_IMAGE_BYTES) throw new ImageError('封面文件过大。', 413);
    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    if (!buffer.length) throw new ImageError('封面文件为空。', 502);
    if (buffer.length > MAX_IMAGE_BYTES) throw new ImageError('封面文件过大。', 413);
    const type = sniffImageType(buffer);
    if (!type) throw new ImageError('返回的内容不是可识别的图片。', 502);
    return { buffer, type };
  }
  throw new ImageError('封面地址跳转次数过多。', 502);
}

function imageError(res, error) {
  if (res.writableEnded) return;
  const status = Number(error?.status) || 502;
  sendText(res, status, error?.message || '封面暂时无法加载。');
}

async function handleImage(req, res, url) {
  try {
    const raw = url.searchParams.get('url') || '';
    if (!raw) throw new ImageError('缺少图片地址。', 400);
    let remote;
    try {
      remote = new URL(raw);
    } catch {
      throw new ImageError('图片地址不正确。', 400);
    }
    if (!isAllowedImageUrl(remote)) throw new ImageError('图片来源不在允许的范围内。', 400);
    const normalized = remote.href;
    const now = Date.now();
    let memory = imageMemory.get(normalized);
    if (memory && now - memory.at > 24 * 60 * 60 * 1000) {
      imageMemory.delete(normalized);
      memory = null;
    }
    const cacheFile = path.join(COVER_CACHE_DIR, `${crypto.createHash('sha1').update(normalized).digest('hex')}.img`);
    if (!memory) {
      try {
        const buffer = fs.readFileSync(cacheFile);
        const type = sniffImageType(buffer);
        if (buffer.length && type) memory = { buffer, type, at: now };
      } catch {
        // cache miss
      }
    }
    if (!memory) {
      memory = await fetchRemoteImage(normalized);
      memory.at = now;
      try {
        fs.writeFileSync(cacheFile, memory.buffer);
      } catch {
        // cache write is best-effort
      }
    }
    imageMemory.set(normalized, memory);
    if (imageMemory.size > IMAGE_MEMORY_LIMIT) {
      const oldest = imageMemory.keys().next().value;
      if (oldest) imageMemory.delete(oldest);
    }
    const headers = {
      'Content-Type': memory.type,
      'Content-Length': memory.buffer.length,
      'Cache-Control': 'public, max-age=86400, immutable',
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(memory.buffer);
  } catch (error) {
    imageError(res, error);
  }
}

/* -------------------------------- Routes -------------------------------- */

const routes = [];

function route(method, pattern, handler) {
  routes.push({ method, pattern, handler });
}

/** @type {RouteHandler} */
let _typeAnchor;

function homeHandler() {
  return (async () => {
    const started = Date.now();
    void started;
    const results = await Promise.all(
      HOME_SOURCE_IDS.map(async (id) => {
        const adapter = ADAPTERS[id];
        try {
          const home = await adapter.getHome();
          return { id, adapter, home: home && typeof home === 'object' ? home : { shelves: [], heroBookIds: [] } };
        } catch (error) {
          return { id, adapter, error };
        }
      }),
    );

    const shelves = [];
    const heroLists = [];
    const sources = [];
    const warnings = [];
    let okCount = 0;

    for (const result of results) {
      const meta = { id: result.id, name: result.adapter.name, shortName: result.adapter.shortName, color: result.adapter.color };
      if (result.error) {
        const message = result.error instanceof AppError ? result.error.message : '书源暂时不可用';
        sources.push({ ...meta, status: 'error', count: 0, message });
        warnings.push(`${result.adapter.name} 暂时无法加载，已展示其他书源的内容。`);
        continue;
      }
      okCount += 1;
      const home = result.home;
      const sourceShelves = Array.isArray(home.shelves) ? home.shelves : [];
      for (const shelf of sourceShelves) {
        if (!shelf || !Array.isArray(shelf.books)) continue;
        shelves.push({
          id: String(shelf.id || `${result.id}-shelf`),
          source: result.id,
          sourceName: result.adapter.name,
          title: String(shelf.title || ''),
          subtitle: String(shelf.subtitle || ''),
          books: decorateBooks(
            shelf.books.map((book) => ({
              ...book,
              source: result.id,
              sourceName: result.adapter.name,
              readable: Boolean(ADAPTERS[result.id]?.capabilities.readable),
            })),
            { tagLimit: 2 },
          ),
        });
      }
      const heroIds = (Array.isArray(home.heroBookIds) ? home.heroBookIds : []).slice(0, 2);
      const heroBooks = [];
      for (const heroId of heroIds) {
        try {
          const detail = await result.adapter.getBookDetail(String(heroId));
          const saved = upsertBookFromAdapter(detail);
          heroBooks.push(decorateBook(saved, { tagLimit: 3 }));
        } catch {
          // 首页主推失败不影响其它内容
        }
      }
      heroLists.push(heroBooks.filter(Boolean));
      const bookCount = sourceShelves.reduce((sum, shelf) => sum + (Array.isArray(shelf.books) ? shelf.books.length : 0), 0);
      sources.push({ ...meta, status: 'ok', count: bookCount, message: '' });
    }

    if (!okCount) {
      throw new AppError('书城暂时没有加载出来，请稍后再试。', {
        status: 502,
        code: 'HOME_UNAVAILABLE',
        extra: { warnings },
      });
    }

    const featured = [];
    for (let index = 0; featured.length < 3 && heroLists.some((list) => list[index]); index += 1) {
      for (const list of heroLists) {
        if (list[index] && featured.length < 3) featured.push(list[index]);
      }
    }

    return {
      generatedAt: new Date().toISOString(),
      sources,
      featured,
      shelves,
      warnings,
      meta: {
        shelfCount: shelves.length,
        sourceIds: HOME_SOURCE_IDS,
      },
    };
  })();
}

function relevanceScore(book, query) {
  const needle = String(query || '').toLowerCase().replace(/\s+/g, '');
  const title = String(book.title || '').toLowerCase().replace(/\s+/g, '');
  const author = String(book.author || '').toLowerCase();
  const intro = String(book.intro || '').toLowerCase();
  let score = 0;
  if (title === needle) score += 120;
  else if (title.startsWith(needle)) score += 80;
  else if (title.includes(needle)) score += 55;
  if (needle && author.includes(needle)) score += 25;
  if (needle && intro.includes(needle)) score += 6;
  score += Math.min(8, Math.floor(Number(book.freeCount || 0) / 100));
  return score;
}

async function searchHandler(ctx) {
  const query = String(ctx.url.searchParams.get('q') || '').replace(/\s+/g, ' ').trim();
  if (!query) throw new AppError('请输入想搜索的书名或作者。', { status: 400, code: 'EMPTY_QUERY' });
  if (Array.from(query).length > 40) {
    throw new AppError('搜索词最多 40 个字符。', { status: 400, code: 'QUERY_TOO_LONG' });
  }
  const requested = String(ctx.url.searchParams.get('source') || 'all').toLowerCase();
  if (requested !== 'all' && !isSource(requested)) {
    throw new AppError('暂不支持这个书源。', { status: 400, code: 'BAD_SOURCE' });
  }
  const ids = requested === 'all' ? SOURCE_IDS : [requested];
  const settled = await Promise.all(
    ids.map(async (id) => {
      try {
        const books = await ADAPTERS[id].search(query);
        return { id, books: Array.isArray(books) ? books : [] };
      } catch (error) {
        return { id, error };
      }
    }),
  );

  const counts = { all: 0 };
  const sourceSummaries = [];
  const warnings = [];
  const collected = [];
  const order = new Map();
  let okCount = 0;
  let requestedCount = 0;

  for (const item of settled) {
    const adapter = ADAPTERS[item.id];
    if (item.error) {
      const message = item.error instanceof AppError ? item.error.message : '书源暂时不可用';
      sourceSummaries.push({
        id: item.id,
        name: adapter.name,
        shortName: adapter.shortName,
        color: adapter.color,
        status: 'error',
        count: 0,
        message,
      });
      warnings.push(`${adapter.name} 暂时无法检索，已展示其他书源的结果。`);
      continue;
    }
    okCount += 1;
    counts[item.id] = item.books.length;
    sourceSummaries.push({
      id: item.id,
      name: adapter.name,
      shortName: adapter.shortName,
      color: adapter.color,
      status: 'ok',
      count: item.books.length,
      message: '',
    });
    for (const book of item.books) {
      const enriched = {
        ...book,
        source: item.id,
        sourceName: adapter.name,
        readable: Boolean(adapter.capabilities.readable),
      };
      order.set(`${item.id}:${book.bookId}`, collected.length);
      collected.push(enriched);
      requestedCount += 1;
    }
  }
  if (!okCount) {
    throw new AppError('所有书源都暂时无法检索，请稍后再试。', {
      status: 502,
      code: 'SEARCH_FAILED',
      extra: { warnings, sources: sourceSummaries },
    });
  }
  counts.all = collected.length;
  collected.sort((a, b) => {
    const diff = relevanceScore(b, query) - relevanceScore(a, query);
    if (diff) return diff;
    return (order.get(`${a.source}:${a.bookId}`) ?? 0) - (order.get(`${b.source}:${b.bookId}`) ?? 0);
  });
  const books = decorateBooks(collected, { tagLimit: 2 });
  void requestedCount;

  return {
    q: query,
    source: requested,
    counts,
    sources: sourceSummaries,
    books,
    warnings,
    total: books.length,
  };
}

function sanitizeCatalog(catalog) {
  if (!Array.isArray(catalog)) return [];
  return catalog
    .map((volume) => ({
      name: String(volume?.name || '正文'),
      total: Number(volume?.total || (Array.isArray(volume?.chapters) ? volume.chapters.length : 0)),
      freeCount: Number(volume?.freeCount || 0),
      chapters: (Array.isArray(volume?.chapters) ? volume.chapters : [])
        .filter((chapter) => chapter && chapter.id != null)
        .map((chapter) => ({
          id: String(chapter.id),
          title: String(chapter.title || '未命名章节'),
          index: Number(chapter.index || 0),
        })),
    }))
    .filter((volume) => volume.chapters.length > 0);
}

async function bookDetailHandler(ctx) {
  const [source, bookId] = ctx.params;
  if (source === 'local') {
    const user = requireUser(ctx.user);
    return getLocalBookDetail(user, bookId);
  }
  if (!isSource(source)) throw new AppError('暂不支持这个书源。', { status: 400, code: 'BAD_SOURCE' });
  const adapter = getAdapter(source);
  let detail;
  try {
    detail = await adapter.getBookDetail(String(bookId));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('暂时打不开这本书，请稍后再试。', {
      status: 502,
      code: 'UPSTREAM_UNAVAILABLE',
      extra: { detail: String(error?.message || error).slice(0, 160) },
    });
  }
  if (!detail || !detail.title) {
    throw new AppError('这本书在书源里暂时无法打开。', {
      status: 404,
      code: 'BOOK_NOT_FOUND',
      extra: { officialUrl: adapter.officialUrl || '' },
    });
  }
  const saved = upsertBookFromAdapter(detail);
  const decorated = decorateBook(saved, { tagLimit: 3 });
  const response = { ...decorated };
  if (adapter.capabilities.readable) {
    response.catalog = sanitizeCatalog(detail.catalog);
    response.volumeCount = response.catalog.length;
  }
  return response;
}

async function chapterHandler(ctx) {
  const [source, bookId, chapterId] = ctx.params;
  if (source === 'local') {
    const user = requireUser(ctx.user);
    return getLocalChapter(user, bookId, chapterId);
  }
  if (!isSource(source)) throw new AppError('暂不支持这个书源。', { status: 400, code: 'BAD_SOURCE' });
  const adapter = getAdapter(source);
  if (!adapter.capabilities.readable) {
    throw new AppError('这个书源只提供资料检索，请前往官方平台阅读。', {
      status: 400,
      code: 'NOT_READABLE',
      extra: { officialUrl: adapter.officialUrl || '' },
    });
  }
  const book = await ensureCatalogBook(source, String(bookId));
  let data;
  try {
    data = await adapter.getChapter(String(bookId), String(chapterId));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('章节暂时打不开，请稍后再试。', {
      status: 502,
      code: 'UPSTREAM_UNAVAILABLE',
      extra: { detail: String(error?.message || error).slice(0, 160) },
    });
  }
  if (!data || !data.chapter || !Array.isArray(data.chapter.paragraphs)) {
    throw new AppError('章节内容读取失败，请稍后再试。', { status: 502, code: 'BAD_CHAPTER_DATA' });
  }
  const readerKey = getReaderKey(ctx.req, ctx.res, ctx.user);
  try {
    recordBookOpen(bookKey(book.source, book.bookId), readerKey);
  } catch (error) {
    console.error('[reader-count] failed:', error?.message || error);
  }
  return data;
}

async function registerHandler(ctx) {
  const body = await readJson(ctx);
  const email = normalizeEmail(body.email);
  const password = validatePassword(body.password);
  const existing = get('SELECT id FROM users WHERE email = ?', email);
  if (existing) throw new AppError('这个邮箱已经注册过了，可以直接登录。', { status: 409, code: 'EMAIL_TAKEN' });
  const name = normalizeDisplayName(body.name, email.split('@')[0].slice(0, 24) || '读者');
  const passwordHash = await hashPassword(password);
  let inserted;
  try {
    inserted = run(
      'INSERT INTO users (email, name, password_hash, settings_json, created_at) VALUES (?, ?, ?, NULL, ?)',
      email,
      name,
      passwordHash,
      nowIso(),
    );
  } catch (error) {
    if (String(error?.message || '').toLowerCase().includes('unique')) {
      throw new AppError('这个邮箱已经注册过了，可以直接登录。', { status: 409, code: 'EMAIL_TAKEN' });
    }
    throw error;
  }
  const user = get('SELECT * FROM users WHERE id = ?', Number(inserted.lastInsertRowid));
  try {
    cleanupSessions();
  } catch {
    // ignore cleanup failures
  }
  const session = createSession(user.id, ctx.req.headers['user-agent'] || '');
  appendSessionCookie(ctx.req, ctx.res, session.token, session.maxAge);
  return { status: 201, body: { user: publicUser(user) } };
}

async function loginHandler(ctx) {
  const body = await readJson(ctx);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!password) throw new AppError('请输入密码。', { status: 400, code: 'INVALID_PASSWORD' });
  const user = get('SELECT * FROM users WHERE email = ?', email);
  const valid = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user || !valid) {
    throw new AppError('邮箱或密码不正确。', { status: 401, code: 'INVALID_CREDENTIALS' });
  }
  try {
    cleanupSessions();
  } catch {
    // ignore cleanup failures
  }
  const session = createSession(user.id, ctx.req.headers['user-agent'] || '');
  appendSessionCookie(ctx.req, ctx.res, session.token, session.maxAge);
  return { body: { user: publicUser(user) } };
}

function logoutHandler(ctx) {
  destroySession(requestToken(ctx.req));
  clearSessionCookie(ctx.req, ctx.res);
  return { body: { ok: true } };
}

async function shelfAddHandler(ctx) {
  const user = requireUser(ctx.user);
  const body = await readJson(ctx);
  const item = await addShelfItem(user, String(body.source || ''), String(body.bookId || ''));
  return { status: 201, body: { item } };
}

async function progressSaveHandler(ctx) {
  const user = requireUser(ctx.user);
  const body = await readJson(ctx);
  const progress = await saveProgress(user, body);
  return { body: { progress } };
}

async function settingsSaveHandler(ctx) {
  const user = requireUser(ctx.user);
  const body = await readJson(ctx);
  const settings = updateUserSettings(user.id, body && typeof body.settings === 'object' ? body.settings : body);
  return { body: { settings } };
}

async function importHandler(ctx) {
  const user = requireUser(ctx.user);
  const filename = String(ctx.url.searchParams.get('filename') || ctx.req.headers['x-filename'] || '').trim();
  if (!filename) throw new AppError('缺少文件名。', { status: 400, code: 'MISSING_FILENAME' });
  if (Array.from(filename).length > 180) throw new AppError('文件名太长了。', { status: 400, code: 'BAD_FILENAME' });
  const declared = Number(ctx.req.headers['content-length'] || 0);
  if (declared > MAX_IMPORT_BYTES) {
    throw new AppError(`文件不能超过 ${Math.floor(MAX_IMPORT_BYTES / 1024 / 1024)} MB。`, {
      status: 413,
      code: 'FILE_TOO_LARGE',
    });
  }
  let buffer;
  try {
    buffer = await readBody(ctx.req, MAX_IMPORT_BYTES);
  } catch (error) {
    if (error instanceof AppError && error.status === 413) {
      throw new AppError(`文件不能超过 ${Math.floor(MAX_IMPORT_BYTES / 1024 / 1024)} MB。`, {
        status: 413,
        code: 'FILE_TOO_LARGE',
      });
    }
    throw error;
  }
  const book = importLocalBook(user, { filename, buffer });
  return { status: 201, body: { book } };
}

async function tagAddHandler(ctx) {
  const user = requireUser(ctx.user);
  const body = await readJson(ctx);
  const result = await addBookTag(user, ctx.params[0], ctx.params[1], body.name);
  return { status: 201, body: result };
}

async function tagVoteHandler(ctx) {
  const user = requireUser(ctx.user);
  const body = await readJson(ctx);
  const result = voteBookTag(user, ctx.params[0], ctx.params[1], ctx.params[2], body.vote);
  return { body: result };
}

/* ------------------------------ Route table ------------------------------ */

route('GET', /^\/api\/health$/, () => ({
  body: {
    ok: true,
    name: '墨舟',
    version: VERSION,
    time: nowIso(),
    sources: listSources(),
    readableSources: SOURCE_IDS.filter((id) => ADAPTERS[id].capabilities.readable),
  },
}));

route('GET', /^\/api\/sources$/, () => ({ body: { sources: listSources() } }));
route('GET', /^\/api\/home$/, () => homeHandler().then((body) => ({ body })));
route('GET', /^\/api\/search$/, (ctx) => searchHandler(ctx).then((body) => ({ body })));
route('GET', /^\/api\/media$/, () => ({ body: MEDIA_PAYLOAD }));

route('GET', /^\/api\/auth\/me$/, (ctx) => ({ body: { user: publicUser(ctx.user), version: VERSION } }));
route('POST', /^\/api\/auth\/register$/, registerHandler);
route('POST', /^\/api\/auth\/login$/, loginHandler);
route('POST', /^\/api\/auth\/logout$/, logoutHandler);

route('GET', /^\/api\/me\/sync$/, (ctx) => ({ body: cloudSync(requireUser(ctx.user)) }));
route('GET', /^\/api\/me\/shelf$/, (ctx) => ({ body: { items: getShelfItems(requireUser(ctx.user).id) } }));
route('POST', /^\/api\/me\/shelf$/, shelfAddHandler);
route('DELETE', /^\/api\/me\/shelf\/([^/]+)\/([^/]+)$/, (ctx) => ({
  body: removeShelfItem(requireUser(ctx.user), ctx.params[0], ctx.params[1]),
}));
route('GET', /^\/api\/me\/progress$/, (ctx) => ({ body: { items: getProgressItems(requireUser(ctx.user).id) } }));
route('PUT', /^\/api\/me\/progress$/, progressSaveHandler);
route('DELETE', /^\/api\/me\/progress\/([^/]+)\/([^/]+)$/, (ctx) => ({
  body: removeProgress(requireUser(ctx.user), ctx.params[0], ctx.params[1]),
}));
route('GET', /^\/api\/me\/settings$/, (ctx) => ({ body: { settings: getUserSettings(requireUser(ctx.user).id) } }));
route('PUT', /^\/api\/me\/settings$/, settingsSaveHandler);
route('GET', /^\/api\/me\/imports$/, (ctx) => ({ body: { items: listImports(requireUser(ctx.user)) } }));
route('POST', /^\/api\/me\/import$/, importHandler);
route('DELETE', /^\/api\/me\/imports\/([^/]+)$/, (ctx) => ({
  body: deleteLocalBook(requireUser(ctx.user), ctx.params[0]),
}));

route('GET', /^\/api\/tags$/, (ctx) => ({
  body: listPopularTags({
    q: ctx.url.searchParams.get('q') || '',
    limit: ctx.url.searchParams.get('limit') || 30,
  }),
}));
route('GET', /^\/api\/tags\/search$/, (ctx) => ({
  body: searchBooksByTags({
    tags: ctx.url.searchParams.get('tags') || '',
    mode: ctx.url.searchParams.get('mode') || 'all',
    limit: ctx.url.searchParams.get('limit') || 48,
  }),
}));
route('GET', /^\/api\/books\/([^/]+)\/([^/]+)\/tags$/, (ctx) => ({
  body: { tags: listBookTags(ctx.params[0], ctx.params[1], ctx.user?.id || null) },
}));
route('POST', /^\/api\/books\/([^/]+)\/([^/]+)\/tags$/, tagAddHandler);
route('PUT', /^\/api\/books\/([^/]+)\/([^/]+)\/tags\/([^/]+)\/vote$/, tagVoteHandler);

route('GET', /^\/api\/rankings\/total$/, (ctx) => ({
  body: totalRanking({ limit: ctx.url.searchParams.get('limit') || 50 }),
}));
route('GET', /^\/api\/rankings\/tag$/, (ctx) => ({
  body: tagRanking({
    tag: ctx.url.searchParams.get('tag') || '',
    limit: ctx.url.searchParams.get('limit') || 50,
  }),
}));

route('GET', /^\/api\/book\/([^/]+)\/([^/]+)$/, (ctx) => bookDetailHandler(ctx).then((body) => ({ body })));
route('GET', /^\/api\/chapter\/([^/]+)\/([^/]+)\/([^/]+)$/, (ctx) =>
  chapterHandler(ctx).then((body) => ({ body })),
);

function decodeParam(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new AppError('链接地址不正确。', { status: 400, code: 'BAD_URL' });
  }
}

async function handleApi(req, res, url, pathname) {
  const ctx = {
    req,
    res,
    url,
    pathname,
    params: [],
    user: null,
    body: null,
  };
  try {
    ctx.user = getUserByToken(requestToken(req));
    let allowed = [];
    for (const item of routes) {
      const match = item.pattern.exec(pathname);
      if (!match) continue;
      if (item.method !== req.method) {
        allowed.push(item.method);
        continue;
      }
      ctx.params = match.slice(1).map(decodeParam);
      const result = await item.handler(ctx);
      if (res.writableEnded) return;
      const status = Number(result?.status) || 200;
      const headers = result?.headers && typeof result.headers === 'object' ? result.headers : {};
      sendJson(res, status, result?.body ?? {}, headers);
      return;
    }
    if (allowed.length) {
      res.setHeader('Allow', allowed.join(', '));
      throw new AppError('这个接口不支持该请求方法。', { status: 405, code: 'METHOD_NOT_ALLOWED' });
    }
    throw new AppError('没有找到这个接口。', { status: 404, code: 'API_NOT_FOUND' });
  } catch (error) {
    sendApiError(res, error);
  }
}

/* -------------------------------- Server -------------------------------- */

const server = http.createServer(async (req, res) => {
  commonHeaders(res);
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    sendText(res, 400, '请求地址不正确。');
    return;
  }
  const pathname = normalizePathname(url.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, POST, PUT, DELETE, HEAD, OPTIONS' });
    res.end();
    return;
  }
  if (pathname === '/api/image') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendText(res, 405, '不支持的请求方法。');
      return;
    }
    await handleImage(req, res, url);
    return;
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    await handleApi(req, res, url, pathname);
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (serveStatic(req, res, pathname)) return;
    sendText(res, 404, '没有找到这个页面。');
    return;
  }
  sendText(res, 405, '不支持的请求方法。');
});

server.on('clientError', (error, socket) => {
  if (!socket.writable) return;
  socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
});

server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    console.error(`[server] 端口 ${PORT} 已被占用，请设置环境变量 PORT 换一个端口。`);
  } else {
    console.error('[server] 启动失败：', error);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`墨舟 v${VERSION} 已启动：http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  console.log(`书源：${SOURCE_IDS.join(', ')}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export { server };
