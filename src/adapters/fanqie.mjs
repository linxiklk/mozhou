import fs from 'node:fs';
import { AppError } from '../lib/errors.mjs';
import { memo } from '../lib/cache.mjs';
import { fetchText, UA_ANDROID, UA_DESKTOP } from '../lib/http.mjs';
import {
  cleanText,
  formatCount,
  htmlToParagraphs,
  normalizeStatus,
  trimNumber,
  unique,
} from '../lib/text.mjs';
import {
  officialBookUrl,
  proxiedImage,
  PUBLISH_TTL,
  sourceMeta,
} from '../lib/sources.mjs';

const ORIGIN = 'https://fanqienovel.com';
const SEARCH_ENDPOINT =
  'https://novel.snssdk.com/api/novel/channel/homepage/search/search/v1/';
const FONT_MAP = JSON.parse(
  fs.readFileSync(new URL('../../data/fanqie-font-map.json', import.meta.url), 'utf8'),
).map;

/**
 * The search API still hands out legacy `pN-tt.bytecdn.cn` cover URLs that
 * answer 403/404. The exact same /novel-pic path is served by the public
 * `p3-novel.byteimg.com` host, so rewrite only those legacy hosts and leave
 * already-working signed URLs untouched.
 */
function fanqieCover(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  const absolute = value.startsWith('//') ? `https:${value}` : value;
  try {
    const url = new URL(absolute);
    if (/^p\d+-tt\.(?:bytecdn\.cn|byteimg\.com)$/i.test(url.hostname)) {
      url.protocol = 'https:';
      url.hostname = 'p3-novel.byteimg.com';
    }
    return proxiedImage(url.toString());
  } catch {
    return proxiedImage(absolute);
  }
}

function parseInitialState(html) {
  const marker = 'window.__INITIAL_STATE__=';
  const start = html.indexOf(marker);
  if (start < 0) {
    throw new AppError('番茄小说页面暂时无法解析，请稍后再试。', {
      status: 502,
      code: 'UPSTREAM_PARSE_ERROR',
    });
  }
  const raw = html.slice(start + marker.length);
  const open = raw.indexOf('{');
  if (open < 0) {
    throw new AppError('番茄小说页面暂时无法解析，请稍后再试。', {
      status: 502,
      code: 'UPSTREAM_PARSE_ERROR',
    });
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = open; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{' || ch === '[') {
      depth++;
    } else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(raw.slice(open, i + 1));
        } catch {
          break;
        }
      }
    }
  }
  throw new AppError('番茄小说页面暂时无法解析，请稍后再试。', {
    status: 502,
    code: 'UPSTREAM_PARSE_ERROR',
  });
}

async function getState(url, headers = {}) {
  const { text } = await fetchText(url, {
    headers: { 'user-agent': UA_DESKTOP, ...headers },
  });
  return parseInitialState(text);
}

function fanqieStatus(raw) {
  const code = String(raw ?? '');
  if (code === '0') return '已完结';
  if (code === '1') return '连载中';
  return normalizeStatus(raw);
}

function fanqieTags(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return unique(raw.map((item) => cleanText(item?.Name ?? item, 30)));
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return unique(parsed.map((item) => cleanText(item?.Name ?? item, 30)));
    }
  } catch {
    // Fall through to the plain string form.
  }
  return unique(String(raw).split(/[·,，/]/).map((part) => cleanText(part, 30)));
}

function normalizeSearchBook(raw) {
  const bookId = cleanText(raw?.book_id, 30);
  if (!/^\d{5,25}$/.test(bookId)) return null;
  const title = cleanText(raw.title, 120);
  if (!title) return null;
  const meta = sourceMeta('fanqie');
  const score = Number(raw.score);
  return {
    source: 'fanqie',
    sourceName: meta.name,
    bookId,
    title,
    author: cleanText(raw.author, 80) || '佚名',
    cover: fanqieCover(raw.thumb_url || raw.thumb_url_uri),
    intro: cleanText(raw.abstract, 1200),
    category: cleanText(raw.category, 60),
    tags: [],
    status: fanqieStatus(raw.creation_status),
    words: '',
    wordCount: null,
    popularity: Number.isFinite(score) && score > 0 ? `${trimNumber(score)} 分` : '',
    score: Number.isFinite(score) && score > 0 ? score : null,
    isVip: null,
    officialUrl: officialBookUrl('fanqie', bookId),
  };
}

