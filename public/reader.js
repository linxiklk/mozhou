/* ==========================================================================
   墨舟 · 沉浸式阅读器
   免费章节阅读、主题/字号/行距/字体/版心设置、目录抽屉、云端进度
   ========================================================================== */

import {
  state, esc, ic, EXTERNAL_SOURCES, sourceMeta, formatCount, safeExternal,
  bookHash, chapterHash, api, showToast, stateCard, THEMES, LINE_HEIGHTS,
  FONT_FAMILIES, READER_WIDTHS, DEFAULT_SETTINGS, updateSettings,
} from './core.js';

const SOURCE_IDS = new Set([...EXTERNAL_SOURCES, 'local']);
const FONT_MIN = 16;
const FONT_MAX = 30;
const FONT_STEP = 2;
const SETTING_KEYS = new Set(['theme', 'lineHeight', 'fontFamily', 'width']);

function toInt(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback;
}

function uniqueStrings(list, limit = 12) {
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

/* ==========================================================================
   外观设置
   ========================================================================== */

function applyReaderStyles(shell) {
  if (!shell) return;
  const settings = state.settings;
  const lineHeight = LINE_HEIGHTS.find((item) => item.id === settings.lineHeight) || LINE_HEIGHTS[1];
  const width = READER_WIDTHS.find((item) => item.id === settings.width) || READER_WIDTHS[1];
  const fontFamily = settings.fontFamily === 'sans' ? 'var(--sans)' : 'var(--serif)';
  shell.setAttribute('data-reader-theme', settings.theme);
  shell.style.setProperty('--reader-font-size', `${settings.fontSize}px`);
  shell.style.setProperty('--reader-line-height', String(lineHeight.value));
  shell.style.setProperty('--reader-width', `${width.value}px`);
  shell.style.setProperty('--reader-font-family', fontFamily);
}

function settingsBodyHtml() {
  const settings = state.settings;
  const themeButtons = THEMES.map((theme) => {
    const active = settings.theme === theme.id;
    return `<button type="button" class="theme-swatch ${active ? 'is-active' : ''}" data-setting="theme" data-value="${theme.id}" aria-pressed="${active}" title="${esc(theme.name)}"><i style="background:${theme.color}"></i>${esc(theme.name)}</button>`;
  }).join('');
  const segment = (key, list) => list.map((item) => {
    const active = settings[key] === item.id;
    return `<button type="button" class="seg-opt ${active ? 'is-active' : ''}" data-setting="${key}" data-value="${item.id}" aria-pressed="${active}">${esc(item.name)}</button>`;
  }).join('');
  return `<div class="settings-group">
      <div class="settings-label">阅读主题 <small>挑一个舒服的底色</small></div>
      <div class="theme-swatches">${themeButtons}</div>
    </div>
    <div class="settings-group">
      <div class="settings-label">字号 <small>${FONT_MIN} – ${FONT_MAX} px</small></div>
      <div class="font-stepper">
        <button type="button" class="stepper-btn" data-font-step="-${FONT_STEP}" ${settings.fontSize <= FONT_MIN ? 'disabled' : ''} aria-label="减小字号">${ic('minus')}</button>
        <span class="stepper-value" id="font-size-value">${settings.fontSize} px</span>
        <button type="button" class="stepper-btn" data-font-step="${FONT_STEP}" ${settings.fontSize >= FONT_MAX ? 'disabled' : ''} aria-label="增大字号">${ic('plus')}</button>
      </div>
    </div>
    <div class="settings-group">
      <div class="settings-label">行间距</div>
      <div class="seg-options">${segment('lineHeight', LINE_HEIGHTS)}</div>
    </div>
    <div class="settings-group">
      <div class="settings-label">正文字体</div>
      <div class="seg-options">${segment('fontFamily', FONT_FAMILIES)}</div>
    </div>
    <div class="settings-group">
      <div class="settings-label">版心宽度</div>
      <div class="seg-options">${segment('width', READER_WIDTHS)}</div>
    </div>
    <button type="button" class="settings-reset" id="reader-reset">恢复默认设置</button>`;
}

/* ==========================================================================
   数据整理
   ========================================================================== */

function normalizeChapterData(raw, source, bookId, chapterId) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const rawBook = data.book && typeof data.book === 'object' ? data.book : {};
  const rawChapter = data.chapter && typeof data.chapter === 'object' ? data.chapter : {};
  const rawNav = data.nav && typeof data.nav === 'object' ? data.nav : {};
  const freeTotal = Math.max(
    0,
    toInt(data.freeTotal, toInt(rawNav.total, toInt(rawBook.freeCount, 0))),
  );
  const paidRemaining = Math.max(0, toInt(data.paidRemaining, toInt(rawBook.paidCount, 0)));
  const chapterIndex = Math.max(1, toInt(rawChapter.index, 1));
  const position = Math.max(0, toInt(rawNav.position, chapterIndex));
  const meta = sourceMeta(source);
  const prev = rawNav.prev && rawNav.prev.id != null
    ? {
        id: String(rawNav.prev.id),
        title: String(rawNav.prev.title || '上一章'),
        skipped: Math.max(0, toInt(rawNav.prev.skipped, 0)),
      }
    : null;
  const next = rawNav.next && rawNav.next.id != null
    ? {
        id: String(rawNav.next.id),
        title: String(rawNav.next.title || '下一章'),
        skipped: Math.max(0, toInt(rawNav.next.skipped, 0)),
      }
    : null;
  return {
    source,
    book: {
      source,
      sourceName: String(rawBook.sourceName || meta.name),
      bookId: String(rawBook.bookId ?? bookId),
      title: String(rawBook.title || '未命名'),
      author: String(rawBook.author || '佚名'),
      cover: typeof rawBook.cover === 'string' ? rawBook.cover : '',
      officialUrl: safeExternal(rawBook.officialUrl),
      freeCount: Math.max(0, toInt(rawBook.freeCount, freeTotal)),
      totalChapters: Math.max(0, toInt(rawBook.totalChapters, 0)),
      paidCount: Math.max(0, toInt(rawBook.paidCount, 0)),
      isLocal: source === 'local',
    },
    chapter: {
      id: String(rawChapter.id ?? chapterId),
      title: String(rawChapter.title || '未命名章节'),
      index: chapterIndex,
      volumeName: String(rawChapter.volumeName || ''),
      paragraphs: (Array.isArray(rawChapter.paragraphs) ? rawChapter.paragraphs : [])
        .map((paragraph) => String(paragraph ?? '').trim())
        .filter(Boolean),
      wordCount: Math.max(0, toInt(rawChapter.wordCount, 0)),
      warnings: uniqueStrings(rawChapter.warnings),
      authorSay: typeof rawChapter.authorSay === 'string' ? rawChapter.authorSay.trim() : '',
    },
    prev,
    next,
    freeTotal,
    paidRemaining,
    position,
  };
}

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
        chapters,
      };
    })
    .filter((volume) => volume.chapters.length > 0);
}

