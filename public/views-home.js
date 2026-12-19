/* ==========================================================================
   墨舟 · 书城首页与跨站搜索
   ========================================================================== */

import {
  state, esc, ic, EXTERNAL_SOURCES, HOT_SEARCHES, sourceMeta, sourceTagHtml,
  formatCount, formatDate, coverHtml, bookFlag, bookHash, chapterHash, makeHash,
  api, stateCard, pageErrorState, progressPercent,
} from './core.js';

/* ---------- 小工具 ---------- */
function normalizeWarnings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim()) : [];
}

function tagNamesOf(book) {
  const list = Array.isArray(book?.tags) ? book.tags : [];
  return list
    .map((item) => (typeof item === 'string' ? item : item?.name))
    .filter((item) => typeof item === 'string' && item.trim())
    .slice(0, 4);
}

function freeText(book) {
  const meta = sourceMeta(book?.source);
  if (book?.source === 'local') return '本地导入 · 仅自己可见';
  if (!meta.readable || book?.readable === false) return '资料检索';
  const free = Number(book?.freeCount);
  const total = Number(book?.totalChapters);
  if (Number.isFinite(free) && Number.isFinite(total) && total > 0) return `免费 ${free} 章 / 共 ${total} 章`;
  if (Number.isFinite(free)) return `免费 ${free} 章`;
  return '官方免费章节';
}

function pageHead(eyebrow, title, lead = '') {
  return `<header class="page-head">
    <span class="eyebrow">${esc(eyebrow)}</span>
    <h1>${esc(title)}</h1>
    ${lead ? `<p class="lead">${esc(lead)}</p>` : ''}
  </header>`;
}

function bookCard(book) {
  const meta = sourceMeta(book.source);
  const tags = tagNamesOf(book).slice(0, 2);
  return `<a class="book-card" href="${esc(bookHash(book.source, book.bookId))}">
    ${coverHtml(book, { flag: bookFlag(book) })}
    <h3 class="book-card-title">${esc(book.title)}</h3>
    <p class="book-card-meta">${sourceTagHtml(book.source, meta.short)}<span>${esc(book.author || '佚名')}</span></p>
    <p class="book-card-meta book-card-free">${esc(freeText(book))}</p>
    ${tags.length ? `<div class="book-card-tags">${tags.map((tag) => `<span class="mini-tag">${esc(tag)}</span>`).join('')}</div>` : ''}
  </a>`;
}

export function resultCard(book, { matchedTags = null } = {}) {
  const meta = sourceMeta(book.source);
  const flag = bookFlag(book);
  const tags = [];
  const seen = new Set();
  const addTag = (label, extra = '') => {
    const text = String(label || '').trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    tags.push(`<span class="tag-pill ${extra}">${esc(text)}</span>`);
  };
  if (Array.isArray(matchedTags)) {
    matchedTags.forEach((tag) => addTag(tag?.name, 'is-matched'));
  }
  tagNamesOf(book).forEach((tag) => addTag(tag));
  const stats = [];
  stats.push(`<span>${esc(freeText(book))}</span>`);
  if (Number(book.readers) > 0) stats.push(`<span><strong>${formatCount(book.readers)}</strong> 人在读</span>`);
  if (book.words) stats.push(`<span>${esc(book.words)}</span>`);
  if (book.status) stats.push(`<span>${esc(book.status)}</span>`);
  return `<article class="result-card">
    <a class="result-cover" href="${esc(bookHash(book.source, book.bookId))}" aria-label="查看《${esc(book.title)}》">${coverHtml(book, { flag })}</a>
    <div class="result-body">
      <div class="result-top">
        ${sourceTagHtml(book.source, meta.name)}
        ${book.category ? `<span class="badge badge-outline">${esc(book.category)}</span>` : ''}
        ${book.isFullyFree ? '<span class="badge badge-free">全本免费</span>' : ''}
        ${flag.text === '资料' ? '<span class="badge badge-meta">只提供资料</span>' : ''}
        ${flag.text === '本地' ? '<span class="badge badge-local">仅自己可见</span>' : ''}
      </div>
      <h2 class="result-title"><a href="${esc(bookHash(book.source, book.bookId))}">${esc(book.title)}</a></h2>
      <div class="result-meta">
        <span>${esc(book.author || '佚名')}</span>
        ${book.category ? `<span>${esc(book.category)}</span>` : ''}
        ${book.words ? `<span>${esc(book.words)}</span>` : ''}
      </div>
      ${book.intro ? `<p class="result-intro">${esc(book.intro)}</p>` : ''}
      ${tags.length ? `<div class="result-tags">${tags.join('')}</div>` : ''}
      <div class="result-foot">
        <div class="result-stats">${stats.join('')}</div>
        <a class="link-more" href="${esc(bookHash(book.source, book.bookId))}">查看详情 ${ic('arrow-right')}</a>
      </div>
    </div>
  </article>`;
}

