import { AppError } from '../lib/errors.mjs';
import { memo } from '../lib/cache.mjs';
import { fetchText, parseSsHtml, UA_MOBILE } from '../lib/http.mjs';
import {
  charCount,
  cleanText,
  formatCount,
  htmlToParagraphs,
  normalizeStatus,
  unique,
} from '../lib/text.mjs';
import {
  officialBookUrl,
  proxiedImage,
  PUBLISH_TTL,
  qidianCoverUrl,
  sourceMeta,
} from '../lib/sources.mjs';

const MOBILE_ORIGIN = 'https://m.qidian.com';
const HEADERS = {
  'user-agent': UA_MOBILE,
  referer: 'https://m.qidian.com/',
};

function qidianError(message = '起点中文网暂时无法访问，请稍后再试。', code = 'UPSTREAM_UNAVAILABLE') {
  return new AppError(message, { status: 502, code });
}

async function getPageData(url) {
  const { text } = await fetchText(url, { headers: HEADERS, retries: 2 });
  const data = parseSsHtml(text);
  if (!data) {
    throw qidianError('起点中文网页面结构发生变化，暂时无法解析。', 'UPSTREAM_PARSE_ERROR');
  }
  return data;
}

function bookIdentity(id) {
  return String(id ?? '').trim();
}

function normalizeSearchBook(raw) {
  const bookId = bookIdentity(raw?.bid);
  const title = cleanText(raw?.bName, 120);
  if (!/^\d{5,25}$/.test(bookId) || !title) return null;
  const meta = sourceMeta('qidian');
  const img = raw.imgUrl
    ? raw.imgUrl.startsWith('//')
      ? `https:${raw.imgUrl}`
      : raw.imgUrl
    : qidianCoverUrl(bookId, 180);
  const categories = unique([
    cleanText(raw.cat, 40),
    cleanText(raw.subCateName, 40),
  ]);
  const favorite = cleanText(raw.favoriteCnt, 30);
  return {
    source: 'qidian',
    sourceName: meta.name,
    bookId,
    title,
    author: cleanText(raw.bAuth, 80) || '佚名',
    cover: proxiedImage(img),
    intro: cleanText(raw.desc, 1500),
    category: categories.join(' · '),
    tags: categories,
    status: normalizeStatus(raw.state),
    words: cleanText(raw.cnt, 30),
    wordCount: null,
    popularity: favorite ? `${favorite} 收藏` : '',
    score: null,
    isVip: Number(raw.isVip) || 0,
    officialUrl: officialBookUrl('qidian', bookId),
  };
}

export async function search(keyword) {
  return memo(`qidian:search:${keyword}`, PUBLISH_TTL.SEARCH, async () => {
    const url = `${MOBILE_ORIGIN}/soushu/${encodeURIComponent(keyword)}.html`;
    const data = await getPageData(url);
    const records = Array.isArray(data?.bookInfo?.records) ? data.bookInfo.records : [];
    return records.map(normalizeSearchBook).filter(Boolean);
  });
}

function homeBook(raw, { withMeta = false } = {}) {
  const bookId = bookIdentity(raw?.bid);
  const title = cleanText(raw?.bName, 120);
  if (!/^\d{5,25}$/.test(bookId) || !title) return null;
  const meta = sourceMeta('qidian');
  const categories = unique([
    withMeta ? cleanText(raw.cat, 40) : '',
    withMeta ? cleanText(raw.subCateName, 40) : '',
  ]);
  return {
    source: 'qidian',
    sourceName: meta.name,
    bookId,
    title,
    author: cleanText(raw.bAuth, 80) || '佚名',
    cover: proxiedImage(qidianCoverUrl(bookId, 180)),
    intro: withMeta ? cleanText(raw.desc, 1200) : '',
    category: categories.join(' · '),
    tags: categories,
    status: withMeta ? normalizeStatus(raw.state) : '',
    words: withMeta ? cleanText(raw.cnt, 30) : '',
    wordCount: null,
    popularity: '',
    score: null,
    isVip: null,
    officialUrl: officialBookUrl('qidian', bookId),
  };
}

function homeShelf(id, title, subtitle, records, options) {
  const seen = new Set();
  const books = [];
  for (const record of records) {
    const book = homeBook(record, options);
    if (!book || seen.has(book.bookId)) continue;
    seen.add(book.bookId);
    books.push(book);
  }
  return books.length ? { id, title, subtitle, source: 'qidian', books } : null;
}