export async function search(keyword) {
  return memo(`fanqie:search:${keyword}`, PUBLISH_TTL.SEARCH, async () => {
    const params = new URLSearchParams({
      device_platform: 'android',
      parent_enterfrom: 'novel_channel_search.tab.',
      offset: '0',
      limit: '12',
      aid: '1967',
      q: keyword,
    });
    const { text } = await fetchText(`${SEARCH_ENDPOINT}?${params.toString()}`, {
      headers: { 'user-agent': UA_ANDROID, accept: 'application/json, text/plain, */*' },
    });
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new AppError('番茄小说搜索暂时不可用，请稍后再试。', {
        status: 502,
        code: 'UPSTREAM_PARSE_ERROR',
      });
    }
    if (Number(data?.code) !== 0) {
      throw new AppError('番茄小说搜索暂时不可用，请稍后再试。', {
        status: 502,
        code: 'UPSTREAM_REJECTED',
      });
    }
    return (data?.data?.ret_data || []).map(normalizeSearchBook).filter(Boolean);
  });
}

function homeBook(raw) {
  const bookId = cleanText(raw?.bookId, 30);
  if (!/^\d{5,25}$/.test(bookId)) return null;
  const title = cleanText(raw.bookName, 120);
  if (!title) return null;
  const meta = sourceMeta('fanqie');
  return {
    source: 'fanqie',
    sourceName: meta.name,
    bookId,
    title,
    author: cleanText(raw.author, 80) || '佚名',
    cover: fanqieCover(raw.thumbUri || raw.thumbUrl),
    intro: cleanText(raw.abstract, 1200),
    category: cleanText(Array.isArray(raw.category) ? raw.category[0] : raw.category, 60) || '',
    tags: [],
    status: '',
    words: '',
    wordCount: null,
    popularity: '',
    score: null,
    isVip: null,
    officialUrl: officialBookUrl('fanqie', bookId),
  };
}

function dedupeBooks(books) {
  const seen = new Set();
  return books.filter((book) => {
    if (!book || seen.has(book.bookId)) return false;
    seen.add(book.bookId);
    return true;
  });
}

export async function getHome() {
  return memo('fanqie:home', PUBLISH_TTL.HOME, async () => {
    const state = await getState(`${ORIGIN}/`);
    const home = state?.home || {};
    const boys = Array.isArray(home.boyList) ? home.boyList : [];
    const girls = Array.isArray(home.girlList) ? home.girlList : [];
    const week = Array.isArray(home.weekList) ? home.weekList : [];

    const hotBooks = dedupeBooks([...boys, ...girls].map(homeBook));
    const weekBooks = dedupeBooks(week.map(homeBook)).filter(
      (book) => !hotBooks.some((hot) => hot.bookId === book.bookId),
    );

    const shelves = [];
    if (hotBooks.length) {
      shelves.push({
        id: 'fanqie-hot',
        title: '番茄热读',
        subtitle: '男生女生频道里，此刻正被翻开的故事',
        source: 'fanqie',
        books: hotBooks.slice(0, 12),
      });
    }
    if (weekBooks.length) {
      shelves.push({
        id: 'fanqie-week',
        title: '番茄口碑',
        subtitle: '本周读者用阅读时间投出的偏爱',
        source: 'fanqie',
        books: weekBooks.slice(0, 8),
      });
    }

    const heroBookIds = [];
    if (boys[0]?.bookId) heroBookIds.push(String(boys[0].bookId));
    if (girls[0]?.bookId && String(girls[0].bookId) !== String(boys[0]?.bookId)) {
      heroBookIds.push(String(girls[0].bookId));
    }

    return { shelves, heroBookIds };
  });
}

function cleanVolumeName(name, index) {
  const cleaned = cleanText(name, 80).replace(/[：:]\s*默认$/, '');
  return cleaned || `第${index + 1}卷`;
}

