export const PUBLISH_TTL = {
  HOME: 10 * 60 * 1000,
  SEARCH: 2 * 60 * 1000,
  BOOK: 10 * 60 * 1000,
  CHAPTER: 20 * 60 * 1000,
};

export const SOURCES = {
  fanqie: {
    id: 'fanqie',
    name: '番茄小说',
    shortName: '番茄',
    color: '#f0643c',
    readable: true,
    home: true,
  },
  qidian: {
    id: 'qidian',
    name: '起点中文网',
    shortName: '起点',
    color: '#c63b30',
    readable: true,
    home: true,
  },
  zongheng: {
    id: 'zongheng',
    name: '纵横中文网',
    shortName: '纵横',
    color: '#2f6fed',
    readable: false,
    home: false,
  },
  jinjiang: {
    id: 'jinjiang',
    name: '晋江文学城',
    shortName: '晋江',
    color: '#2e9e73',
    readable: false,
    home: false,
  },
};

export function sourceMeta(source) {
  return SOURCES[source] || { id: source, name: source, shortName: source, color: '#8a7a66' };
}

export function officialBookUrl(source, bookId) {
  if (source === 'fanqie') return `https://fanqienovel.com/page/${bookId}`;
  if (source === 'qidian') return `https://www.qidian.com/book/${bookId}/`;
  if (source === 'zongheng') return `https://www.zongheng.com/detail/${bookId}`;
  if (source === 'jinjiang') return `https://www.jjwxc.net/onebook.php?novelid=${bookId}`;
  if (source === 'local') return '';
  return '';
}

export function normalizeRemoteUrl(remote) {
  if (!remote) return null;
  let value = String(remote).trim();
  if (!value) return null;
  if (value.startsWith('//')) value = `https:${value}`;
  if (!/^https?:\/\//i.test(value)) return null;
  return value;
}

export function proxiedImage(remote) {
  const normalized = normalizeRemoteUrl(remote);
  if (!normalized) return null;
  return `/api/image?url=${encodeURIComponent(normalized)}`;
}

export function qidianCoverUrl(bookId, size = 180) {
  return `https://bookcover.yuewen.com/qdbimg/349573/${bookId}/${size}`;
}