/* ==========================================================================
   页面 HTML
   ========================================================================== */

function readerErrorActions(primary = '', secondary = true, source, bookId) {
  const back = secondary && SOURCE_IDS.has(source) && bookId
    ? `<a class="btn btn-ghost" href="${esc(bookHash(source, bookId))}">${ic('book')}返回书籍</a>`
    : '';
  return `${primary}${back}<a class="btn btn-ghost" href="#/">${ic('arrow-left')}返回书城</a>`;
}

function errorShellHtml({ icon, title, message, actions }) {
  return `<div class="reader-shell" data-reader-theme="${state.settings.theme}">
    <div class="reader-error-page">${stateCard({ icon, title, message, actions })}</div>
  </div>`;
}

function errorPageFor(error, { source, bookId, mode = 'general' } = {}) {
  const status = Number(error?.status) || 0;
  const code = String(error?.code || '');
  const extra = error?.extra && typeof error.extra === 'object' ? error.extra : {};
  if (mode === 'local-login') {
    return {
      title: '登录后阅读本地书 · 墨舟',
      html: errorShellHtml({
        icon: 'lock',
        title: '登录后阅读这本本地书',
        message: '本地导入的正文只保存在你的云端账号里。登录后，在你所有的设备上都可以继续阅读，其他读者看不到。',
        actions: readerErrorActions(`<button type="button" class="btn btn-primary" data-action="open-auth">${ic('login')}登录 / 注册</button>`, false, source, bookId),
      }),
    };
  }
  if (mode === 'invalid') {
    return {
      title: '章节没有打开 · 墨舟',
      html: errorShellHtml({
        icon: 'alert',
        title: '章节没有打开',
        message: '这个阅读地址不完整，或者书源暂不支持。回到书城重新选一本书吧。',
        actions: `<a class="btn btn-primary" href="#/">${ic('book')}返回书城</a>`,
      }),
    };
  }
  if (code === 'PAID_CHAPTER' || (status === 403 && source !== 'local')) {
    const official = safeExternal(extra.officialUrl);
    const primary = official
      ? `<a class="btn btn-primary" href="${esc(official)}" target="_blank" rel="noopener noreferrer">${ic('external')}前往官方阅读</a>`
      : '';
    return {
      title: '这一章不在免费范围内 · 墨舟',
      html: errorShellHtml({
        icon: 'lock',
        title: '这一章不在免费范围内',
        message: '这一章不在免费章节范围内。墨舟只收录官方公开的免费章节，付费内容请前往官方平台阅读。',
        actions: readerErrorActions(primary, true, source, bookId),
      }),
    };
  }
  if (code === 'NOT_READABLE') {
    return {
      title: '这本书暂时只能看资料 · 墨舟',
      html: errorShellHtml({
        icon: 'external',
        title: '这本书暂时只能看资料',
        message: '这个书源目前只收录书籍资料与官方入口，墨舟还没有接入它的站内正文。可以回到书籍页面，前往官方平台阅读。',
        actions: readerErrorActions('', true, source, bookId),
      }),
    };
  }
  if (status === 401) {
    return {
      title: '请先登录 · 墨舟',
      html: errorShellHtml({
        icon: 'lock',
        title: '请先登录后再继续',
        message: '登录状态已过期，或者你还没有登录。登录后就可以继续阅读和同步进度。',
        actions: readerErrorActions(`<button type="button" class="btn btn-primary" data-action="open-auth">${ic('login')}登录 / 注册</button>`, true, source, bookId),
      }),
    };
  }
  const message = String(error?.message || '章节内容暂时没有加载出来，请稍后再试。');
  return {
    title: '章节没有打开 · 墨舟',
    html: errorShellHtml({
      icon: 'alert',
      title: status === 404 ? '没有找到这一章' : '章节没有打开',
      message,
      actions: readerErrorActions(`<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新加载</button>`, status !== 404, source, bookId),
    }),
  };
}