function queryFor(book) {
  return book?.title ? book.title.slice(0, 40) : '';
}

/* ==========================================================================
   首页
   ========================================================================== */

function homeSkeleton() {
  const cards = Array.from({ length: 7 }, () => '<div class="sk-card"><div class="skeleton sk-cover"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line w60"></div></div>').join('');
  return `<div class="container home-view" aria-busy="true" aria-label="书城加载中">
    <div class="skeleton sk-hero" aria-hidden="true"></div>
    <div class="service-strip" aria-hidden="true">${Array.from({ length: 4 }, (_, index) => `<div class="service-item"><div class="skeleton sk-line w40" style="margin:0 0 8px"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line w60"></div></div>`).join('')}</div>
    <section class="home-section" aria-hidden="true">
      <div class="section-head"><div><div class="skeleton sk-title"></div><div class="skeleton sk-sub"></div></div></div>
      <div class="sk-row">${cards}</div>
    </section>
    <section class="home-section" aria-hidden="true">
      <div class="section-head"><div><div class="skeleton sk-title"></div><div class="skeleton sk-sub"></div></div></div>
      <div class="sk-row">${cards}</div>
    </section>
  </div>`;
}

function heroSlide(book, index) {
  const meta = sourceMeta(book.source);
  const intro = book.intro ? String(book.intro) : '暂无简介。';
  const tags = tagNamesOf(book);
  const free = Number(book.freeCount);
  const total = Number(book.totalChapters);
  const badgeTitle = Number.isFinite(free) && free > 0 ? `免费 ${free} 章` : '免费阅读';
  const badgeSub = Number.isFinite(total) && total > 0 ? `共 ${total} 章 · 只取官方免费部分` : '官方公开章节';
  const readHref = book.firstChapterId ? chapterHash(book.source, book.bookId, book.firstChapterId) : bookHash(book.source, book.bookId);
  const readLabel = book.firstChapterId ? '免费阅读' : '开始阅读';
  const metaBits = [esc(meta.name), esc(book.author || '佚名')];
  if (book.category) metaBits.push(esc(book.category));
  return `<article class="hero-slide ${index === 0 ? 'is-active' : ''}" data-hero-slide="${index}" aria-hidden="${index === 0 ? 'false' : 'true'}" aria-label="推荐 ${index + 1} / ${featuredCountLabel}：${esc(book.title)}">
    <div class="hero-bg" aria-hidden="true"></div>
    <div class="hero-scrim" aria-hidden="true"></div>
    <div class="hero-inner">
      <div class="hero-copy">
        <span class="hero-eyebrow">${esc(meta.name)} · 编辑推荐</span>
        <h1 class="hero-title">${esc(book.title)}</h1>
        <div class="hero-meta">
          <span class="source-tag">${ic('book')}${metaBits[0]}</span>
          ${metaBits.slice(1).map((bit) => `<span>${bit}</span>`).join('')}
        </div>
        <p class="hero-intro">${esc(intro)}</p>
        ${tags.length ? `<div class="hero-tags">${tags.map((tag) => `<span class="hero-tag">${esc(tag)}</span>`).join('')}</div>` : '<div class="hero-tags" aria-hidden="true"></div>'}
        <div class="hero-cta">
          <a class="btn btn-primary" href="${esc(readHref)}">${ic('book')}${esc(readLabel)}</a>
          <a class="btn btn-light-outline" href="${esc(bookHash(book.source, book.bookId))}">查看详情 ${ic('arrow-right')}</a>
        </div>
      </div>
      <div class="hero-visual">
        <a class="hero-cover" href="${esc(bookHash(book.source, book.bookId))}" aria-label="查看《${esc(book.title)}》的详情">
          ${coverHtml(book)}
        </a>
        <div class="hero-badge"><strong>${esc(badgeTitle)}</strong><span>${esc(badgeSub)}</span></div>
      </div>
    </div>
  </article>`;
}

// 由 renderHome 在拼装前设置，供 heroSlide 生成无障碍标签。
let featuredCountLabel = '1';

function shelfSection(shelf) {
  const books = Array.isArray(shelf.books) ? shelf.books.filter((book) => book && book.title) : [];
  if (!books.length) return '';
  const meta = sourceMeta(shelf.source);
  return `<div class="shelf-section" data-shelf="${esc(shelf.id || shelf.source || 'shelf')}">
    <div class="shelf-head">
      <div>
        <div class="shelf-kicker">${esc(String(shelf.source || '').toUpperCase())} · ${esc(shelf.sourceName || meta.name)}</div>
        <h3 class="shelf-title">${esc(shelf.title || '')}</h3>
        ${shelf.subtitle ? `<p class="shelf-sub">${esc(shelf.subtitle)}</p>` : ''}
      </div>
      <div class="shelf-tools">
        <span class="shelf-tool-label">${books.length} 本</span>
        <button class="shelf-arrow" type="button" data-dir="prev" aria-label="向前浏览">${ic('chevron-left')}</button>
        <button class="shelf-arrow" type="button" data-dir="next" aria-label="向后浏览">${ic('chevron-right')}</button>
      </div>
    </div>
    <div class="shelf-scroller">${books.map(bookCard).join('')}</div>
  </div>`;
}

function continueSection() {
  const items = Array.isArray(state.cloud?.progress) ? state.cloud.progress : [];
  const valid = items.filter((item) => item && item.source && item.bookId && item.progress && item.progress.chapterId).slice(0, 3);
  if (!state.user || !valid.length) return '';
  return `<section class="home-section continue-section" aria-labelledby="home-continue-title">
    <div class="section-head">
      <div><span class="eyebrow">继续阅读</span><h2 class="section-title" id="home-continue-title">接着上次读</h2><p class="section-sub">你停下的那一章，已经在这里等你了。</p></div>
      <a class="link-more" href="#/shelf">全部书架 ${ic('arrow-right')}</a>
    </div>
    <div class="continue-list">${valid.map((item) => {
      const progress = item.progress || {};
      const percent = progressPercent(progress);
      return `<a class="continue-card" href="${esc(chapterHash(item.source, item.bookId, progress.chapterId))}">
        <div class="continue-cover">${coverHtml(item)}</div>
        <div class="continue-info">
          <h3>${esc(item.title)}</h3>
          <div class="continue-chapter">读到：${esc(progress.chapterTitle || '上次停下的位置')}</div>
          <div class="progress" role="img" aria-label="已读 ${percent}%"><span style="width:${percent}%"></span></div>
          <div class="continue-foot"><span>${percent}% · 第 ${Math.max(0, Number(progress.position) || 0)} / ${Math.max(0, Number(progress.totalChapters) || 0)} 章</span><span class="link-more">继续阅读 ${ic('arrow-right')}</span></div>
        </div>
      </a>`;
    }).join('')}</div>
  </section>`;
}

function miniRanking(ranking) {
  const items = Array.isArray(ranking?.items) ? ranking.items.slice(0, 5) : [];
  if (!items.length) {
    return `<div class="tag-cloud-empty">还没有阅读记录。总榜只统计在墨舟打开过官方免费章节的读者，去读一章，这里就会出现第一本书。</div>`;
  }
  return `<div class="rank-mini-list">${items.map((item) => {
    const meta = sourceMeta(item.source);
    return `<a class="rank-mini-item" href="${esc(bookHash(item.source, item.bookId))}" aria-label="第 ${item.rank} 名：${esc(item.title)}，${formatCount(item.readers)} 人在读">
      <span class="rank-mini-no">${String(item.rank).padStart(2, '0')}</span>
      <span class="rank-mini-cover">${coverHtml(item)}</span>
      <span class="rank-mini-main">
        <span class="rank-mini-title">${esc(item.title)}</span>
        <span class="rank-mini-meta">${esc(item.author || '佚名')} · ${esc(meta.short)}</span>
      </span>
      <span class="rank-mini-stat"><strong>${formatCount(item.readers)}</strong>人在读</span>
    </a>`;
  }).join('')}</div>`;
}

function popularTagCloud(tags) {
  const list = Array.isArray(tags) ? tags.slice(0, 14) : [];
  if (!list.length) {
    return `<div class="tag-cloud-empty">还没有读者标签。给一本书写下第一个标签，它就会出现在这里，也能被其他读者投票和搜索。</div>`;
  }
  return `<div class="tag-cloud">${list.map((tag) => `<a class="tag-cloud-link" href="${esc(makeHash('/tags', { tags: tag.name }))}" title="${esc(tag.name)}：${tag.agreeCount} 票同意，${tag.bookCount} 本书">${esc(tag.name)}<strong>${formatCount(tag.agreeCount)}</strong></a>`).join('')}</div>`;
}

function mediaPromo() {
  const slots = [
    ['video', '新书预告片', '预告 · MP4 / WebM'],
    ['audio', '有声书与访谈', '音频 · MP3 / M4A'],
    ['video', '短视频解说', '竖屏 · 书荒推荐'],
    ['live', '直播与作者连麦', '直播 · HLS / 回放'],
  ];
  return `<section class="media-promo" aria-labelledby="media-promo-title">
    <div class="media-promo-copy">
      <span class="eyebrow">MEDIA · 流媒体预留频道</span>
      <h2 id="media-promo-title">故事不止文字，<br>下一种讲述方式已经留好位置。</h2>
      <p>视频预告、作者访谈、有声书、短视频解说和直播回放——媒体中心的展示位与数据结构已经预留，后续会在这里接入有授权的内容。</p>
      <div class="media-formats"><span>视频预告</span><span>有声书</span><span>短视频解说</span><span>直播回放</span></div>
      <div class="media-promo-actions">
        <a class="btn btn-paper" href="#/media">${ic('play')}看看媒体中心</a>
        <a class="link-more" href="#/tags">从标签里发现下一本书 ${ic('arrow-right')}</a>
      </div>
    </div>
    <div class="media-slots" aria-label="媒体频道预留位">
      ${slots.map(([icon, title, sub]) => `<div class="media-slot">${ic(icon)}<div><strong>${esc(title)}</strong><span>${esc(sub)}</span></div></div>`).join('')}
    </div>
  </section>`;
}

function homeMarkup({ data, featured, shelves, ranking, tags }) {
  const warnings = normalizeWarnings(data.warnings);
  featuredCountLabel = String(Math.max(1, featured.length));
  const hero = featured.length ? `<section class="hero" id="home-hero" aria-roledescription="carousel" aria-label="编辑推荐">
      ${featured.map((book, index) => heroSlide(book, index)).join('')}
      <div class="hero-controls">
        <button class="hero-arrow" type="button" data-hero="prev" aria-label="上一条推荐">${ic('chevron-left')}</button>
        <div class="hero-dots" role="tablist" aria-label="切换推荐">
          ${featured.map((book, index) => `<button class="hero-dot ${index === 0 ? 'is-active' : ''}" type="button" role="tab" aria-selected="${index === 0 ? 'true' : 'false'}" aria-label="第 ${index + 1} 条推荐" data-hero-dot="${index}"></button>`).join('')}
        </div>
        <span class="hero-count" aria-live="polite">01 / ${String(featured.length).padStart(2, '0')}</span>
        <button class="hero-arrow" type="button" data-hero="next" aria-label="下一条推荐">${ic('chevron-right')}</button>
      </div>
    </section>` : '';
  const serviceStrip = `<div class="service-strip" aria-label="墨舟能做什么">
      <div class="service-item"><span class="service-num">01</span><div><strong>双源畅读</strong><span>番茄小说 × 起点中文网，只收录官方公开免费章节</span></div></div>
      <div class="service-item"><span class="service-num">02</span><div><strong>四源找书</strong><span>再加纵横与晋江的公开资料检索，找到书再去官方平台</span></div></div>
      <div class="service-item"><span class="service-num">03</span><div><strong>标签共治</strong><span>读者给书打标签并投票，用标签发现下一本书</span></div></div>
      <div class="service-item"><span class="service-num">04</span><div><strong>云端同步</strong><span>账号云端书架，本地 TXT / EPUB 导入，多端接着读</span></div></div>
    </div>`;
  const alert = warnings.length ? `<div class="notice" style="margin-top:18px">${ic('alert')}<div>${warnings.map((item) => `<div>${esc(item)}</div>`).join('')}</div></div>` : '';
  const shelfBlock = shelves.length
    ? `<section class="home-section" aria-labelledby="shelves-title">
        <div class="section-head">
          <div><span class="eyebrow">浏览书库</span><h2 class="section-title" id="shelves-title">按书源，慢慢逛</h2><p class="section-sub">书架来自各平台的公开榜单；点开一本书，我们会先告诉你哪些章节可以免费读。</p></div>
        </div>
        ${shelves.map(shelfSection).join('')}
      </section>`
    : '';
  const community = `<section class="home-section" aria-labelledby="community-title">
      <div class="section-head">
        <div><span class="eyebrow">读者共治</span><h2 class="section-title" id="community-title">大家正在读，也在写标签</h2><p class="section-sub">阅读人数决定总榜；标签的同意票决定标签榜，也决定按标签找书时的顺序。</p></div>
      </div>
      <div class="community-grid">
        <section class="panel community-panel" aria-labelledby="mini-rank-title">
          <div class="community-panel-head">
            <div><span class="eyebrow">阅读总榜</span><h3 id="mini-rank-title">最近大家在读</h3></div>
            <a class="link-more" href="#/rankings">完整榜单 ${ic('arrow-right')}</a>
          </div>
          ${miniRanking(ranking)}
          <div class="community-foot"><a class="link-more" href="#/rankings">总榜按去重阅读人数排序 ${ic('arrow-right')}</a></div>
        </section>
        <section class="panel community-panel" aria-labelledby="mini-tags-title">
          <div class="community-panel-head">
            <div><span class="eyebrow">读者标签</span><h3 id="mini-tags-title">标签风向</h3></div>
            <a class="link-more" href="#/tags">按标签找书 ${ic('arrow-right')}</a>
          </div>
          <p class="tag-intro">标签由读者写下，再由读者投票。同意越多、反对越少的标签排得越前；点一下标签，就能找同一气质的书。</p>
          ${popularTagCloud(tags)}
          <div class="community-foot"><a class="link-more" href="#/rankings?type=tag">看看标签榜 ${ic('arrow-right')}</a></div>
        </section>
      </div>
    </section>`;
  const empty = !featured.length && !shelves.length
    ? `<div class="home-section">${stateCard({ icon: 'book', title: '书城暂时空着', message: '书源现在没有返回可展示的内容，稍后再刷新看看。', actions: `<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新加载</button>` })}</div>`
    : '';
  return `<div class="container home-view">
    ${hero}
    ${alert}
    ${serviceStrip}
    ${continueSection()}
    ${empty}
    ${shelfBlock}
    ${community}
    ${mediaPromo()}
  </div>`;
}

function setupHome(root, { featuredCount, signal, intervalMs = 7000 }) {
  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const shelfArrow = target.closest('.shelf-arrow');
    if (shelfArrow) {
      const scroller = shelfArrow.closest('.shelf-section')?.querySelector('.shelf-scroller');
      if (!scroller) return;
      const direction = shelfArrow.dataset.dir === 'prev' ? -1 : 1;
      scroller.scrollBy({ left: direction * Math.max(280, Math.round(scroller.clientWidth * 0.78)), behavior: 'smooth' });
      return;
    }
    const hero = root.querySelector('#home-hero');
    const control = target.closest('[data-hero], [data-hero-dot]');
    if (!hero || !control) return;
    if (control.dataset.hero === 'prev') heroApi.show(heroApi.index - 1);
    else if (control.dataset.hero === 'next') heroApi.show(heroApi.index + 1);
    else if (control.dataset.heroDot !== undefined) heroApi.show(Number(control.dataset.heroDot));
  }, { signal });

  if (featuredCount <= 1) return;
  const hero = root.querySelector('#home-hero');
  if (!hero) return;
  const slides = [...hero.querySelectorAll('[data-hero-slide]')];
  const dots = [...hero.querySelectorAll('[data-hero-dot]')];
  const count = hero.querySelector('.hero-count');
  let timer = 0;
  let index = 0;
  const stop = () => { if (timer) { clearInterval(timer); timer = 0; } };
  const schedule = () => {
    stop();
    if (signal.aborted) return;
    timer = setInterval(() => { if (!signal.aborted) show(index + 1, { restart: false }); }, intervalMs);
  };
  const show = (next, { restart = true } = {}) => {
    if (!slides.length || signal.aborted) return;
    index = ((Number(next) % slides.length) + slides.length) % slides.length;
    slides.forEach((slide, slideIndex) => {
      const active = slideIndex === index;
      slide.classList.toggle('is-active', active);
      slide.setAttribute('aria-hidden', active ? 'false' : 'true');
    });
    dots.forEach((dot, dotIndex) => {
      const active = dotIndex === index;
      dot.classList.toggle('is-active', active);
      dot.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if (count) count.textContent = `${String(index + 1).padStart(2, '0')} / ${String(slides.length).padStart(2, '0')}`;
    if (restart) schedule();
  };
  const heroApi = { index, show };
  // 让点击委托能拿到当前 index。
  Object.defineProperty(heroApi, 'index', { get: () => index });
  schedule();
  hero.addEventListener('mouseenter', stop, { signal });
  hero.addEventListener('mouseleave', schedule, { signal });
  hero.addEventListener('focusin', stop, { signal });
  hero.addEventListener('focusout', schedule, { signal });
  signal.addEventListener('abort', stop, { once: true });
}

export async function renderHome(root, route, ctx) {
  document.title = '墨舟 · 多书源阅读与标签社区';
  root.innerHTML = homeSkeleton();
  let data;
  let ranking = null;
  let tags = null;
  try {
    const results = await Promise.all([
      api('/api/home'),
      api('/api/rankings/total?limit=5').catch(() => null),
      api('/api/tags?limit=14').catch(() => null),
    ]);
    data = results[0];
    ranking = results[1];
    tags = results[2]?.tags || [];
  } catch (error) {
    if (!ctx.isCurrent()) return;
    root.innerHTML = `<div class="view container"><div class="page-head"><span class="eyebrow">书城</span></div>${stateCard({
      icon: 'alert',
      title: '书城暂时没有加载出来',
      message: error?.message || '书源响应有些慢，请稍后再试。',
      actions: `<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新加载</button><a class="btn btn-ghost" href="#/search">${ic('search')}直接搜书名</a>`,
    })}</div>`;
    return;
  }
  if (!ctx.isCurrent()) return;
  const featured = Array.isArray(data.featured) ? data.featured.filter((book) => book && book.title && book.source && book.bookId) : [];
  const shelves = Array.isArray(data.shelves) ? data.shelves.filter((shelf) => shelf && Array.isArray(shelf.books)) : [];
  root.innerHTML = homeMarkup({ data, featured, shelves, ranking, tags: tags || [] });
  setupHome(root, { featuredCount: featured.length, signal: ctx.signal, intervalMs: 7000 });
}

/* ==========================================================================
   搜索页
   ========================================================================== */

function searchForm(q, source) {
  return `<form class="search-form js-search-form" role="search" aria-label="搜索小说">
    <div class="search-box">${ic('search')}<input class="input" type="search" name="q" value="${esc(q)}" placeholder="输入书名、作者，或一个关键词" maxlength="80" autocomplete="off" aria-label="搜索书名或作者"></div>
    <input type="hidden" name="source" value="${esc(source)}">
    <button class="btn btn-primary" type="submit">搜索 ${ic('arrow-right')}</button>
  </form>`;
}

function quickSearches() {
  return `<div class="quick-searches"><span>大家在搜</span>${HOT_SEARCHES.map((item) => `<a href="${esc(makeHash('/search', { q: item }))}">${esc(item)}</a>`).join('')}</div>`;
}

function sourceTabs(q, active, counts, total) {
  const all = Number.isFinite(Number(counts?.all)) ? Number(counts.all) : total;
  const tabs = [`<a class="source-tab ${active === 'all' ? 'is-active' : ''}" href="${esc(makeHash('/search', { q }))}">全部<span class="source-count">${formatCount(all)}</span></a>`];
  for (const id of EXTERNAL_SOURCES) {
    const meta = sourceMeta(id);
    const count = Number(counts?.[id]) || 0;
    tabs.push(`<a class="source-tab ${sourceClassSafe(id)} ${active === id ? 'is-active' : ''}" href="${esc(makeHash('/search', { q, source: id }))}"><i class="source-dot"></i>${esc(meta.short)}<span class="source-count">${formatCount(count)}</span></a>`);
  }
  return `<div class="source-tabs" role="tablist" aria-label="按书源筛选">${tabs.join('')}</div>`;
}

function sourceClassSafe(id) {
  return EXTERNAL_SOURCES.includes(id) ? `src-${id}` : '';
}

function resultSkeletons(count = 4) {
  return `<div class="result-skeletons" aria-hidden="true">${Array.from({ length: count }, () => '<div class="skeleton sk-result"></div>').join('')}</div>`;
}

function searchBase(q, source) {
  return `${pageHead('SEARCH · 跨站找书', '找一本想读的书', '同时检索番茄小说、起点中文网、纵横中文网和晋江文学城。番茄与起点的官方公开免费章节可以直接在墨舟阅读；只提供资料的书源会带你去官方平台。')}
    <div class="search-page-form">${searchForm(q, source)}${quickSearches()}</div>`;
}

function searchDiscover() {
  return `<section class="discover-panel">
    <span class="eyebrow">四源同搜</span>
    <h2>一次检索，四个书源</h2>
    <p>输入书名或作者，墨舟会同时询问四个平台。结果会标明来源、是否可读、免费章节数量和读者标签，方便你决定下一本读什么。</p>
    <div class="discover-points">
      <span>${ic('book')}番茄 / 起点：直接读官方免费章节</span>
      <span>${ic('globe')}纵横 / 晋江：资料检索，去官方平台阅读</span>
      <span>${ic('tag')}读完后给书写标签，或按标签找书</span>
      <span class="muted-note">只展示公开信息，不提供付费内容或破解。</span>
    </div>
  </section>`;
}

function searchResultsMarkup(data) {
  const books = Array.isArray(data.books) ? data.books.filter((book) => book && book.title) : [];
  const warnings = normalizeWarnings(data.warnings);
  const total = Number.isFinite(Number(data.total)) ? Number(data.total) : books.length;
  const counts = data.counts && typeof data.counts === 'object' ? data.counts : {};
  const countBits = EXTERNAL_SOURCES.map((id) => `${sourceMeta(id).short} ${Number(counts[id]) || 0} 本`).join(' · ');
  const head = `<div class="results-head">
    <div><h2>“${esc(data.q || '')}”的搜索结果</h2><p class="results-count">共 ${formatCount(total)} 本${countBits ? ` · ${countBits}` : ''}</p></div>
  </div>`;
  const notice = warnings.length ? `<div class="search-status"><div class="notice">${ic('alert')}<div>${warnings.map((item) => `<div>${esc(item)}</div>`).join('')}</div></div></div>` : '';
  const body = books.length
    ? `<div class="result-list">${books.map((book) => resultCard(book)).join('')}</div>`
    : stateCard({
      icon: 'search',
      title: `没有找到“${data.q || ''}”相关的书`,
      message: '可以换一个更短的书名或作者名，或者试试其他书源。也可以从标签出发，看看有没有气味相投的书。',
      actions: `<a class="btn btn-primary" href="#/">${ic('book')}返回书城</a><a class="btn btn-ghost" href="#/tags">${ic('tag')}按标签找书</a>`,
      compact: true,
      className: 'result-empty',
    });
  return { head, notice, list: bookBodyHtml(books, body) };
}

function bookBodyHtml(books, emptyHtml) {
  return books.length ? emptyHtml : emptyHtml;
}

export async function renderSearch(root, route, ctx) {
  const q = String(route.q || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const source = EXTERNAL_SOURCES.includes(route.source) ? route.source : 'all';
  document.title = q ? `搜索：${q} · 墨舟` : '搜索 · 墨舟';
  const base = searchBase(q, source);
  if (!q) {
    root.innerHTML = `<div class="view container">${base}<div class="search-page-body">${searchDiscover()}</div></div>`;
    return;
  }
  root.innerHTML = `<div class="view container">${base}<div class="search-page-body" id="search-results" aria-busy="true">
    <div class="results-head"><div><h2>正在检索“${esc(q)}”…</h2><p class="results-count">同时询问四个书源，通常只需要几秒钟。</p></div></div>
    ${resultSkeletons(4)}
  </div></div>`;
  let data;
  try {
    data = await api(`/api/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(source)}`, { timeoutMs: 30000 });
  } catch (error) {
    if (!ctx.isCurrent()) return;
    root.innerHTML = `<div class="view container">${base}<div class="search-page-body">${stateCard({
      icon: 'alert',
      title: '搜索没有完成',
      message: error?.message || '书源暂时没有响应，请稍后再试。',
      actions: `<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新搜索</button><a class="btn btn-ghost" href="#/tags">${ic('tag')}按标签找书</a>`,
      compact: true,
    })}</div></div>`;
    return;
  }
  if (!ctx.isCurrent()) return;
  const books = Array.isArray(data.books) ? data.books.filter((book) => book && book.title) : [];
  const counts = data.counts && typeof data.counts === 'object' ? data.counts : {};
  const total = Number.isFinite(Number(data.total)) ? Number(data.total) : books.length;
  const warnings = normalizeWarnings(data.warnings);
  const countBits = EXTERNAL_SOURCES.map((id) => `${sourceMeta(id).short} ${Number(counts[id]) || 0} 本`).join(' · ');
  const head = `<div class="results-head"><div><h2>“${esc(data.q || q)}”的搜索结果</h2><p class="results-count">共 ${formatCount(total)} 本${countBits ? ` · ${countBits}` : ''}</p></div></div>`;
  const notice = warnings.length ? `<div class="search-status"><div class="notice">${ic('alert')}<div>${warnings.map((item) => `<div>${esc(item)}</div>`).join('')}</div></div></div>` : '';
  const list = books.length
    ? `<div class="result-list">${books.map((book) => resultCard(book)).join('')}</div>`
    : stateCard({
      icon: 'search',
      title: `没有找到“${data.q || q}”相关的书`,
      message: '可以换一个更短的书名或作者名，或者试试其他书源。也可以从标签出发，看看有没有气味相投的书。',
      actions: `<a class="btn btn-primary" href="#/">${ic('book')}返回书城</a><a class="btn btn-ghost" href="#/tags">${ic('tag')}按标签找书</a>`,
      compact: true,
      className: 'result-empty',
    });
  root.innerHTML = `<div class="view container">${base}${sourceTabs(q, source, counts, total)}<div class="search-page-body">${notice}${head}${list}</div></div>`;
}