export async function getHome() {
  return memo('qidian:home', PUBLISH_TTL.HOME, async () => {
    const data = await getPageData(`${MOBILE_ORIGIN}/`);
    const limitFree = Array.isArray(data.limitFree) ? data.limitFree : [];
    const hotRank = Array.isArray(data.hotRank) ? data.hotRank : [];
    const bestSell = Array.isArray(data.bestSell) ? data.bestSell : [];
    const newSell = Array.isArray(data.newSell) ? data.newSell : [];

    const shelves = [
      homeShelf(
        'qidian-hot',
        '起点热榜',
        '此刻最多人在追的故事',
        hotRank,
        { withMeta: false },
      ),
      homeShelf(
        'qidian-limitfree',
        '起点限免',
        '官方限时免费，先读为快',
        limitFree,
        { withMeta: false },
      ),
      homeShelf(
        'qidian-editor',
        '起点口碑',
        '完本与连载中的口碑之作',
        [...bestSell, ...newSell],
        { withMeta: true },
      ),
    ].filter(Boolean);

    const heroBookIds = [];
    if (limitFree[0]?.bid) heroBookIds.push(String(limitFree[0].bid));
    else if (hotRank[0]?.bid) heroBookIds.push(String(hotRank[0].bid));

    return { shelves, heroBookIds };
  });
}

function buildCatalog(catalogData) {
  const rawVolumes = Array.isArray(catalogData?.vs) ? catalogData.vs : [];
  const catalog = [];
  const freeChapters = [];
  const volumeOrder = [];
  let running = 0;
  let rawChapterCount = 0;

  rawVolumes.forEach((volume, volumeIndex) => {
    const chapters = Array.isArray(volume?.cs) ? volume.cs : [];
    if (!chapters.length) return;
    rawChapterCount += chapters.length;
    const volumeName = cleanText(volume.vN, 80) || `第${volumeIndex + 1}卷`;
    const volumeChapters = [];
    for (const chapter of chapters) {
      running++;
      const free = Number(chapter.sS) === 1;
      if (!free) continue;
      const parsedOrder = Number(chapter.uuid);
      const index =
        Number.isFinite(parsedOrder) && parsedOrder > 0 ? parsedOrder : running;
      const item = {
        id: String(chapter.id),
        title: cleanText(chapter.cN, 160) || `第${index}章`,
        index,
      };
      volumeChapters.push(item);
      freeChapters.push({ ...item, volumeName });
    }
    if (volumeChapters.length) {
      volumeOrder.push({ name: volumeName, firstChapterId: volumeChapters[0].id });
      catalog.push({
        name: volumeName,
        total: chapters.length,
        freeCount: volumeChapters.length,
        chapters: volumeChapters,
      });
    }
  });

  // 起点不少书把“作品相关 / 感言 / 番外”放在免费目录最前面，直接拿
  // 第一免费章作为“开始阅读”会停在作者的感言里。优先从正文卷开始，
  // 如果没有明显的正文卷则退回第一免费章。
  const AUX_VOLUME_RE = /作品相关|感言|公告|请假|设定|番外|附录|杂谈|后记|彩蛋|完本/;
  const startVolume =
    volumeOrder.find((volume) => !AUX_VOLUME_RE.test(volume.name)) || volumeOrder[0];

  return {
    catalog,
    freeChapters,
    rawChapterCount,
    startChapterId: startVolume?.firstChapterId || freeChapters[0]?.id || null,
  };
}