function loadingShellHtml() {
  return `<div class="reader-shell" data-reader-theme="${state.settings.theme}">
    <header class="reader-topbar">
      <a class="reader-back" href="#/">${ic('arrow-left')}<span>书城</span></a>
      <div class="reader-top-center"><div class="reader-top-title">正在打开章节</div><div class="reader-top-sub">墨舟阅读</div></div>
      <div class="reader-tools" aria-hidden="true"></div>
    </header>
    <div class="reader-loading" aria-live="polite" aria-busy="true">
      <div class="skeleton sk-line" style="height:32px;width:46%;margin:0 auto 26px"></div>
      <div class="skeleton sk-line" style="height:14px;width:30%;margin:0 auto 42px"></div>
      <div class="skeleton sk-line"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line w80"></div>
      <div class="skeleton sk-line"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line w60"></div>
    </div>
  </div>`;
}

function navCardHtml(kind, entry) {
  if (!entry) return `<span class="reader-nav-card is-empty" aria-hidden="true"></span>`;
  const isNext = kind === 'next';
  const href = entry.href;
  const arrow = ic(isNext ? 'arrow-right' : 'arrow-left');
  const label = isNext ? `下一章${arrow}` : `${arrow}上一章`;
  const chapterLabel = isNext ? '下一章' : '上一章';
  return `<a class="reader-nav-card ${isNext ? 'is-next' : ''}" href="${esc(href)}" aria-label="${chapterLabel}：${esc(entry.title)}">
    <span class="reader-nav-label">${label}</span>
    <span class="reader-nav-title">${esc(entry.title)}</span>
    ${entry.skipped > 0 ? `<span class="reader-nav-note">已跳过 ${entry.skipped} 章付费内容</span>` : ''}
  </a>`;
}

