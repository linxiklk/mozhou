import iconv from 'iconv-lite';
import { AppError } from '../lib/errors.mjs';
import { memo } from '../lib/cache.mjs';
import { UA_DESKTOP } from '../lib/http.mjs';
import { cleanText, decodeEntities, normalizeStatus, unique } from '../lib/text.mjs';
import { PUBLISH_TTL, officialBookUrl, proxiedImage, sourceMeta } from '../lib/sources.mjs';

/**
 * 晋江文学城适配器（元数据型）。
 * 晋江页面使用 GBK/GB18030 编码，这里用 iconv-lite 解码；只取书籍资料，不抓正文。
 */
const SOURCE = 'jinjiang';
const meta = sourceMeta(SOURCE);
const ORIGIN = 'https://www.jjwxc.net';

function upstream(detail, message = '晋江文学城暂时没有响应，请稍后再试。') {
  return new AppError(message, {
    status: 502,
    code: 'UPSTREAM_UNAVAILABLE',
    extra: { detail: String(detail || '').slice(0, 240) },
  });
}

async function fetchGbk(url, timeoutMs = 15000) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        'user-agent': UA_DESKTOP,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9',
        referer: `${ORIGIN}/`,
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw upstream(error?.message || error);
  }
  if (!response.ok) throw upstream(`HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { html: iconv.decode(bytes, 'gb18030'), url: response.url };
}

function gbkQuery(value) {
  return Array.from(iconv.encode(value, 'gbk'))
    .map((byte) => `%${byte.toString(16).padStart(2, '0').toUpperCase()}`)
    .join('');
}

function assertKeyword(keyword) {
  const value = String(keyword || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!value) throw new AppError('请输入想搜索的书名或作者。', { status: 400, code: 'EMPTY_KEYWORD' });
  return value;
}

function assertBookId(bookId) {
  const value = String(bookId || '').trim();
  if (!/^\d{1,10}$/.test(value)) {
    throw new AppError('没有找到这本书。', { status: 404, code: 'BOOK_NOT_FOUND' });
  }
  return value;
}

function splitInfoFields(infoText) {
  const fields = new Map();
  for (const part of String(infoText || '').split(/[┃|]/)) {
    const trimmed = part.trim();
    const match = trimmed.match(/^([^：:]{1,8})\s*[：:]\s*(.*)$/);
    if (!match) continue;
    const key = match[1].replace(/\s+/g, '');
    if (!fields.has(key)) fields.set(key, match[2].trim());
  }
  return fields;
}

function typeParts(typeText) {
  return unique(
    String(typeText || '')
      .split('-')
      .map((part) => cleanText(part, 24))
      .filter(Boolean),
  );
}

function extraTags(otherText) {
  return String(otherText || '')
    .split(/[\s、,，;；/]+/)
    .map((part) => cleanText(part, 24))
    .filter(Boolean);
}

function parseSearchPage(html) {
  const headRe = /<h3[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/gi;
  const heads = [];
  let match;
  while ((match = headRe.exec(html))) {
    heads.push({ index: match.index, end: headRe.lastIndex, heading: match[1] });
  }
  const books = [];
  for (let i = 0; i < heads.length; i += 1) {
    const head = heads[i];
    const block = html.slice(head.index, i + 1 < heads.length ? heads[i + 1].index : head.index + 9000);
    const id = head.heading.match(/onebook\.php\?novelid=(\d+)/i)?.[1];
    if (!id) continue;
    const title = cleanText(head.heading, 80).replace(/\s*[（(]\d{4}-\d{2}-\d{2}[）)]\s*/g, '').trim();
    if (!title) continue;

    const intro = cleanText(block.match(/<div[^>]*class=["'][^"']*\bintro\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1], 1500);
    const infoHtml = block.match(/<div[^>]*class=["'][^"']*\binfo\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
    const infoText = cleanText(infoHtml, 500);
    const fields = splitInfoFields(infoText);
    const author = cleanText(fields.get('作者'), 40) || '佚名';
    const typeText = cleanText(fields.get('文章类型'), 80);
    const parts = typeParts(typeText);
    const tags = unique([...parts.slice(1), ...extraTags(fields.get('其它'))]).slice(0, 10);
    const status = normalizeStatus(fields.get('进度') || '');
    const date = head.heading.match(/\((\d{4}-\d{2}-\d{2})\)/)?.[1] || '';

    books.push({
      source: SOURCE,
      sourceName: meta.name,
      bookId: id,
      title,
      author,
      cover: null,
      intro,
      category: parts.join(' · ') || typeText,
      tags: tags.length ? tags : parts,
      status,
      words: '',
      wordCount: null,
      popularity: date ? `最近更新 ${date}` : '',
      score: '',
      isVip: null,
      officialUrl: officialBookUrl(SOURCE, id),
      readable: false,
    });
  }
  return books.slice(0, 20);
}

export async function search(keyword) {
  const query = assertKeyword(keyword);
  return memo(`${SOURCE}:search:${query}`, PUBLISH_TTL.SEARCH, async () => {
    const url = `${ORIGIN}/search.php?kw=${gbkQuery(query)}&t=1&version=1&ord=`;
    const { html } = await fetchGbk(url);
    return parseSearchPage(html);
  });
}

export async function getBookDetail(bookId) {
  const id = assertBookId(bookId);
  return memo(`${SOURCE}:book:${id}`, PUBLISH_TTL.BOOK, async () => {
    const { html } = await fetchGbk(`${ORIGIN}/onebook.php?novelid=${id}`);
    const h1 = html.match(/<h1[^>]*itemprop=["']name["'][^>]*>([\s\S]*?)<\/h1>/i)?.[1];
    const title =
      cleanText(h1, 80) ||
      cleanText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1], 120)?.match(/《([^》]+)》/)?.[1] ||
      '';
    if (!title) {
      throw new AppError('这本书在晋江文学城暂时无法打开。', {
        status: 404,
        code: 'BOOK_NOT_FOUND',
        extra: { officialUrl: officialBookUrl(SOURCE, id) },
      });
    }

    const author =
      cleanText(html.match(/itemprop=["']author["'][^>]*>([\s\S]*?)<\/span>/i)?.[1], 40) ||
      cleanText(html.match(/作者\s*[：:]\s*<a[^>]*>([\s\S]*?)<\/a>/i)?.[1], 40) ||
      '佚名';
    const intro =
      cleanText(html.match(/<div[^>]*id=["']novelintro["'][^>]*>([\s\S]*?)<\/div>/i)?.[1], 2000) ||
      cleanText(html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1], 1500);

    const coverTag = html.match(/<img[^>]*class=["'][^"']*noveldefaultimage[^"']*["'][^>]*>/i)?.[0] || '';
    const coverRaw =
      coverTag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ||
      coverTag.match(/\b_src\s*=\s*["']([^"']+)["']/i)?.[1] ||
      '';
    const cover = /^https?:\/\//i.test(coverRaw) || coverRaw.startsWith('//') ? proxiedImage(coverRaw) : null;

    const typeText = cleanText(html.match(/itemprop=["']genre["'][^>]*>([\s\S]*?)<\/span>/i)?.[1], 80);
    const genreParts = typeParts(typeText);
    const labelIndex = html.search(/内容标签\s*[：:]/);
    let labelTags = [];
    if (labelIndex >= 0) {
      const labelSeg = html.slice(labelIndex, labelIndex + 1200);
      labelTags = [...labelSeg.matchAll(/bookbase\.php\?bq=\d+[^>]*>([\s\S]*?)<\/a>/gi)]
        .map((item) => cleanText(item[1], 24))
        .filter(Boolean);
    }
    const tags = unique([...genreParts, ...labelTags]).slice(0, 12);
    const statusText = cleanText(html.match(/itemprop=["']updataStatus["'][^>]*>([\s\S]*?)<\/span>/i)?.[1], 20);
    const words = cleanText(html.match(/itemprop=["']wordCount["'][^>]*>([\s\S]*?)<\/span>/i)?.[1], 24);
    const wordCount = Number(words.replace(/[^\d]/g, '')) || null;
    const score = cleanText(html.match(/itemprop=["']scoreCount["'][^>]*>([\s\S]*?)<\/span>/i)?.[1], 24);

    return {
      source: SOURCE,
      sourceName: meta.name,
      bookId: id,
      title,
      author,
      cover,
      intro,
      category: genreParts.join(' · ') || typeText,
      tags,
      status: normalizeStatus(statusText),
      words,
      wordCount,
      popularity: score ? `文章积分 ${score}` : '',
      score,
      isVip: null,
      officialUrl: officialBookUrl(SOURCE, id),
      readable: false,
    };
  });
}

export const name = meta.name;