export async function getBookDetail(bookId) {
  const id = String(bookId);
  if (!/^\d{5,25}$/.test(id)) {
    throw new AppError('无效的书籍编号。', { status: 400, code: 'BAD_BOOK_ID' });
  }
  return memo(`fanqie:book:${id}`, PUBLISH_TTL.BOOK, async () => {
    const state = await getState(`${ORIGIN}/page/${id}`);
    const page = state?.page;
    if (!page || !page.bookName) {
      throw new AppError('没有找到这本书，可能已下架。', {
        status: 404,
        code: 'BOOK_NOT_FOUND',
      });
    }

    const tags = fanqieTags(page.categoryV2 || page.genre);
    const rawVolumes = Array.isArray(page.chapterListWithVolume)
      ? page.chapterListWithVolume
      : [];

    const catalog = [];
    const freeChapters = [];
    let running = 0;
    let rawChapterCount = 0;

    rawVolumes.forEach((volume, volumeIndex) => {
      const items = Array.isArray(volume)
        ? volume
        : Array.isArray(volume?.chapterList)
          ? volume.chapterList
          : Array.isArray(volume?.cs)
            ? volume.cs
            : [];
      if (!items.length) return;
      rawChapterCount += items.length;
      const volumeName = cleanVolumeName(
        items[0]?.volume_name || volume?.volume_name || volume?.name,
        volumeIndex,
      );
      const volumeChapters = [];
      for (const item of items) {
        running++;
        const free =
          Number(item.needPay || 0) === 0 &&
          !item.isChapterLock &&
          !item.isPaidPublication &&
          !item.isPaidStory;
        if (!free) continue;
        const parsedOrder = Number.parseInt(item.realChapterOrder, 10);
        const index = Number.isFinite(parsedOrder) && parsedOrder > 0 ? parsedOrder : running;
        const chapter = {
          id: String(item.itemId),
          title: cleanText(item.title, 160) || `第${index}章`,
          index,
        };
        volumeChapters.push(chapter);
        freeChapters.push({ ...chapter, volumeName });
      }
      if (volumeChapters.length) {
        catalog.push({
          name: volumeName,
          total: items.length,
          freeCount: volumeChapters.length,
          chapters: volumeChapters,
        });
      }
    });

    const meta = sourceMeta('fanqie');
    const wordCount = Number(page.wordNumber) || null;
    const totalChapters = Math.max(Number(page.chapterTotal) || 0, rawChapterCount);
    const freeCount = freeChapters.length;
    const paidCount = Math.max(totalChapters - freeCount, 0);
    const book = {
      source: 'fanqie',
      sourceName: meta.name,
      bookId: id,
      title: cleanText(page.bookName, 120),
      author: cleanText(page.author || page.authorName, 80) || '佚名',
      cover: fanqieCover(page.thumbUri || page.thumbUrl),
      intro: cleanText(page.abstract, 5000),
      category: tags[0] || '',
      tags: tags.slice(0, 5),
      status: fanqieStatus(page.creationStatus ?? page.status),
      words: wordCount ? `${formatCount(wordCount)}字` : '',
      wordCount,
      popularity: page.readCount ? `${formatCount(page.readCount)} 人在读` : '',
      score: null,
      isVip: paidCount > 0 ? 1 : 0,
      officialUrl: officialBookUrl('fanqie', id),
      freeCount,
      totalChapters,
      paidCount,
      isFullyFree: totalChapters > 0 && paidCount === 0,
      firstChapterId: freeChapters[0]?.id || null,
      catalog,
      freeChapters,
    };
    return book;
  });
}

function decodeFanqieParagraphs(content) {
  let unmapped = 0;
  const mapped = String(content || '').replace(/[\uE000-\uF8FF]/g, (ch) => {
    const value = FONT_MAP[String(ch.codePointAt(0))];
    if (value === undefined) {
      unmapped++;
      return '□';
    }
    return value;
  });
  const paragraphs = htmlToParagraphs(mapped);
  const plainText = paragraphs.join('');
  if (unmapped > 0 && plainText.length > 0 && unmapped * 40 > plainText.length) {
    throw new AppError('番茄小说更新了正文字体映射，本章暂时无法完整解析。', {
      status: 502,
      code: 'FONT_MAP_STALE',
    });
  }
  return { paragraphs, unmapped };
}