function chapterMarkup(data) {
  const { book, chapter, prev, next, source, bookId, freeTotal, position } = data;
  const meta = sourceMeta(source);
  const bookHref = bookHash(source, bookId);
  const prevEntry = prev ? { ...prev, href: chapterHash(source, bookId, prev.id) } : null;
  const nextEntry = next ? { ...next, href: chapterHash(source, bookId, next.id) } : null;
  const metaParts = [book.author || '佚名'];
  if (chapter.volumeName) metaParts.push(chapter.volumeName);
  if (source === 'local') {
    metaParts.push(`第 ${position || chapter.index} / ${freeTotal || '—'} 章`);
  } else if (freeTotal > 0) {
    metaParts.push(`免费部分第 ${position || chapter.index} / ${freeTotal} 章`);
  }
  if (chapter.wordCount > 0) metaParts.push(`${formatCount(chapter.wordCount)} 字`);
  const metaLine = metaParts.map((part, index) => `${index > 0 ? '<span class="dot">·</span>' : ''}<span>${esc(part)}</span>`).join('');
  const eyebrow = source === 'local' ? '本地导入 · 仅自己可见' : `${book.sourceName} · 免费章节`;
  const paragraphs = chapter.paragraphs.length
    ? chapter.paragraphs.map((paragraph) => `<p>${esc(paragraph)}</p>`).join('')
    : '<p class="catalog-empty">这一章暂时没有正文。</p>';
  const authorSay = chapter.authorSay
    ? `<aside class="reader-author-say"><strong>作者有话说</strong>${esc(chapter.authorSay).replaceAll('\n', '<br>')}</aside>`
    : '';
  const warnings = chapter.warnings.length
    ? `<div class="reader-warning">${chapter.warnings.map((warning) => esc(warning)).join('<br>')}</div>`
    : '';
  const guestHint = state.user
    ? ''
    : `<div class="reader-guest-hint">登录后可以云端同步阅读进度、保存书架和收藏标签。<button type="button" data-action="open-auth">登录 / 注册</button></div>`;
  const catalogLabel = source === 'local' ? '本地章节' : '免费目录';
  const catalogCountText = freeTotal > 0 ? `${formatCount(freeTotal)} 章${source === 'local' ? '' : '免费'}` : '章节目录';
  return `<div class="reader-shell" data-reader-theme="${state.settings.theme}">
    <header class="reader-topbar">
      <a class="reader-back" href="${esc(bookHref)}">${ic('arrow-left')}<span>书籍</span></a>
      <div class="reader-top-center">
        <div class="reader-top-title">${esc(book.title)}</div>
        <div class="reader-top-sub">${esc(chapter.title)}</div>
      </div>
      <div class="reader-tools">
        <button type="button" class="reader-tool-btn" data-open-drawer="catalog" aria-label="打开目录">${ic('list')}<span class="reader-tool-label">${catalogLabel}</span></button>
        <button type="button" class="reader-tool-btn" data-open-drawer="settings" aria-label="打开阅读设置">${ic('settings')}<span class="reader-tool-label">设置</span></button>
      </div>
    </header>
    <article class="reader-article">
      <header class="reader-chapter-head">
        <div class="reader-chapter-eyebrow">— ${esc(eyebrow)} —</div>
        <h1 class="reader-chapter-title">${esc(chapter.title)}</h1>
        <div class="reader-chapter-meta">${metaLine}</div>
      </header>
      <div class="reader-ornament" aria-hidden="true"><span></span></div>
      <div class="reader-body">${paragraphs}</div>
      ${authorSay}
      ${warnings}
      <div class="reader-end">本章完</div>
      <nav class="reader-nav" aria-label="章节切换">
        ${navCardHtml('prev', prevEntry)}
        ${navCardHtml('next', nextEntry)}
      </nav>
      ${guestHint}
    </article>
    <div class="drawer-backdrop" id="reader-backdrop"></div>
    <aside class="reader-drawer" id="catalog-drawer" aria-hidden="true" aria-label="目录">
      <div class="drawer-head">
        <h2>目录 <small id="drawer-catalog-count">${esc(catalogCountText)}</small></h2>
        <button type="button" class="drawer-close" data-close-drawer aria-label="关闭目录">${ic('x')}</button>
      </div>
      <div class="drawer-body">
        <label class="drawer-search">${ic('search')}<input type="search" id="drawer-search" placeholder="搜索章节标题" autocomplete="off" aria-label="搜索章节标题"></label>
        <div id="drawer-catalog-body" aria-live="polite"><div class="catalog-empty">打开目录后加载章节…</div></div>
      </div>
    </aside>
    <aside class="reader-drawer" id="settings-drawer" aria-hidden="true" aria-label="阅读设置">
      <div class="drawer-head">
        <h2>阅读设置</h2>
        <button type="button" class="drawer-close" data-close-drawer aria-label="关闭阅读设置">${ic('x')}</button>
      </div>
      <div class="drawer-body" id="settings-body"></div>
    </aside>
  </div>`;
}

