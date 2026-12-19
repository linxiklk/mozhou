const NAMED_ENTITIES = {
  nbsp: '\u00a0',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  hellip: '…',
  mdash: '—',
  ndash: '–',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  times: '×',
  emsp: '\u2003',
  ensp: '\u2002',
  thinsp: '\u2009',
};

export function decodeEntities(input) {
  return String(input)
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, dec) => {
      const cp = Number(dec);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (m, name) => {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : m;
    });
}

/** Remove control chars except newline / tab and clamp absurd lengths. */
export function cleanText(value, maxLength = 6000) {
  if (value === null || value === undefined) return '';
  let text = String(value)
    // Book blurbs are sometimes served as HTML even though the metadata is a
    // plain string. Keep the readable text, never literal tags like <br>.
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n');
  text = decodeEntities(text).replace(/[ \t\u3000]{2,}/g, ' ');
  if (text.length > maxLength) text = text.slice(0, maxLength);
  return text.replace(/[ \t\u3000]+$/gm, '').trim();
}

/**
 * Turn the chapter HTML fragments returned by either source into safe plain
 * paragraphs. All tags are stripped here; the browser only ever receives text.
 */
export function htmlToParagraphs(input) {
  let text = String(input || '');
  text = text.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div|section|h[1-6]|li)\s*>/gi, '\n');
  text = text.replace(/<(p|div|section|h[1-6]|li)(?:\s[^>]*)?>/gi, '\n');
  text = text.replace(/<[^>]*>/g, '');
  text = decodeEntities(text);
  text = text
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\r\n?/g, '\n');

  const paragraphs = [];
  for (const line of text.split('\n')) {
    const cleaned = line.replace(/^[\s\u3000]+|[\s\u3000]+$/g, '').replace(/[ \t\u3000]{2,}/g, ' ');
    if (cleaned) paragraphs.push(cleaned);
  }
  return paragraphs;
}

export function paragraphsToText(paragraphs) {
  return paragraphs.join('\n');
}

export function charCount(text) {
  return String(text).replace(/\s+/g, '').length;
}

export function trimNumber(value) {
  return value
    .toFixed(2)
    .replace(/\.?0+$/, '');
}

export function formatCount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1e8) return `${trimNumber(n / 1e8)}亿`;
  if (n >= 1e4) return `${trimNumber(n / 1e4)}万`;
  return String(Math.round(n));
}

export function normalizeStatus(raw) {
  const value = cleanText(raw, 20);
  if (!value) return '';
  if (/完|结/.test(value)) return '已完结';
  if (/连载|更新/.test(value)) return '连载中';
  return value;
}

export function unique(list) {
  return [...new Set(list.filter(Boolean))];
}