export async function getChapter(bookId, chapterId) {
  const id = String(bookId);
  const cid = String(chapterId);
  if (!/^\d{5,25}$/.test(id) || !/^\d{5,25}$/.test(cid)) {
    throw new AppError('无效的章节编号。', { status: 400, code: 'BAD_CHAPTER_ID' });
  }
  const detail = await getBookDetail(id);
  const officialUrl = detail.officialUrl;
  const position = detail.freeChapters.findIndex((chapter) => chapter.id === cid);
  if (position < 0) {
    if (detail.freeCount === 0) {
      throw new AppError('这本书目前没有可公开阅读的免费章节。', {
        status: 403,
        code: 'NO_FREE_CHAPTERS',
        extra: { officialUrl, bookTitle: detail.title },
      });
    }
    throw new AppError('这一章不在免费章节范围内。墨舟只收录官方免费部分，付费内容请前往官方阅读。', {
      status: 403,
      code: 'PAID_CHAPTER',
      extra: { officialUrl, bookTitle: detail.title },
    });
  }

  const chapterData = await memo(`fanqie:chapter:${cid}`, PUBLISH_TTL.CHAPTER, async () => {
    const state = await getState(`${ORIGIN}/reader/${cid}`);
    const data = state?.reader?.chapterData;
    if (!data) {
      throw new AppError('这一章暂时无法读取，可能已下架或需要登录。', {
        status: 502,
        code: 'CHAPTER_UNAVAILABLE',
        extra: { officialUrl, bookTitle: detail.title },
      });
    }
    if (Number(data.needPay || 0) !== 0) {
      throw new AppError('这一章需要付费或购买后才能阅读。', {
        status: 403,
        code: 'PAID_CHAPTER',
        extra: { officialUrl, bookTitle: detail.title },
      });
    }
    const content = String(data.content || '');
    if (!content.trim()) {
      throw new AppError('这一章的正文暂时没有获取到，请稍后再试。', {
        status: 502,
        code: 'EMPTY_CHAPTER',
        extra: { officialUrl, bookTitle: detail.title },
      });
    }
    const { paragraphs, unmapped } = decodeFanqieParagraphs(content);
    const expected = Number(data.chapterWordNumber) || 0;
    const actual = paragraphs.join('').length;
    // Fanqie sometimes returns a locked preview for paid chapters; refuse to
    // present a truncated chapter as if it were complete.
    if (expected > 600 && actual < expected * 0.3) {
      throw new AppError('官方只返回了这一章的试读片段，完整内容需要付费。', {
        status: 403,
        code: 'CHAPTER_PREVIEW_ONLY',
        extra: { officialUrl, bookTitle: detail.title },
      });
    }
    return {
      title: cleanText(data.title, 160),
      paragraphs,
      wordCount: expected || actual,
      volumeName: detail.freeChapters[position].volumeName || '',
      unmapped,
    };
  });

  const current = detail.freeChapters[position];
  const prevRaw = detail.freeChapters[position - 1] || null;
  const nextRaw = detail.freeChapters[position + 1] || null;
  const navEntry = (chapter) => {
    if (!chapter) return null;
    const gap = Math.abs(chapter.index - current.index) - 1;
    return {
      id: chapter.id,
      title: chapter.title,
      index: chapter.index,
      skipped: gap > 0 ? gap : 0,
    };
  };

  return {
    book: {
      source: detail.source,
      sourceName: detail.sourceName,
      bookId: detail.bookId,
      title: detail.title,
      author: detail.author,
      cover: detail.cover,
      officialUrl: detail.officialUrl,
      freeCount: detail.freeCount,
      totalChapters: detail.totalChapters,
      paidCount: detail.paidCount,
      category: detail.category,
    },
    chapter: {
      id: cid,
      title: chapterData.title || current.title,
      index: current.index,
      volumeName: chapterData.volumeName,
      paragraphs: chapterData.paragraphs,
      wordCount: chapterData.wordCount,
      warnings: chapterData.unmapped > 0 ? ['个别特殊符号未能解析，已用方框标记。'] : [],
    },
    nav: {
      prev: navEntry(prevRaw),
      next: navEntry(nextRaw),
      position: position + 1,
      total: detail.freeCount,
    },
    freeTotal: detail.freeCount,
    paidRemaining: detail.paidCount,
  };
}