/* ==========================================================================
   交互
   ========================================================================== */

function initReaderUi(root, ctx, data) {
  const { source, bookId, chapterId } = data.chapterContext || { source: data.source, bookId: data.book.bookId, chapterId: data.chapter.id };
  const shell = root.querySelector('.reader-shell');
  const backdrop = root.querySelector('#reader-backdrop');
  const catalogDrawer = root.querySelector('#catalog-drawer');
  const settingsDrawer = root.querySelector('#settings-drawer');
  const catalogBody = root.querySelector('#drawer-catalog-body');
  const catalogCount = root.querySelector('#drawer-catalog-count');
  const catalogSearch = root.querySelector('#drawer-search');
  const settingsBody = root.querySelector('#settings-body');
  if (!shell || !backdrop || !settingsBody) return;

  const cleanup = (fn) => {
    if (typeof ctx.cleanup === 'function') ctx.cleanup(fn);
  };
  cleanup(() => {
    document.documentElement.style.overflow = '';
  });

  applyReaderStyles(shell);

  /* ---------- 设置面板 ---------- */
  const paintSettings = () => {
    const top = settingsBody.scrollTop;
    settingsBody.innerHTML = settingsBodyHtml();
    settingsBody.scrollTop = top;
  };
  paintSettings();

  settingsBody.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('button') : null;
    if (!target) return;
    if (target.id === 'reader-reset') {
      updateSettings({ ...DEFAULT_SETTINGS });
      applyReaderStyles(shell);
      paintSettings();
      showToast('已恢复默认阅读设置。', 'info');
      return;
    }
    const step = target.dataset.fontStep;
    if (step !== undefined) {
      const nextSize = Math.min(FONT_MAX, Math.max(FONT_MIN, state.settings.fontSize + Number(step)));
      if (nextSize !== state.settings.fontSize) {
        updateSettings({ fontSize: nextSize });
        applyReaderStyles(shell);
        paintSettings();
      }
      return;
    }
    const key = target.dataset.setting;
    if (key && SETTING_KEYS.has(key) && target.dataset.value) {
      updateSettings({ [key]: target.dataset.value });
      applyReaderStyles(shell);
      paintSettings();
    }
  }, { signal: ctx.signal });

  /* ---------- 抽屉 ---------- */
  let openDrawerName = null;
  const drawerFor = (name) => (name === 'catalog' ? catalogDrawer : name === 'settings' ? settingsDrawer : null);

  const closeDrawers = ({ restoreFocus = true } = {}) => {
    if (!openDrawerName) return;
    const name = openDrawerName;
    openDrawerName = null;
    for (const drawer of [catalogDrawer, settingsDrawer]) {
      if (!drawer) continue;
      drawer.classList.remove('is-open');
      drawer.setAttribute('aria-hidden', 'true');
    }
    backdrop.classList.remove('is-open');
    document.documentElement.style.overflow = '';
    if (restoreFocus) {
      const button = shell.querySelector(`[data-open-drawer="${name}"]`);
      if (button instanceof HTMLElement) button.focus({ preventScroll: true });
    }
  };

  const openDrawer = (name) => {
    const drawer = drawerFor(name);
    if (!drawer) return;
    if (openDrawerName === name) {
      closeDrawers();
      return;
    }
    if (openDrawerName) closeDrawers({ restoreFocus: false });
    openDrawerName = name;
    drawer.classList.add('is-open');
    drawer.setAttribute('aria-hidden', 'false');
    backdrop.classList.add('is-open');
    document.documentElement.style.overflow = 'hidden';
    if (name === 'catalog') loadCatalog();
    const focusTarget = drawer.querySelector('[data-close-drawer]');
    if (focusTarget instanceof HTMLElement) {
      requestAnimationFrame(() => focusTarget.focus({ preventScroll: true }));
    }
  };

  shell.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const opener = target.closest('[data-open-drawer]');
    if (opener) {
      openDrawer(opener.dataset.openDrawer);
      return;
    }
    if (target.closest('[data-close-drawer]') || target === backdrop) {
      closeDrawers();
    }
  }, { signal: ctx.signal });

  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
    if (event.key === 'Escape') {
      if (openDrawerName) {
        event.preventDefault();
        closeDrawers();
      }
      return;
    }
    if (openDrawerName) return;
    if (event.key === 'ArrowLeft' && data.prev?.id) {
      event.preventDefault();
      window.location.hash = chapterHash(source, bookId, data.prev.id);
    } else if (event.key === 'ArrowRight' && data.next?.id) {
      event.preventDefault();
      window.location.hash = chapterHash(source, bookId, data.next.id);
    }
  }, { signal: ctx.signal });

  /* ---------- 目录 ---------- */
  let catalog = null;
  let catalogLoading = false;
  let catalogError = null;
  let catalogToken = 0;

  const catalogVolumeHtml = (volume, keyword) => {
    const q = keyword.trim().toLowerCase();
    const chapters = q
      ? volume.chapters.filter((chapter) => chapter.title.toLowerCase().includes(q) || String(chapter.index) === q)
      : volume.chapters;
    if (!chapters.length) return '';
    const items = chapters.map((chapter) => {
      const current = String(chapter.id) === String(chapterId);
      return `<a class="catalog-item ${current ? 'is-current' : ''}" href="${esc(chapterHash(source, bookId, chapter.id))}" ${current ? 'aria-current="page"' : ''}>
        <span class="catalog-no">${String(chapter.index).padStart(3, '0')}</span>
        <span class="catalog-title">${esc(chapter.title)}</span>
      </a>`;
    }).join('');
    return `<div class="catalog-vol">
      <div class="catalog-vol-title"><span>${esc(volume.name)}</span><small>${chapters.length} 章</small></div>
      ${items}
    </div>`;
  };

  const paintCatalog = () => {
    if (!catalogBody) return;
    const keyword = String(catalogSearch?.value || '');
    if (catalogLoading && !catalog) {
      catalogBody.innerHTML = '<div class="catalog-empty">正在加载目录…</div>';
      return;
    }
    if (catalogError && !catalog) {
      const message = catalogError.status === 401 ? '登录状态已过期，请重新登录后再查看目录。' : (catalogError.message || '目录暂时没有加载出来。');
      catalogBody.innerHTML = `<div class="catalog-empty">${esc(message)}<br><button type="button" class="catalog-item" data-catalog-retry style="justify-content:center;width:100%;border:0;background:none;cursor:pointer">${ic('refresh')}重新加载目录</button></div>`;
      return;
    }
    const q = keyword.trim().toLowerCase();
    if (!catalog || !catalog.length) {
      catalogBody.innerHTML = '<div class="catalog-empty">目录里暂时没有可以阅读的章节。</div>';
      return;
    }
    if (q && !catalog.some((volume) => volume.chapters.some((chapter) => chapter.title.toLowerCase().includes(q) || String(chapter.index) === q))) {
      catalogBody.innerHTML = `<div class="catalog-empty">没有找到包含“${esc(keyword.trim())}”的章节，换个词试试。</div>`;
      return;
    }
    const html = catalog.map((volume) => catalogVolumeHtml(volume, keyword)).join('');
    catalogBody.innerHTML = html || `<div class="catalog-empty">没有找到包含“${esc(keyword.trim())}”的章节，换个词试试。</div>`;
  };

  const loadCatalog = async (force = false) => {
    if (catalogLoading) return;
    if (catalog && !force) {
      paintCatalog();
      return;
    }
    const token = ++catalogToken;
    catalogLoading = true;
    catalogError = null;
    paintCatalog();
    if (catalogBody && !catalog) catalogBody.innerHTML = '<div class="catalog-empty">正在加载目录…</div>';
    try {
      const raw = await api(`/api/book/${enc(source)}/${enc(bookId)}`);
      if (token !== catalogToken || !ctx.isCurrent()) return;
      catalog = normalizeCatalog(raw?.catalog);
      const total = catalog.reduce((sum, volume) => sum + volume.chapters.length, 0);
      if (catalogCount) catalogCount.textContent = `${formatCount(total)} 章${source === 'local' ? '' : '免费'}`;
    } catch (error) {
      if (token !== catalogToken || !ctx.isCurrent()) return;
      catalogError = error;
    } finally {
      if (token === catalogToken) {
        catalogLoading = false;
        if (ctx.isCurrent()) paintCatalog();
      }
    }
  };

  catalogSearch?.addEventListener('input', paintCatalog, { signal: ctx.signal });
  catalogBody?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-catalog-retry]')) loadCatalog(true);
  }, { signal: ctx.signal });

  /* ---------- 云端阅读进度 ---------- */
  if (state.user) {
    const body = {
      source,
      bookId,
      chapterId: data.chapter.id,
      chapterTitle: data.chapter.title,
      chapterIndex: data.chapter.index,
      position: data.position,
      totalChapters: data.freeTotal,
    };
    api('/api/me/progress', { method: 'PUT', body }).catch((error) => {
      if (error?.status === 401) {
        state.user = null;
        state.cloud = null;
        window.dispatchEvent(new Event('mozhou:auth-expired'));
      }
      console.warn('[reader] progress sync failed', error);
    });
  }
}