export async function getBookDetail(bookId) {
  const id = bookIdentity(bookId);
  if (!/^\d{5,25}$/.test(id)) {
    throw new AppError('无效的书籍编号。', { status: 400, code: 'BAD_BOOK_ID' });
  }
  return memo(`qidian:book:${id}`, PUBLISH_TTL.BOOK, async () => {
    const [detailData, catalogData] = await Promise.all([
      getPageData(`${MOBILE_ORIGIN}/book/${id}/`),
      getPageData(`${MOBILE_ORIGIN}/book/${id}/catalog/`),
    ]);
    const info = detailData?.bookInfo;
    if (!info || !info.bookName) {
      throw new AppError('没有找到这本书，可能已下架。', {
        status: 404,
        code: 'BOOK_NOT_FOUND',
      });
    }

    const { catalog, freeChapters, rawChapterCount, startChapterId } = buildCatalog(catalogData);
    const tags = unique([
      ...(Array.isArray(info.bookLabels) ? info.bookLabels.map((tag) => cleanText(tag?.tag, 30)) : []),
      cleanText(info.chanName, 30),
      cleanText(info.subCateName, 30),
    ]).slice(0, 6);
    const categories = unique([
      cleanText(info.chanName, 40),
      cleanText(info.subCateName, 40),
    ]);
    const wordCount = Number(info.wordsCnt) || null;
    const totalChapters = Math.max(
      Number(catalogData?.chapterTotalCnt) || 0,
      Number(detailData?.cTCnt) || 0,
      rawChapterCount,
    );
    const freeCount = freeChapters.length;
    const paidCount = Math.max(totalChapters - freeCount, 0);
    const meta = sourceMeta('qidian');

    return {
      source: 'qidian',
      sourceName: meta.name,
      bookId: id,
      title: cleanText(info.bookName, 120),
      author: cleanText(info.authorName, 80) || '佚名',
      cover: proxiedImage(qidianCoverUrl(id, 600)),
      intro: cleanText(info.desc, 5000),
      category: categories.join(' · '),
      tags,
      status: normalizeStatus(info.actionStatus || info.bookStatus),
      words: cleanText(info.showWordsCnt, 30) || (wordCount ? `${formatCount(wordCount)}字` : ''),
      wordCount,
      popularity: info.collect ? `${formatCount(info.collect)} 收藏` : '',
      score: null,
      isVip: Number(info.isVip) || 0,
      officialUrl: officialBookUrl('qidian', id),
      freeCount,
      totalChapters,
      paidCount,
      isFullyFree: totalChapters > 0 && paidCount === 0,
      firstChapterId: startChapterId,
      catalog,
      freeChapters,
      // Not for the public payload; getChapter uses this for the auth-free note.
      _lastUpdate: cleanText(info.updChapterName, 160),
    };
  });
}

export async function getChapter(bookId, chapterId) {
  const id = bookIdentity(bookId);
  const cid = bookIdentity(chapterId);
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
  const current = detail.freeChapters[position];

  const chapterData = await memo(
    `qidian:chapter:${id}:${cid}`,
    PUBLISH_TTL.CHAPTER,
    async () => {
      const data = await getPageData(`${MOBILE_ORIGIN}/chapter/${id}/${cid}/`);
      const info = data?.chapterInfo;
      if (!info) {
        throw new AppError('这一章暂时无法读取，可能已下架或需要登录。', {
          status: 502,
          code: 'CHAPTER_UNAVAILABLE',
          extra: { officialUrl, bookTitle: detail.title },
        });
      }
      if (Number(info.vipStatus) !== 0) {
        throw new AppError('这一章需要付费或购买后才能阅读。', {
          status: 403,
          code: 'PAID_CHAPTER',
          extra: { officialUrl, bookTitle: detail.title },
        });
      }
      const content = String(info.content || '');
      if (!content.trim()) {
        throw new AppError('这一章的正文暂时没有获取到，请稍后再试。', {
          status: 502,
          code: 'EMPTY_CHAPTER',
          extra: { officialUrl, bookTitle: detail.title },
        });
      }
      const paragraphs = htmlToParagraphs(content);
      const textLength = paragraphs.join('').length;
      const expected = Number(info.actualWords || info.wordsCount) || 0;
      // Qidian returns a short preview for paid chapters (vipStatus=1), but
      // also check length defensively so a truncated body is never presented.
      if (expected > 600 && textLength < expected * 0.25) {
        throw new AppError('官方只返回了这一章的试读片段，完整内容需要付费。', {
          status: 403,
          code: 'CHAPTER_PREVIEW_ONLY',
          extra: { officialUrl, bookTitle: detail.title },
        });
      }
      if (!paragraphs.length) {
        throw new AppError('这一章的正文为空，请稍后再试。', {
          status: 502,
          code: 'EMPTY_CHAPTER',
          extra: { officialUrl, bookTitle: detail.title },
        });
      }
      const authorSay = cleanText(htmlToParagraphs(info.authorSay || '').join(' '), 500);
      return {
        title: cleanText(info.chapterName, 160),
        paragraphs,
        wordCount: expected || charCount(paragraphs.join('')),
        volumeName: cleanText(info.extra?.volumeName, 80),
        authorSay,
      };
    },
  );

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
      volumeName: chapterData.volumeName || current.volumeName || '',
      paragraphs: chapterData.paragraphs,
      wordCount: chapterData.wordCount,
      authorSay: chapterData.authorSay || '',
      warnings: [],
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
