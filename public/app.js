/* ==========================================================================
   墨舟 · 应用外壳
   哈希路由、头部账号、全局事件、启动
   ========================================================================== */

import {
  state, esc, ic, EXTERNAL_SOURCES, makeHash, api, showToast, cancelPendingSettingsSave,
  refreshCloud, setAuthHooks, openAuthDialog, pageErrorState, stateCard,
} from './core.js';
import { renderHome, renderSearch } from './views-home.js';
import { renderTags, renderRankings, renderMedia } from './views-explore.js';
import { renderBook, renderShelf } from './views-library.js';
import { renderReader } from './reader.js';

const BOOK_SOURCE_IDS = new Set([...EXTERNAL_SOURCES, 'local']);
const RENDERERS = {
  home: renderHome,
  search: renderSearch,
  tags: renderTags,
  rankings: renderRankings,
  media: renderMedia,
  shelf: renderShelf,
  book: renderBook,
  reader: renderReader,
};

let renderSeq = 0;
let cleanups = [];
let currentController = null;
let currentRoute = null;
let loggingOut = false;

/* ==========================================================================
   路由解析
   ========================================================================== */

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return '';
  }
}

function parseHash(hash = window.location.hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const queryAt = raw.indexOf('?');
  const pathPart = queryAt >= 0 ? raw.slice(0, queryAt) : raw;
  const queryPart = queryAt >= 0 ? raw.slice(queryAt + 1) : '';
  const params = new URLSearchParams(queryPart);
  const segments = pathPart.split('/').filter(Boolean).map(safeDecode);

  if (!segments.length) return { name: 'home', nav: 'home' };
  const head = segments[0];
  if (head === 'search' && segments.length === 1) {
    const q = String(params.get('q') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const source = EXTERNAL_SOURCES.includes(params.get('source')) ? params.get('source') : 'all';
    return { name: 'search', nav: 'search', q, source };
  }
  if (head === 'tags' && segments.length === 1) {
    const tags = [];
    const seen = new Set();
    for (const rawTag of String(params.get('tags') || '').split(',')) {
      const tag = rawTag.replace(/\s+/g, ' ').trim().slice(0, 24);
      const key = tag.toLowerCase();
      if (!tag || seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
      if (tags.length >= 5) break;
    }
    const mode = params.get('mode') === 'any' ? 'any' : 'all';
    return { name: 'tags', nav: 'tags', tags, mode };
  }
  if (head === 'rankings' && segments.length === 1) {
    const type = params.get('type') === 'tag' ? 'tag' : 'total';
    const tag = type === 'tag' ? String(params.get('tag') || '').replace(/\s+/g, ' ').trim().slice(0, 30) : '';
    return { name: 'rankings', nav: 'rankings', type, tag };
  }
  if (head === 'media' && segments.length === 1) return { name: 'media', nav: 'media' };
  if (head === 'shelf' && segments.length === 1) return { name: 'shelf', nav: 'shelf' };
  if (head === 'book' && segments.length === 3) {
    const source = segments[1];
    const bookId = segments[2];
    if (BOOK_SOURCE_IDS.has(source) && bookId) return { name: 'book', nav: 'home', source, bookId };
  }
  if (head === 'read' && segments.length === 4) {
    const source = segments[1];
    const bookId = segments[2];
    const chapterId = segments[3];
    if (BOOK_SOURCE_IDS.has(source) && bookId && chapterId) {
      return { name: 'reader', nav: null, source, bookId, chapterId };
    }
  }
  return { name: 'notFound', nav: null };
}

function navigateTo(hash) {
  if (!hash) return;
  if (window.location.hash === hash) {
    renderRoute();
  } else {
    window.location.hash = hash;
  }
}

/* ==========================================================================
   头部与导航
   ========================================================================== */

function renderHeaderAccount() {
  const slot = document.getElementById('header-account');
  if (!slot) return;
  if (state.user) {
    const label = state.user.name || state.user.email || '读者';
    slot.innerHTML = `<a class="account-chip" href="#/shelf" title="打开我的云端书架">${ic('user')}<span class="account-name">${esc(label)}</span></a>`;
  } else {
    slot.innerHTML = `<button type="button" class="btn btn-primary" data-action="open-auth">${ic('login')}登录</button>`;
  }
}

function updateNav(route) {
  document.querySelectorAll('[data-nav]').forEach((element) => {
    const nav = element.getAttribute('data-nav');
    const active = nav === 'search'
      ? route.name === 'search'
      : Boolean(route.nav) && nav === route.nav;
    element.classList.toggle('is-active', active);
    if (active) element.setAttribute('aria-current', 'page');
    else element.removeAttribute('aria-current');
  });
}

/* ==========================================================================
   账号状态变化
   ========================================================================== */

function handleAuthenticated() {
  renderHeaderAccount();
  renderRoute();
}

function handleAuthExpired() {
  state.user = null;
  state.cloud = null;
  cancelPendingSettingsSave();
  renderHeaderAccount();
  const route = currentRoute || parseHash();
  if (route.name === 'shelf' || (route.name === 'book' && route.source === 'local')) {
    renderRoute();
  }
}

async function handleLogout() {
  if (loggingOut) return;
  loggingOut = true;
  try {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (error) {
      if (error?.status !== 401) throw error;
    }
    state.user = null;
    state.cloud = null;
    cancelPendingSettingsSave();
    renderHeaderAccount();
    showToast('已退出登录，本机阅读设置会保留。', 'info');
    renderRoute();
  } catch (error) {
    showToast(error?.message || '退出登录没有成功，请稍后再试。', 'error');
  } finally {
    loggingOut = false;
  }
}

/* ==========================================================================
   页面渲染
   ========================================================================== */

function runCleanups() {
  const list = cleanups;
  cleanups = [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    try {
      list[index]();
    } catch (error) {
      console.warn('[app] cleanup failed', error);
    }
  }
}

function notFoundHtml() {
  return `<div class="view container">
    <div class="page-head">
      <span class="eyebrow">404 · 迷路的书页</span>
      <h1>这一页没有找到</h1>
      <p class="lead">地址可能写错了，或者内容已经搬走。回到书城，继续找下一本好书。</p>
    </div>
    ${stateCard({
      icon: 'search',
      title: '没有找到这个页面',
      message: '可以回书城看看编辑推荐，或者直接搜索书名与作者。',
      actions: `<a class="btn btn-primary" href="#/">${ic('book')}返回书城</a><a class="btn btn-ghost" href="#/search">${ic('search')}搜索一本书</a>`,
    })}
  </div>`;
}

async function renderRoute() {
  const seq = ++renderSeq;
  if (currentController) currentController.abort();
  runCleanups();
  const controller = new AbortController();
  currentController = controller;

  const main = document.getElementById('main');
  if (!main) return;
  const route = parseHash();
  currentRoute = route;
  const ctx = {
    signal: controller.signal,
    isCurrent: () => seq === renderSeq,
    cleanup: (fn) => {
      if (typeof fn === 'function') cleanups.push(fn);
    },
  };

  document.body.classList.toggle('is-reader', route.name === 'reader');
  updateNav(route);
  if (route.name !== 'notFound') window.scrollTo(0, 0);

  if (route.name === 'notFound') {
    document.title = '页面没有找到 · 墨舟';
    main.innerHTML = notFoundHtml();
    return;
  }
  const renderer = RENDERERS[route.name];
  if (!renderer) {
    document.title = '页面没有找到 · 墨舟';
    main.innerHTML = notFoundHtml();
    return;
  }

  try {
    await renderer(main, route, ctx);
  } catch (error) {
    console.error('[app] route render failed', error);
    if (!ctx.isCurrent()) return;
    document.title = '页面没有加载出来 · 墨舟';
    main.innerHTML = pageErrorState(error, { title: '页面没有加载出来' });
  }
}

/* ==========================================================================
   全局事件
   ========================================================================== */

function bindGlobalEvents() {
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const skip = target.closest('.skip-link');
    if (skip) {
      event.preventDefault();
      const main = document.getElementById('main');
      if (main) {
        main.focus({ preventScroll: true });
        main.scrollIntoView({ block: 'start' });
      }
      return;
    }

    const actionElement = target.closest('[data-action]');
    if (!actionElement) return;
    const action = actionElement.getAttribute('data-action');
    if (action === 'open-auth') {
      event.preventDefault();
      openAuthDialog(actionElement.getAttribute('data-mode') || 'login');
    } else if (action === 'logout') {
      event.preventDefault();
      handleLogout();
    } else if (action === 'retry-route') {
      event.preventDefault();
      renderRoute();
    }
  });

  document.addEventListener('submit', (event) => {
    const form = event.target instanceof Element ? event.target.closest('form.js-search-form') : null;
    if (!form) return;
    event.preventDefault();
    const input = form.querySelector('input[name="q"]');
    if (!(input instanceof HTMLInputElement)) return;
    const query = input.value.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!query) {
      showToast('先输入书名或作者，再开始搜索。', 'info');
      input.focus();
      return;
    }
    const sourceField = form.querySelector('input[name="source"]');
    const rawSource = sourceField instanceof HTMLInputElement ? sourceField.value : 'all';
    const source = EXTERNAL_SOURCES.includes(rawSource) ? rawSource : 'all';
    navigateTo(makeHash('/search', { q: query, source: source === 'all' ? '' : source }));
  });

  // 封面加载失败（包括上游图源失效）时，交给 CSS 的字形封面兜底。
  document.addEventListener('error', (event) => {
    const element = event.target;
    if (element instanceof HTMLImageElement && element.matches('img[data-cover]')) {
      element.remove();
    }
  }, true);

  window.addEventListener('mozhou:auth-expired', handleAuthExpired);
  window.addEventListener('hashchange', () => {
    renderRoute();
  });
}

/* ==========================================================================
   启动
   ========================================================================== */

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  if (!local && window.location.protocol !== 'https:') return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch (error) {
    console.warn('[app] service worker registration failed', error);
  }
}

async function boot() {
  bindGlobalEvents();
  setAuthHooks({ onAuthenticated: handleAuthenticated });
  renderHeaderAccount();

  try {
    const auth = await api('/api/auth/me', { timeoutMs: 12000 });
    state.user = auth && auth.user && typeof auth.user === 'object' ? auth.user : null;
  } catch (error) {
    state.user = null;
    console.warn('[app] auth check failed', error);
  }
  if (state.user) {
    try {
      await refreshCloud({ applySettings: true });
    } catch (error) {
      state.cloud = null;
      if (error?.status === 401) state.user = null;
      else console.warn('[app] initial cloud sync failed', error);
    }
  }
  renderHeaderAccount();
  await renderRoute();
  registerServiceWorker();
}

boot();
