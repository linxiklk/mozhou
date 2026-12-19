import { AppError } from '../lib/errors.mjs';
import { memo } from '../lib/cache.mjs';
import { fetchText, UA_DESKTOP } from '../lib/http.mjs';
import { cleanText, decodeEntities, formatCount, normalizeStatus, unique } from '../lib/text.mjs';
import { PUBLISH_TTL, officialBookUrl, proxiedImage, sourceMeta } from '../lib/sources.mjs';

/**
 * 纵横中文网适配器（元数据型）。
 * 只检索书籍资料、封面和简介，不抓取正文；阅读请前往官方页面。
 */
const SOURCE = 'zongheng';
const meta = sourceMeta(SOURCE);
const SEARCH_API = 'https://search.zongheng.com/search/book';
const SEARCH_REFERER = 'https://search.zongheng.com/';
const COVER_ORIGIN = 'https://static.zongheng.com/upload';

function upstream(detail, message = '纵横中文网暂时没有响应，请稍后再试。') {
  return new AppError(message, {
    status: 502,
    code: 'UPSTREAM_UNAVAILABLE',
    extra: { detail: String(detail || '').slice(0, 240) },
  });
}

function assertKeyword(keyword) {
  const value = String(keyword || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!value) throw new AppError('请输入想搜索的书名或作者。', { status: 400, code: 'EMPTY_KEYWORD' });
  return value;
}

function assertBookId(bookId) {
  const value = String(bookId || '').trim();
  if (!/^\d{3,12}$/.test(value)) {
    throw new AppError('没有找到这本书。', { status: 404, code: 'BOOK_NOT_FOUND' });
  }
  return value;
}

function coverUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) return null;
  if (value.startsWith('//')) value = `https:${value}`;
  else if (value.startsWith('/')) value = `${COVER_ORIGIN}${value}`;
  return proxiedImage(value);
}

function splitKeywords(value) {
  return unique(
    String(value || '')
      .split(/[、,，;；|/]+/)
      .map((item) => cleanText(item, 24))
      .filter(Boolean),
  ).slice(0, 10);
}

function normalizeBook(raw) {
  const bookId = String(raw.bookId ?? raw.book_id ?? '').trim();
  const categoryParts = unique([cleanText(raw.catePName, 24), cleanText(raw.cateFineName, 24)].filter(Boolean));
  const serial = Number(raw.serialStatus);
  const status = serial === 1 ? '已完结' : serial === 0 ? '连载中' : '';
  const tags = unique([...splitKeywords(raw.keyword), ...categoryParts]).slice(0, 12);
  const wordCount = Number(raw.totalWord) > 0 ? Number(raw.totalWord) : null;

  return {
    source: SOURCE,
    sourceName: meta.name,
    bookId,
    title: cleanText(decodeEntities(String(raw.name || '').replace(/<[^>]*>/g, '')), 80),
    author: cleanText(raw.authorName, 40) || '佚名',
    cover: coverUrl(raw.coverUrl || raw.coverUrlNonLogo),
    intro: cleanText(raw.description, 1500),
    category: categoryParts.join(' · '),
    tags,
    status,
    words: wordCount ? formatCount(wordCount) : '',
    wordCount,
    popularity: '',
    score: '',
    isVip: null,
    officialUrl: officialBookUrl(SOURCE, bookId),
    readable: false,
  };
}

function parseMetaTags(html) {
  const map = new Map();
  const tagRe = /<meta\b[^>]*>/gi;
  let match;
  while ((match = tagRe.exec(html))) {
    const tag = match[0];
    const key =
      tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() ||
      '';
    const content = tag.match(/\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i);
    const value = content ? (content[1] ?? content[2]) : '';
    if (key && value && !map.has(key)) map.set(key, decodeEntities(value).trim());
  }
  return map;
}

function introFromDescription(description) {
  let value = String(description || '');
  const marker = value.match(/观看小说\s*[：:]\s*/);
  if (marker) value = value.slice(marker.index + marker[0].length);
  value = value.replace(/^content\s*=\s*/i, '').replace(/&quot;|["“”]/g, '');
  return cleanText(value, 1500);
}

export async function search(keyword) {
  const query = assertKeyword(keyword);
  return memo(`${SOURCE}:search:${query}`, PUBLISH_TTL.SEARCH, async () => {
    const params = new URLSearchParams({
      keyword: query,
      sort: '',
      pageNo: '1',
      pageNum: '20',
      isFromHuayu: '0',
    });
    let text;
    try {
      ({ text } = await fetchText(`${SEARCH_API}?${params.toString()}`, {
        headers: {
          'user-agent': UA_DESKTOP,
          accept: 'application/json, text/plain, */*',
          referer: SEARCH_REFERER,
        },
        timeoutMs: 15000,
        retries: 1,
      }));
    } catch (error) {
      throw upstream(error?.extra?.detail || error?.message || error);
    }

    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw upstream('纵横搜索返回了无法解析的内容。');
    }
    if (!payload || Number(payload.code) !== 0) {
      throw upstream(payload?.msg || `纵横搜索返回 code=${payload?.code}`);
    }

    const list = payload?.data?.datas?.list;
    if (!Array.isArray(list)) return [];
    return list
      .map(normalizeBook)
      .filter((book) => book.bookId && book.title)
      .slice(0, 20);
  });
}

export async function getBookDetail(bookId) {
  const id = assertBookId(bookId);
  return memo(`${SOURCE}:book:${id}`, PUBLISH_TTL.BOOK, async () => {
    let html;
    try {
      ({ text: html } = await fetchText(`https://www.zongheng.com/detail/${id}`, {
        headers: {
          'user-agent': UA_DESKTOP,
          accept: 'text/html,application/xhtml+xml',
          'accept-language': 'zh-CN,zh;q=0.9',
          referer: SEARCH_REFERER,
        },
        timeoutMs: 15000,
        retries: 1,
      }));
    } catch (error) {
      throw upstream(error?.extra?.detail || error?.message || error);
    }

    const metaMap = parseMetaTags(html);
    const title =
      cleanText(metaMap.get('og:novel:book_name'), 80) ||
      cleanText(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1], 80) ||
      cleanText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1], 80)?.replace(/[-_].*$/, '') ||
      '';
    if (!title) {
      throw new AppError('这本书在纵横中文网暂时无法打开。', {
        status: 404,
        code: 'BOOK_NOT_FOUND',
        extra: { officialUrl: officialBookUrl(SOURCE, id) },
      });
    }

    const category = cleanText(metaMap.get('og:novel:category'), 60);
    return {
      source: SOURCE,
      sourceName: meta.name,
      bookId: id,
      title,
      author: cleanText(metaMap.get('og:novel:author'), 40) || '佚名',
      cover: coverUrl(metaMap.get('og:image')),
      intro: introFromDescription(metaMap.get('og:description') || metaMap.get('description')),
      category,
      tags: category ? category.split(/[·/\s]+/).map((item) => cleanText(item, 24)).filter(Boolean) : [],
      status: normalizeStatus(metaMap.get('og:novel:status') || ''),
      words: '',
      wordCount: null,
      popularity: '',
      score: '',
      isVip: null,
      officialUrl: officialBookUrl(SOURCE, id),
      readable: false,
    };
  });
}

export const name = meta.name;
