/* ==========================================================================
   墨舟 · 书籍详情（含读者标签与目录）与云端书架 / 本地导入
   ========================================================================== */

import {
  state, esc, ic, EXTERNAL_SOURCES, sourceMeta, sourceTagHtml, formatCount, formatBytes,
  formatDate, coverHtml, bookFlag, safeExternal, bookHash, chapterHash, makeHash,
  isExternalReadable, progressPercent, api, showToast, confirmDialog, stateCard,
  pageErrorState, openAuthDialog, refreshCloud,
} from './core.js';

const SOURCE_IDS = new Set(['fanqie', 'qidian', 'zongheng', 'jinjiang', 'local']);
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

function toInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

function cleanStrings(list, limit = 24) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const text = String(raw ?? '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

function enc(value) {
  return encodeURIComponent(String(value ?? ''));
}

function notifyAuthExpired(error) {
  if (error?.status !== 401) return false;
  state.user = null;
  state.cloud = null;
  window.dispatchEvent(new Event('mozhou:auth-expired'));
  showToast('登录状态已过期，请重新登录。', 'error');
  openAuthDialog('login');
  return true;
}

function authGateContent({ icon, title, message, features = [] }) {
  return `<div class="view container"><div class="auth-gate">${stateCard({
    icon,
    title,
    message,
    features,
    actions: `<button type="button" class="btn btn-primary" data-action="open-auth">${ic('login')}登录 / 注册</button><a class="btn btn-ghost" href="#/">先回书城</a>`,
  })}</div></div>`;
}

/* ==========================================================================
   书籍详情
   ========================================================================== */

function normalizeCatalog(rawCatalog) {
  return (Array.isArray(rawCatalog) ? rawCatalog : [])
    .map((volume, volumeIndex) => {
      const chapters = (Array.isArray(volume?.chapters) ? volume.chapters : [])
        .map((chapter, chapterIndex) => ({
          id: String(chapter?.id ?? ''),
          title: String(chapter?.title || '未命名章节'),
          index: Math.max(1, toInt(chapter?.index, chapterIndex + 1)),
        }))
        .filter((chapter) => chapter.id);
      return {
        name: String(volume?.name || `第 ${volumeIndex + 1} 卷`),
        total: Math.max(chapters.length, toInt(volume?.total, chapters.length)),
        freeCount: toInt(volume?.freeCount, chapters.length),
        chapters,
      };
    })
    .filter((volume) => volume.chapters.length > 0);
}

function normalizeBookDetail(raw, source, fallbackId) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const isLocal = source === 'local';
  const catalog = normalizeCatalog(data.catalog);
  const flat = catalog.flatMap((volume) => volume.chapters);
  const freeCount = toInt(data.freeCount, flat.length);
  const totalChapters = toInt(data.totalChapters, flat.length);
  const paidCount = toInt(data.paidCount, Math.max(0, totalChapters - freeCount));
  const wordCount = toInt(data.wordCount, 0);
  return {
    source,
    sourceName: String(data.sourceName || sourceMeta(source).name),
    bookId: String(data.bookId ?? fallbackId),
    title: String(data.title || '未命名'),
    author: String(data.author || '佚名'),
    cover: typeof data.cover === 'string' ? data.cover : '',
    intro: String(data.intro || ''),
    category: String(data.category || ''),
    tags: cleanStrings(data.tags, 24),
    status: String(data.status || ''),
    words: String(data.words || ''),
    wordCount,
    popularity: String(data.popularity || ''),
    freeCount,
    totalChapters,
    paidCount,
    isFullyFree: Boolean(data.isFullyFree) || (paidCount === 0 && freeCount > 0),
    readable: isLocal ? true : isExternalReadable(source, data),
    isLocal,
    officialUrl: safeExternal(data.officialUrl),
    firstChapterId: data.firstChapterId != null && String(data.firstChapterId) ? String(data.firstChapterId) : (flat[0]?.id || null),
    catalog,
  };
}

function noticeMarkup(book) {
  const meta = sourceMeta(book.source);
  const total = book.totalChapters;
  const free = book.freeCount;
  const paid = book.paidCount;
  if (book.isLocal) {
    return `<div class="book-notice is-local">${ic('lock')}<div><strong>这是一本本地导入的书。</strong> 正文与导入信息只保存在你的云端账号中，其他读者看不到，也不会出现在公开榜单和读者标签里。</div></div>`;
  }
  if (!book.readable) {
    return `<div class="book-notice is-meta">${ic('info')}<div><strong>${esc(meta.name)}暂时只提供书籍资料。</strong> 墨舟收录了这本书的搜索结果、简介与官方页面信息，还没有接入站内正文；可以点击“前往官方页面”阅读原文。</div></div>`;
  }
  if (book.isFullyFree && total > 0) {
    return `<div class="book-notice">${ic('check')}<div><strong>全书免费。</strong> 本书共 ${formatCount(total)} 章，目录中的章节均为官方公开的免费内容，可以在墨舟从头读到尾。</div></div>`;
  }
  if (paid > 0 && total > 0) {
    return `<div class="book-notice">${ic('info')}<div><strong>只看免费章节。</strong> 本书共 ${formatCount(total)} 章，其中 ${formatCount(free)} 章为官方公开的免费章节，可在墨舟直接阅读；其余 ${formatCount(paid)} 章为付费或暂未开放内容，墨舟不提供，也不会绕过付费限制。</div></div>`;
  }
  return `<div class="book-notice">${ic('info')}<div><strong>官方免费章节。</strong> 目录中可读的章节为官方公开的免费内容；墨舟不提供付费章节，也不会绕过平台的付费限制。</div></div>`;
}