/* ==========================================================================
   入口
   ========================================================================== */

export async function renderReader(root, route, ctx) {
  const source = String(route.source || '');
  const bookId = String(route.bookId || '');
  const chapterId = String(route.chapterId || '');

  document.body.classList.add('is-reader');
  if (typeof ctx.cleanup === 'function') {
    ctx.cleanup(() => {
      document.body.classList.remove('is-reader');
      document.documentElement.style.overflow = '';
    });
  }

  if (!SOURCE_IDS.has(source) || !bookId || !chapterId) {
    const page = errorPageFor(null, { mode: 'invalid' });
    document.title = page.title;
    root.innerHTML = page.html;
    return;
  }

  if (source === 'local' && !state.user) {
    const page = errorPageFor(null, { source, bookId, mode: 'local-login' });
    document.title = page.title;
    root.innerHTML = page.html;
    return;
  }

  document.title = '正在打开章节 · 墨舟';
  root.innerHTML = loadingShellHtml();
  applyReaderStyles(root.querySelector('.reader-shell'));

  let raw;
  try {
    raw = await api(`/api/chapter/${enc(source)}/${enc(bookId)}/${enc(chapterId)}`);
  } catch (error) {
    if (!ctx.isCurrent()) return;
    const page = errorPageFor(error, { source, bookId });
    document.title = page.title;
    root.innerHTML = page.html;
    if (error?.status === 401) {
      state.user = null;
      state.cloud = null;
      window.dispatchEvent(new Event('mozhou:auth-expired'));
    }
    return;
  }
  if (!ctx.isCurrent()) return;

  let data;
  try {
    data = normalizeChapterData(raw, source, bookId, chapterId);
    data.source = source;
    data.bookId = bookId;
    data.chapterId = data.chapter.id;
    data.chapterContext = { source, bookId, chapterId: data.chapter.id };
    document.title = `${data.chapter.title} · ${data.book.title} · 墨舟`;
    root.innerHTML = chapterMarkup(data);
  } catch (error) {
    console.error('[reader] render failed', error);
    if (!ctx.isCurrent()) return;
    const page = errorPageFor(new Error('章节内容读取时出了点问题，请再试一次。'), { source, bookId });
    document.title = page.title;
    root.innerHTML = page.html;
    return;
  }

  initReaderUi(root, ctx, data);
}