function catalogVolumeMarkup(catalog, keyword) {
  const q = String(keyword || '').trim().toLowerCase();
  let matched = 0;
  const volumes = catalog
    .map((volume) => {
      const chapters = q
        ? volume.chapters.filter((chapter) => chapter.title.toLowerCase().includes(q) || String(chapter.index) === q)
        : volume.chapters;
      matched += chapters.length;
      return { ...volume, chapters };
    })
    .filter((volume) => volume.chapters.length);
  if (!volumes.length) {
    return q
      ? `<div class="catalog-empty">没有找到包含“${esc(keyword)}”的章节，换个词试试。</div>`
      : `<div class="catalog-empty">目录里暂时没有可以阅读的章节。</div>`;
  }
  if (q) {
    return `<div class="catalog-empty" style="margin-bottom:12px">共找到 ${formatCount(matched)} 章包含“${esc(keyword)}”的章节。</div>${volumes.map((volume) => `<details class="volume" open>
      <summary><span class="volume-title">${esc(volume.name)}</span><span class="volume-count">${volume.chapters.length} 章匹配</span></summary>
      <div class="chapter-grid">${volume.chapters.map(chapterLinkHtml).join('')}</div>
    </details>`).join('')}`;
  }
  return volumes.map((volume, index) => `<details class="volume" ${index === 0 ? 'open' : ''}>
    <summary><span class="volume-title">${esc(volume.name)}</span><span class="volume-count">${volume.chapters.length} 章可读</span></summary>
    <div class="chapter-grid">${volume.chapters.map(chapterLinkHtml).join('')}</div>
  </details>`).join('');
}

function chapterLinkHtml(chapter) {
  return `<a class="chapter-link" href="${esc(chapter.__href || '#/')}">
    <span class="ch-no">${String(chapter.index).padStart(3, '0')}</span>
    <span class="ch-title">${esc(chapter.title)}</span>
  </a>`;
}

function prepareChapters(book) {
  return {
    ...book,
    catalog: book.catalog.map((volume) => ({
      ...volume,
      chapters: volume.chapters.map((chapter) => ({
        ...chapter,
        __href: chapterHash(book.source, book.bookId, chapter.id),
      })),
    })),
  };
}

function tagSkeletonHtml() {
  return '<div class="tag-list" aria-hidden="true"><div class="skeleton sk-line w40"></div><div class="skeleton sk-line w60"></div><div class="skeleton sk-line w80"></div></div>';
}

function tagErrorHtml(error) {
  const message = error?.message || '读者标签暂时没有加载出来。';
  return `<div class="tag-empty">${ic('alert')} ${esc(message)} <button type="button" class="btn btn-ghost btn-sm" data-tag-retry>${ic('refresh')}重新加载</button></div>`;
}

function tagPanelHtml(tags, loggedIn) {
  const list = Array.isArray(tags) ? tags : [];
  const rows = list.map((tag) => {
    const agree = toInt(tag.agreeCount, 0);
    const disagree = toInt(tag.disagreeCount, 0);
    const total = agree + disagree;
    const percent = total > 0 ? Math.round((agree / total) * 100) : 0;
    const myVote = Number(tag.myVote) === 1 ? 1 : Number(tag.myVote) === -1 ? -1 : 0;
    const id = String(tag.bookTagId);
    return `<div class="tag-row">
      <div class="tag-main">
        <div class="tag-top">
          <span class="tag-name">${esc(tag.name)}</span>
          ${tag.createdBy ? `<span class="tag-creator">${esc(tag.createdBy)} 提出</span>` : ''}
        </div>
        <div class="tag-meter" aria-hidden="true"><span style="width:${percent}%"></span></div>
      </div>
      <div class="tag-votes">
        <button type="button" class="vote-btn agree ${myVote === 1 ? 'is-active' : ''}" data-vote-tag="${esc(id)}" data-vote-value="1" aria-pressed="${myVote === 1 ? 'true' : 'false'}" title="${myVote === 1 ? '你已经同意了这个标签' : '同意这个标签'}">${ic('check')}同意 ${formatCount(agree)}</button>
        <button type="button" class="vote-btn disagree ${myVote === -1 ? 'is-active' : ''}" data-vote-tag="${esc(id)}" data-vote-value="-1" aria-pressed="${myVote === -1 ? 'true' : 'false'}" title="${myVote === -1 ? '你已经不同意这个标签' : '不同意这个标签'}">${ic('x')}不同意 ${formatCount(disagree)}</button>
        ${myVote !== 0 ? `<button type="button" class="vote-btn vote-cancel" data-vote-tag="${esc(id)}" data-vote-value="0" title="取消我的投票">${ic('refresh')}取消</button>` : ''}
      </div>
    </div>`;
  }).join('');
  const listHtml = list.length
    ? `<div class="tag-list">${rows}</div>`
    : `<div class="tag-empty">${ic('tag')} 还没有读者给这本书打标签。${loggedIn ? '来写下第一个吧。' : '登录后可以写下第一个。'}</div>`;
  const formHtml = loggedIn
    ? `<form class="tag-add-form" id="tag-add-form" autocomplete="off">
        <input class="input" id="tag-add-input" name="tag" type="text" maxlength="20" placeholder="写下你最先想到的标签，例如：凡人流" aria-label="添加读者标签">
        <button class="btn btn-dark" type="submit">${ic('plus')}添加标签</button>
      </form>`
    : `<div class="tag-login-tip"><span>${ic('lock')} 登录后可以给这本书添加标签，也可以给已有标签投票。</span><button type="button" class="btn btn-dark btn-sm" data-action="open-auth">${ic('login')}登录 / 注册</button></div>`;
  return `${listHtml}
    <div class="tag-panel-foot">
      ${formHtml}
      <p class="tag-add-hint">标签由读者共创：同意的人越多，标签排得越靠前。请写下真正能描述这本书的词。每本书最多 30 个读者标签。</p>
    </div>`;
}

function bookSkeletonHtml() {
  return `<div class="view container book-view" aria-busy="true">
    <div class="skeleton sk-line w40" style="height:16px;margin-bottom:22px"></div>
    <div class="sk-detail">
      <div class="skeleton sk-cover" style="width:240px;height:360px;max-width:100%"></div>
      <div class="sk-detail-lines">
        <div class="skeleton sk-line w40" style="height:34px"></div>
        <div class="skeleton sk-line w60"></div>
        <div class="skeleton sk-line"></div>
        <div class="skeleton sk-line"></div>
        <div class="skeleton sk-line w80"></div>
      </div>
    </div>
  </div>`;
}

function bookMarkup(rawBook) {
  const book = prepareChapters(rawBook);
  const meta = sourceMeta(book.source);
  const local = book.isLocal;
  const readable = book.readable;
  const wordsValue = book.words || (book.wordCount ? `${formatCount(book.wordCount)} 字` : '');
  let stats;
  if (local) {
    stats = [
      ['可读章节', `${formatCount(book.totalChapters || book.freeCount)} 章`],
      ['作品字数', wordsValue || '—'],
      ['仅自己可见', '可见范围'],
      ['不参与', '公开榜单与标签'],
    ];
  } else if (!readable) {
    stats = [
      ['目录章节', book.totalChapters ? `${formatCount(book.totalChapters)} 章` : '—'],
      ['作品字数', wordsValue || '—'],
      ['作品状态', book.status || '—'],
      ['仅资料', '站内阅读'],
    ];
  } else {
    stats = [
      ['免费章节', `${formatCount(book.freeCount)} 章`],
      ['全本章节', book.totalChapters ? `${formatCount(book.totalChapters)} 章` : '—'],
      ['作品字数', wordsValue || '—'],
      ['作品状态', book.status || '—'],
    ];
  }
  const caption = local
    ? '仅自己可见 · 保存在云端'
    : readable
      ? `官方公开免费章节 · ${formatCount(book.freeCount)} 章`
      : '仅书籍资料 · 请前往官方阅读';
  let primary;
  if (readable) {
    primary = book.firstChapterId
      ? `<a class="btn btn-primary btn-lg" href="${esc(chapterHash(book.source, book.bookId, book.firstChapterId))}">${ic('book')}${local ? '开始阅读' : '免费阅读'}</a>`
      : `<button class="btn btn-primary btn-lg" type="button" disabled>${ic('lock')}暂无可读章节</button>`;
  } else if (book.officialUrl) {
    primary = `<a class="btn btn-primary btn-lg" href="${esc(book.officialUrl)}" target="_blank" rel="noopener noreferrer">${ic('external')}前往官方页面</a>`;
  } else {
    primary = `<button class="btn btn-primary btn-lg" type="button" disabled>${ic('lock')}暂不可读</button>`;
  }
  const officialSecondary = readable && !local && book.officialUrl
    ? `<a class="btn btn-ghost btn-lg" href="${esc(book.officialUrl)}" target="_blank" rel="noopener noreferrer">${ic('external')}官方页面</a>`
    : '';
  const introText = book.intro.trim();
  const introLong = introText.length > 150 || introText.split('\n').length > 5;
  const introHtml = introText
    ? `<div class="book-intro-wrap" id="book-intro-wrap">
        <p class="book-intro" id="book-intro">${esc(introText)}</p>
        ${introLong ? `<button type="button" class="intro-toggle" id="intro-toggle" aria-expanded="false">展开全部 ${ic('chevron-down')}</button>` : ''}
      </div>`
    : '<p class="intro-empty">这本书暂时没有简介。</p>';
  const platformTags = book.tags.length
    ? `<div class="book-platform-tags">${book.tags.map((tag) => `<span class="platform-tag">${esc(tag)}</span>`).join('')}</div>`
    : '';
  const catalogHtml = readable
    ? `<section class="book-section" aria-labelledby="book-catalog-title">
        <div class="book-section-head">
          <div>
            <h2 id="book-catalog-title">${local ? '章节目录' : '免费章节目录'}</h2>
            <p>${local ? '按导入时解析出的章节顺序排列，点击章节即可开始阅读。' : `共 ${formatCount(book.freeCount)} 章官方公开免费内容可读；付费或未开放章节不会出现在这里。`}</p>
          </div>
        </div>
        <div class="catalog-card">
          <div class="catalog-toolbar">
            <p class="catalog-count">目录共 <strong>${formatCount(book.catalog.reduce((sum, volume) => sum + volume.chapters.length, 0))}</strong> 章可读</p>
            <input class="input catalog-filter" type="search" id="catalog-filter" placeholder="筛选章节标题或序号" autocomplete="off" aria-label="筛选章节标题">
          </div>
          <div id="catalog-body">${catalogVolumeMarkup(book.catalog, '')}</div>
        </div>
      </section>`
    : `<section class="book-section">
        <div class="meta-source-card">
          <div>
            <h2>在${esc(meta.name)}读原文</h2>
            <p>墨舟当前只收录这本书的资料卡，不提供站内正文。点击“前往官方页面”会打开 ${esc(meta.name)} 的官方页面，阅读与购买都在官方平台完成。</p>
          </div>
          ${book.officialUrl
            ? `<a class="btn btn-primary" href="${esc(book.officialUrl)}" target="_blank" rel="noopener noreferrer">${ic('external')}打开官方页面</a>`
            : `<span class="badge">暂无官方链接</span>`}
        </div>
      </section>`;
  const tagSection = local
    ? ''
    : `<section class="book-section" aria-labelledby="book-tags-title">
        <div class="book-section-head">
          <div>
            <h2 id="book-tags-title">读者标签</h2>
            <p>由读者给这本书打上标签，其他读者同意或不同意；同意票越多，标签排得越靠前。</p>
          </div>
        </div>
        <div id="tag-panel-slot" class="tag-panel" aria-live="polite">${tagSkeletonHtml()}</div>
      </section>`;
  const hero = `<section class="book-hero">
    <div class="book-cover-col">
      ${coverHtml(book, { size: 'lg', flag: bookFlag(book) })}
      <div class="book-cover-caption">${sourceTagHtml(book.source, meta.name)}<div>${esc(caption)}</div></div>
    </div>
    <div class="book-info">
      <div class="book-source-line">${sourceTagHtml(book.source, meta.name)}<span class="dot">·</span><span>${esc(local ? '本地导入 · 仅自己可见' : readable ? '支持站内免费阅读' : '仅资料与官方入口')}</span></div>
      <h1 class="book-title">${esc(book.title)}</h1>
      <div class="book-author-line">
        <strong>${esc(book.author)}</strong>
        ${book.category ? `<span class="dot">·</span><span>${esc(book.category)}</span>` : ''}
        ${book.status ? `<span class="dot">·</span><span>${esc(book.status)}</span>` : ''}
      </div>
      <div class="book-meta-stats">${stats.map(([label, value]) => `<div class="meta-stat"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join('')}</div>
      ${noticeMarkup(book)}
      <div class="book-actions">
        ${primary}
        ${officialSecondary}
        <button type="button" class="btn btn-ghost btn-lg js-shelf-toggle" id="shelf-toggle" aria-pressed="false">${ic('bookmark')}加入书架</button>
      </div>
      <div id="book-intro-section">
        <h2 class="sr-only">内容简介</h2>
        ${introHtml}
        ${platformTags}
      </div>
    </div>
  </section>`;
  return `<div class="view container book-view">
    <nav class="breadcrumb" aria-label="当前位置">
      <a href="#/">书城</a><span class="sep">/</span>
      <span>${esc(meta.name)}</span><span class="sep">/</span>
      <span>${esc(book.title)}</span>
    </nav>
    ${hero}
    ${tagSection}
    ${catalogHtml}
  </div>`;
}

function localGateHtml() {
  return authGateContent({
    icon: 'lock',
    title: '登录后查看这本本地书',
    message: '本地导入的正文只保存在你的云端账号里。登录后，在手机、电脑或平板上都能继续读，其他读者看不到。',
    features: ['TXT / EPUB 上传后在云端解析并保存', '只有你自己能读，不进入公开榜单与读者标签', '书架与阅读进度跨设备同步'],
  });
}

export async function renderBook(root, route, ctx) {
  const source = String(route.source || '');
  const bookId = String(route.bookId || '');
  if (!SOURCE_IDS.has(source) || !bookId) {
    document.title = '没有找到这本书 · 墨舟';
    root.innerHTML = pageErrorState(new Error('这个书籍地址不完整，或者书源暂不支持。'), { title: '没有找到这本书', retry: false });
    return;
  }
  if (source === 'local' && !state.user) {
    document.title = '登录后查看本地书 · 墨舟';
    root.innerHTML = localGateHtml();
    return;
  }

  document.title = '正在打开书籍 · 墨舟';
  root.innerHTML = bookSkeletonHtml();
  let raw;
  try {
    raw = await api(`/api/book/${enc(source)}/${enc(bookId)}`);
  } catch (error) {
    if (!ctx.isCurrent()) return;
    if (notifyAuthExpired(error)) return;
    document.title = '书籍没有打开 · 墨舟';
    root.innerHTML = pageErrorState(error, {
      title: error.status === 404 ? '没有找到这本书' : '书籍没有打开',
      retry: error.status !== 404,
    });
    return;
  }
  if (!ctx.isCurrent()) return;

  const book = normalizeBookDetail(raw, source, bookId);
  document.title = `${book.title} · ${sourceMeta(source).short} · 墨舟`;
  root.innerHTML = bookMarkup(book);

  /* ---------- 简介展开 ---------- */
  const introWrap = root.querySelector('#book-intro-wrap');
  const introToggle = root.querySelector('#intro-toggle');
  if (introWrap && introToggle) {
    introToggle.addEventListener('click', () => {
      const open = introWrap.classList.toggle('is-open');
      introToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      introToggle.innerHTML = `${open ? '收起简介' : '展开全部'} ${ic('chevron-down')}`;
    }, { signal: ctx.signal });
  }

  /* ---------- 目录筛选 ---------- */
  const prepared = prepareChapters(book);
  const catalogBody = root.querySelector('#catalog-body');
  const catalogFilter = root.querySelector('#catalog-filter');
  if (catalogBody && catalogFilter) {
    catalogFilter.addEventListener('input', () => {
      catalogBody.innerHTML = catalogVolumeMarkup(prepared.catalog, catalogFilter.value);
    }, { signal: ctx.signal });
  }

  /* ---------- 云端书架按钮 ---------- */
  const shelfButton = root.querySelector('#shelf-toggle');
  let inShelf = Boolean((state.cloud?.shelf || []).some((item) => item.source === source && String(item.bookId) === bookId));
  let shelfBusy = false;
  const paintShelfButton = () => {
    if (!shelfButton) return;
    shelfButton.className = `btn btn-lg js-shelf-toggle ${inShelf ? 'btn-dark' : 'btn-ghost'}`;
    shelfButton.innerHTML = `${ic(inShelf ? 'check' : 'bookmark')}${inShelf ? '已在书架' : '加入书架'}`;
    shelfButton.setAttribute('aria-pressed', inShelf ? 'true' : 'false');
    shelfButton.title = inShelf ? '点击移出云端书架' : '保存到云端书架';
  };
  paintShelfButton();
  shelfButton?.addEventListener('click', async () => {
    if (shelfBusy) return;
    if (!state.user) {
      showToast('登录后可以把书保存到云端书架。', 'info');
      openAuthDialog('login');
      return;
    }
    shelfBusy = true;
    shelfButton.disabled = true;
    try {
      if (inShelf) {
        await api(`/api/me/shelf/${enc(source)}/${enc(bookId)}`, { method: 'DELETE' });
        if (state.cloud) state.cloud.shelf = (state.cloud.shelf || []).filter((item) => !(item.source === source && String(item.bookId) === bookId));
        inShelf = false;
        showToast('已从云端书架移除。', 'info');
      } else {
        const data = await api('/api/me/shelf', { method: 'POST', body: { source, bookId } });
        if (data?.item) {
          state.cloud = state.cloud || { shelf: [], progress: [], settings: state.settings };
          state.cloud.shelf = [data.item, ...(state.cloud.shelf || []).filter((item) => !(item.source === source && String(item.bookId) === bookId))];
        }
        inShelf = true;
        showToast('已加入云端书架。', 'success');
      }
    } catch (error) {
      if (!notifyAuthExpired(error)) showToast(error?.message || '书架操作没有成功，请稍后再试。', 'error');
    } finally {
      shelfBusy = false;
      if (shelfButton) shelfButton.disabled = false;
      paintShelfButton();
    }
  }, { signal: ctx.signal });

  /* ---------- 读者标签 ---------- */
  const tagSlot = root.querySelector('#tag-panel-slot');
  if (!tagSlot) return;
  let tags = [];
  let tagToken = 0;
  let tagVoting = false;
  let tagAdding = false;

  const paintTags = () => {
    tagSlot.innerHTML = tagPanelHtml(tags, Boolean(state.user));
  };

  const loadTags = async ({ silent = false } = {}) => {
    const token = ++tagToken;
    if (!silent) tagSlot.innerHTML = tagSkeletonHtml();
    try {
      const data = await api(`/api/books/${enc(source)}/${enc(bookId)}/tags`);
      if (token !== tagToken || !ctx.isCurrent()) return;
      tags = Array.isArray(data.tags) ? data.tags : [];
      paintTags();
    } catch (error) {
      if (token !== tagToken || !ctx.isCurrent()) return;
      tagSlot.innerHTML = tagErrorHtml(error);
    }
  };

  tagSlot.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-tag-retry]')) {
      loadTags();
      return;
    }
    const voteButton = target.closest('[data-vote-tag]');
    if (!voteButton || tagVoting) return;
    if (!state.user) {
      showToast('登录后才能给标签投票，也可以添加自己的标签。', 'info');
      openAuthDialog('login');
      return;
    }
    const bookTagId = voteButton.dataset.voteTag;
    const value = Number(voteButton.dataset.voteValue);
    const vote = value === 1 ? 1 : value === -1 ? -1 : 0;
    const tag = tags.find((item) => String(item.bookTagId) === String(bookTagId));
    if (!tag) {
      loadTags({ silent: true });
      return;
    }
    tagVoting = true;
    tagSlot.querySelectorAll('[data-vote-tag]').forEach((button) => { button.disabled = true; });
    try {
      const data = await api(`/api/books/${enc(source)}/${enc(bookId)}/tags/${enc(bookTagId)}/vote`, { method: 'PUT', body: { vote } });
      if (!ctx.isCurrent()) return;
      tags = Array.isArray(data.tags) ? data.tags : tags;
      paintTags();
      showToast(vote === 1 ? '已同意这个标签。' : vote === -1 ? '已标记为不同意这个标签。' : '已取消投票。', 'success');
    } catch (error) {
      if (!notifyAuthExpired(error)) {
        showToast(error?.message || '投票没有成功，请稍后再试。', 'error');
        if (error?.code === 'TAG_NOT_FOUND') loadTags({ silent: true });
      }
    } finally {
      tagVoting = false;
    }
  }, { signal: ctx.signal });

  tagSlot.addEventListener('submit', async (event) => {
    const form = event.target instanceof Element ? event.target.closest('#tag-add-form') : null;
    if (!form) return;
    event.preventDefault();
    if (tagAdding) return;
    if (!state.user) {
      showToast('登录后才能给这本书添加标签。', 'info');
      openAuthDialog('login');
      return;
    }
    const input = form.querySelector('#tag-add-input');
    const label = String(input?.value || '').replace(/\s+/g, ' ').trim();
    if (!label) {
      showToast('请先输入一个标签。', 'info');
      input?.focus();
      return;
    }
    if (Array.from(label).length > 20) {
      showToast('标签最多 20 个字。', 'error');
      input?.focus();
      return;
    }
    if (tags.some((tag) => String(tag.name || '').toLowerCase() === label.toLowerCase())) {
      showToast('这本书已经有这个标签了，可以直接为它投票。', 'info');
      return;
    }
    tagAdding = true;
    const submit = form.querySelector('button[type="submit"]');
    if (submit) {
      submit.disabled = true;
      submit.textContent = '正在添加…';
    }
    try {
      const data = await api(`/api/books/${enc(source)}/${enc(bookId)}/tags`, { method: 'POST', body: { name: label } });
      if (!ctx.isCurrent()) return;
      tags = Array.isArray(data.tags) ? data.tags : tags;
      paintTags();
      showToast('标签已添加，并自动算作你的一票同意。', 'success');
    } catch (error) {
      if (!notifyAuthExpired(error)) {
        showToast(error?.message || '标签没有添加成功，请稍后再试。', 'error');
        if (error?.code === 'TAG_EXISTS' || error?.code === 'TAG_LIMIT') {
          tagAdding = false;
          loadTags({ silent: true });
        }
      }
    } finally {
      tagAdding = false;
      if (submit && submit.isConnected) {
        submit.disabled = false;
        submit.innerHTML = `${ic('plus')}添加标签`;
      }
    }
  }, { signal: ctx.signal });

  loadTags();
}

/* ==========================================================================
   云端书架
   ========================================================================== */

function shelfGateHtml() {
  return authGateContent({
    icon: 'cloud',
    title: '登录后，书架跟着你走',
    message: '书架、阅读进度、阅读设置和本地上传都保存在云端。电脑、手机或平板登录同一个账号，就能接着上次的地方读。',
    features: ['书架与阅读进度跨设备同步', 'TXT / EPUB 导入后只有自己可见', '登录后可以给书打标签、投票，并参与总榜与标签榜'],
  });
}

function shelfLoadingHtml() {
  return `<div class="view container shelf-view" aria-busy="true">
    <header class="page-head">
      <span class="eyebrow">SHELF · 云端书架</span>
      <h1>我的书架</h1>
      <p class="lead">正在从云端同步你的书架、阅读进度和本地导入…</p>
    </header>
    <div class="result-skeletons" aria-hidden="true">
      <div class="skeleton sk-result"></div><div class="skeleton sk-result"></div><div class="skeleton sk-result"></div>
    </div>
  </div>`;
}

function continueCardHtml(item) {
  const progress = item.progress && typeof item.progress === 'object' ? item.progress : {};
  const percent = progressPercent(progress);
  const detailHref = bookHash(item.source, item.bookId);
  const continueHref = progress.chapterId ? chapterHash(item.source, item.bookId, progress.chapterId) : detailHref;
  const total = toInt(progress.totalChapters, toInt(item.totalChapters, 0));
  const position = toInt(progress.position, 0);
  return `<article class="continue-card">
    <a class="continue-cover" href="${esc(detailHref)}" aria-label="查看《${esc(item.title)}》">${coverHtml(item, { size: 'sm' })}</a>
    <div class="continue-info">
      <h3><a href="${esc(detailHref)}">${esc(item.title)}</a>${sourceTagHtml(item.source)}</h3>
      <div class="continue-chapter">${esc(progress.chapterTitle || '上次读到的章节')}</div>
      <div class="progress" role="progressbar" aria-label="阅读进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div>
      <div class="continue-foot">
        <span>${position ? `${position} / ${total || '—'} 章` : '刚开始读'} · ${percent}%</span>
        <a class="link-more" href="${esc(continueHref)}">继续阅读 ${ic('arrow-right')}</a>
      </div>
    </div>
  </article>`;
}

function shelfCardHtml(item) {
  const progress = item.progress && typeof item.progress === 'object' ? item.progress : null;
  const readable = item.readable !== false && isExternalReadable(item.source, item);
  const detailHref = bookHash(item.source, item.bookId);
  const canRead = readable && (progress?.chapterId || item.firstChapterId);
  const readHref = progress?.chapterId
    ? chapterHash(item.source, item.bookId, progress.chapterId)
    : item.firstChapterId
      ? chapterHash(item.source, item.bookId, item.firstChapterId)
      : detailHref;
  const readLabel = progress?.chapterId ? '继续阅读' : readable ? '开始阅读' : '查看详情';
  const meta = progress
    ? `${progress.chapterTitle || '上次读到的章节'} · ${toInt(progress.position, 0)}/${toInt(progress.totalChapters, toInt(item.totalChapters, 0)) || '—'} 章`
    : item.source === 'local'
      ? `本地导入 · ${formatCount(item.totalChapters)} 章`
      : item.status || '还没有开始读';
  return `<article class="shelf-item">
    <a class="shelf-item-cover" href="${esc(detailHref)}" aria-label="查看《${esc(item.title)}》">${coverHtml(item, { size: 'sm' })}</a>
    <div class="shelf-item-body">
      <h3 class="shelf-item-title"><a href="${esc(detailHref)}">${esc(item.title)}</a></h3>
      <div class="shelf-item-meta"><span>${esc(item.author || '佚名')}</span><span>${esc(sourceMeta(item.source).short)}</span></div>
      <div class="shelf-item-meta"><span>${esc(meta)}</span></div>
      <div class="shelf-item-actions">
        <a class="btn btn-sm ${canRead ? 'btn-primary' : 'btn-ghost'}" href="${esc(canRead ? readHref : detailHref)}">${ic('book')}${readLabel}</a>
        <a class="btn btn-ghost btn-sm" href="${esc(detailHref)}">书籍详情</a>
        <button type="button" class="btn btn-ghost btn-sm" data-shelf-remove="${esc(item.source)}|${esc(item.bookId)}" title="移出云端书架">${ic('trash')}移除</button>
      </div>
    </div>
  </article>`;
}

function importItemHtml(item) {
  const info = item.importInfo && typeof item.importInfo === 'object' ? item.importInfo : {};
  const format = String(info.format || '').toUpperCase() || 'TXT';
  const size = info.size ? ` · ${formatBytes(info.size)}` : '';
  const date = info.importedAt ? ` · ${formatDate(info.importedAt)} 导入` : '';
  const href = bookHash('local', item.bookId);
  return `<div class="import-item">
    <span class="import-icon">${ic('file')}</span>
    <div class="import-info">
      <strong><a href="${esc(href)}">${esc(item.title)}</a></strong>
      <span>${esc(info.filename || '本地文件')} · ${esc(format)}${size} · ${formatCount(item.totalChapters ?? info.chapterCount)} 章${date}</span>
    </div>
    <div class="import-actions">
      <a class="btn btn-ghost btn-sm" href="${esc(href)}">${ic('book')}阅读</a>
      <button type="button" class="btn btn-ghost btn-sm" data-import-delete="${esc(item.bookId)}" title="删除这本本地书">${ic('trash')}删除</button>
    </div>
  </div>`;
}

export async function renderShelf(root, route, ctx) {
  if (!state.user) {
    document.title = '我的书架 · 墨舟';
    root.innerHTML = shelfGateHtml();
    return;
  }
  document.title = '我的书架 · 墨舟';

  let imports = [];
  let importsError = null;
  let importing = false;
  let mutating = false;

  const currentUser = () => {
    if (state.user) return state.user;
    showToast('请先登录后再使用云端书架。', 'info');
    openAuthDialog('login');
    return null;
  };

  const importsAreaHtml = () => {
    if (importsError) {
      return `<div class="local-empty">本地导入列表暂时没有加载出来：${esc(importsError.message || '请稍后再试。')}<br><button type="button" class="btn btn-ghost btn-sm" data-imports-retry>${ic('refresh')}重新加载导入列表</button></div>`;
    }
    return imports.length
      ? imports.map(importItemHtml).join('')
      : `<div class="local-empty">${ic('file')} 还没有本地导入的书。上传一本 TXT 或 EPUB，它会保存在你的云端书架里，只有你自己能看到。</div>`;
  };

  const renderPage = () => {
    if (!state.user) {
      root.innerHTML = shelfGateHtml();
      return;
    }
    const cloud = state.cloud && typeof state.cloud === 'object' ? state.cloud : {};
    const shelf = Array.isArray(cloud.shelf) ? cloud.shelf : [];
    const progress = Array.isArray(cloud.progress) ? cloud.progress : [];
    const shelfCount = shelf.length;
    const progressCount = progress.length;
    const continued = progress.slice(0, 4);
    const userLabel = state.user.name || state.user.email || '读者';
    const page = `<div class="view container shelf-view">
      <header class="page-head shelf-topbar">
        <div>
          <span class="eyebrow">SHELF · 云端书架</span>
          <h1>我的书架</h1>
          <p class="lead">书架、阅读进度、阅读设置和本地导入保存在云端。换一台设备登录同一个账号，就能接着读。</p>
        </div>
        <div class="shelf-topbar-actions">
          <span class="cloud-state">${ic('cloud')}已同步到云端 · ${esc(userLabel)}</span>
          <button type="button" class="btn btn-ghost btn-sm" id="shelf-refresh">${ic('refresh')}刷新同步</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="logout">${ic('logout')}退出登录</button>
        </div>
      </header>
      <div class="stat-cards">
        <div class="stat-card"><strong class="stat-number">${formatCount(shelfCount)}</strong><span class="stat-label">本云端藏书</span></div>
        <div class="stat-card"><strong class="stat-number">${formatCount(progressCount)}</strong><span class="stat-label">本有阅读进度</span></div>
        <div class="stat-card"><strong class="stat-number">${formatCount(imports.length)}</strong><span class="stat-label">本本地导入</span></div>
      </div>
      <section class="shelf-section" aria-labelledby="shelf-continue-title">
        <div class="shelf-section-head">
          <div>
            <h2 id="shelf-continue-title">接着读</h2>
            <p>最近打开的章节会出现在这里，进度跟着账号走。</p>
          </div>
        </div>
        ${continued.length
          ? `<div class="continue-list">${continued.map(continueCardHtml).join('')}</div>`
          : '<div class="local-empty">还没有阅读进度。打开任意一本书的免费章节，进度会自动记在这里。</div>'}
      </section>
      <section class="shelf-section" aria-labelledby="shelf-books-title">
        <div class="shelf-section-head">
          <div>
            <h2 id="shelf-books-title">书架藏书</h2>
            <p>${shelf.length ? `共 ${formatCount(shelf.length)} 本。阅读进度与云端书架分开保存，移出书架不会清除进度。` : '还没有收藏。在书城里看到喜欢的书，点一下“加入书架”。'}</p>
          </div>
          <a class="link-more" href="#/">去书城找书 ${ic('arrow-right')}</a>
        </div>
        ${shelf.length
          ? `<div class="shelf-grid">${shelf.map(shelfCardHtml).join('')}</div>`
          : `<div class="shelf-empty">${stateCard({
              icon: 'bookmark',
              title: '书架还是空的',
              message: '去书城或标签找书里挑一本，点一下“加入书架”，它就会出现在这里，并在你的所有设备上同步。',
              actions: `<a class="btn btn-primary" href="#/">${ic('book')}去书城逛逛</a><a class="btn btn-ghost" href="#/tags">${ic('tag')}按标签找书</a>`,
              compact: true,
            })}</div>`}
      </section>
      <section class="import-panel" aria-labelledby="shelf-import-title">
        <div class="import-panel-head">
          <div>
            <h2 id="shelf-import-title">本地导入</h2>
            <p>上传 TXT 或 EPUB，会在云端解析章节并加入你的书架，只有你自己能读，也不会进入公开榜单和标签。</p>
          </div>
          <span class="eyebrow">PRIVATE · 仅自己可见</span>
        </div>
        <div class="import-drop" id="import-drop" role="button" tabindex="0" aria-label="选择 TXT 或 EPUB 文件" aria-disabled="${importing ? 'true' : 'false'}">
          <span class="import-icon">${ic('upload')}</span>
          <div class="import-drop-text" style="flex:1;min-width:180px">
            <strong>${importing ? '正在上传并解析，请稍候…' : '点击选择文件，或把文件拖到这里'}</strong>
            <span>支持 TXT 与 EPUB · 单个文件最大 25 MB · 文件只属于你</span>
          </div>
          <span class="btn btn-dark btn-sm" aria-hidden="true">${importing ? '解析中…' : '选择文件'}</span>
          <input type="file" id="import-file" accept=".txt,.epub,text/plain,application/epub+zip" hidden>
        </div>
        <div class="import-list" id="import-list" aria-live="polite">${importsAreaHtml()}</div>
      </section>
    </div>`;
    root.innerHTML = page;
  };

  const reloadImports = async () => {
    try {
      const data = await api('/api/me/imports');
      if (!ctx.isCurrent()) return;
      imports = Array.isArray(data.items) ? data.items : [];
      importsError = null;
    } catch (error) {
      if (!ctx.isCurrent()) return;
      if (notifyAuthExpired(error)) return;
      importsError = error;
    }
    renderPage();
  };

  const loadAll = async ({ showSkeleton = true } = {}) => {
    if (showSkeleton) root.innerHTML = shelfLoadingHtml();
    const [syncResult, importsResult] = await Promise.allSettled([
      refreshCloud({ applySettings: false }),
      api('/api/me/imports'),
    ]);
    if (!ctx.isCurrent()) return;
    if (syncResult.status === 'rejected') {
      const error = syncResult.reason;
      if (notifyAuthExpired(error)) return;
      document.title = '云端书架没有打开 · 墨舟';
      root.innerHTML = pageErrorState(error, { title: '云端书架没有加载出来' });
      return;
    }
    if (importsResult.status === 'fulfilled') {
      imports = Array.isArray(importsResult.value.items) ? importsResult.value.items : [];
      importsError = null;
    } else {
      imports = [];
      importsError = importsResult.reason;
      if (notifyAuthExpired(importsError)) return;
    }
    renderPage();
  };

  const uploadFile = async (file) => {
    if (importing) return;
    const user = currentUser();
    if (!user) return;
    const name = String(file?.name || '');
    const lower = name.toLowerCase();
    if (!lower.endsWith('.txt') && !lower.endsWith('.epub')) {
      showToast('目前只支持 TXT 和 EPUB 文件。', 'error');
      return;
    }
    if (!file.size) {
      showToast('这个文件是空的，没有办法导入。', 'error');
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      showToast('文件超过 25 MB，请拆分后再导入。', 'error');
      return;
    }
    importing = true;
    renderPage();
    try {
      const data = await api(`/api/me/import?filename=${encodeURIComponent(name)}`, {
        method: 'POST',
        rawBody: file,
        headers: { 'Content-Type': lower.endsWith('.epub') ? 'application/epub+zip' : 'text/plain; charset=utf-8' },
        timeoutMs: 120000,
      });
      if (!ctx.isCurrent()) return;
      const [importsResult, syncResult] = await Promise.allSettled([
        api('/api/me/imports'),
        refreshCloud({ applySettings: false }),
      ]);
      if (!ctx.isCurrent()) return;
      if (importsResult.status === 'fulfilled') {
        imports = Array.isArray(importsResult.value.items) ? importsResult.value.items : imports;
        importsError = null;
      } else if (importsResult.reason?.status === 401) {
        notifyAuthExpired(importsResult.reason);
        return;
      }
      if (syncResult.status === 'rejected' && syncResult.reason?.status === 401) {
        notifyAuthExpired(syncResult.reason);
        return;
      }
      showToast(`《${data?.book?.title || name}》已导入，并加入你的云端书架。`, 'success');
    } catch (error) {
      if (!ctx.isCurrent()) return;
      if (!notifyAuthExpired(error)) {
        showToast(error?.message || '导入没有成功，请检查文件后再试。', 'error');
      }
    } finally {
      importing = false;
      if (ctx.isCurrent()) renderPage();
    }
  };

  const removeShelfBook = async (source, bookId, title) => {
    if (mutating) return;
    const user = currentUser();
    if (!user) return;
    const confirmed = await confirmDialog({
      title: '移出云端书架？',
      message: `将《${title || '这本书'}》移出书架后，阅读进度仍会保留；以后可以随时重新加入。`,
      confirmText: '移出书架',
      danger: true,
    });
    if (!confirmed || !ctx.isCurrent()) return;
    mutating = true;
    try {
      await api(`/api/me/shelf/${enc(source)}/${enc(bookId)}`, { method: 'DELETE' });
      if (!ctx.isCurrent()) return;
      if (state.cloud) state.cloud.shelf = (state.cloud.shelf || []).filter((item) => !(item.source === source && String(item.bookId) === String(bookId)));
      showToast('已从云端书架移除。', 'info');
      renderPage();
    } catch (error) {
      if (!notifyAuthExpired(error)) showToast(error?.message || '移出书架没有成功，请稍后再试。', 'error');
    } finally {
      mutating = false;
    }
  };

  const deleteImport = async (bookId, title) => {
    if (mutating) return;
    const user = currentUser();
    if (!user) return;
    const confirmed = await confirmDialog({
      title: '删除这本本地书？',
      message: `《${title || '这本本地书'}》的正文、导入记录和它在云端书架里的条目都会被删除，无法恢复。公开书城里的书不受影响。`,
      confirmText: '删除本地书',
      danger: true,
    });
    if (!confirmed || !ctx.isCurrent()) return;
    mutating = true;
    try {
      await api(`/api/me/imports/${enc(bookId)}`, { method: 'DELETE' });
      if (!ctx.isCurrent()) return;
      const [importsResult, syncResult] = await Promise.allSettled([
        api('/api/me/imports'),
        refreshCloud({ applySettings: false }),
      ]);
      if (!ctx.isCurrent()) return;
      if (importsResult.status === 'fulfilled') {
        imports = Array.isArray(importsResult.value.items) ? importsResult.value.items : [];
        importsError = null;
      }
      if (syncResult.status === 'rejected' && syncResult.reason?.status === 401) {
        notifyAuthExpired(syncResult.reason);
        return;
      }
      showToast('本地书已删除。', 'info');
      renderPage();
    } catch (error) {
      if (!notifyAuthExpired(error)) showToast(error?.message || '删除没有成功，请稍后再试。', 'error');
    } finally {
      mutating = false;
    }
  };

  // 事件委托：重新渲染页面不会丢失这些监听
  root.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('#shelf-refresh')) {
      if (importing || mutating) return;
      await loadAll({ showSkeleton: true });
      return;
    }
    const removeButton = target.closest('[data-shelf-remove]');
    if (removeButton) {
      const [source, bookId] = String(removeButton.dataset.shelfRemove || '').split('|');
      if (source && bookId) {
        const item = (state.cloud?.shelf || []).find((entry) => entry.source === source && String(entry.bookId) === bookId);
        await removeShelfBook(source, bookId, item?.title || '');
      }
      return;
    }
    const deleteButton = target.closest('[data-import-delete]');
    if (deleteButton) {
      const bookId = deleteButton.dataset.importDelete;
      if (bookId) {
        const item = imports.find((entry) => String(entry.bookId) === String(bookId));
        await deleteImport(bookId, item?.title || '');
      }
      return;
    }
    if (target.closest('[data-imports-retry]')) {
      if (!importing && !mutating) await reloadImports();
      return;
    }
    const drop = target.closest('#import-drop');
    if (drop) {
      if (target.closest('#import-file') || importing) return;
      root.querySelector('#import-file')?.click();
    }
  }, { signal: ctx.signal });

  root.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== 'import-file') return;
    const file = input.files && input.files[0];
    input.value = '';
    if (file) uploadFile(file);
  }, { signal: ctx.signal });

  root.addEventListener('keydown', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !target.closest('#import-drop')) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!importing) root.querySelector('#import-file')?.click();
  }, { signal: ctx.signal });

  const isDropTarget = (event) => event.target instanceof Element && Boolean(event.target.closest('#import-drop'));
  root.addEventListener('dragenter', (event) => {
    if (!isDropTarget(event)) return;
    event.preventDefault();
    if (!importing) event.target.closest('#import-drop')?.classList.add('is-dragging');
  }, { signal: ctx.signal });
  root.addEventListener('dragover', (event) => {
    if (!isDropTarget(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    if (!importing) event.target.closest('#import-drop')?.classList.add('is-dragging');
  }, { signal: ctx.signal });
  root.addEventListener('dragleave', (event) => {
    if (!isDropTarget(event)) return;
    const drop = event.target.closest('#import-drop');
    if (drop && !drop.contains(event.relatedTarget)) drop.classList.remove('is-dragging');
  }, { signal: ctx.signal });
  root.addEventListener('drop', (event) => {
    if (!isDropTarget(event)) return;
    event.preventDefault();
    const drop = event.target.closest('#import-drop');
    drop?.classList.remove('is-dragging');
    if (importing) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadFile(file);
  }, { signal: ctx.signal });

  await loadAll({ showSkeleton: true });
}
