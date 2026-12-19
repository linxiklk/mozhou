/* ==========================================================================
   墨舟 · 按标签找书、榜单与媒体中心
   ========================================================================== */

import {
  esc, ic, sourceMeta, sourceTagHtml, formatCount, formatDate, coverHtml,
  bookHash, makeHash, api, showToast, stateCard,
} from './core.js';
import { resultCard } from './views-home.js';

function tagLabel(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}

function tagKey(value) {
  return tagLabel(value).toLowerCase();
}

function uniqLabels(list, max = 5) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const label = tagLabel(raw);
    const key = tagKey(label);
    if (!label || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= max) break;
  }
  return out;
}

function errorState(title, error, actionHtml = '') {
  return `<div class="tags-empty-state">${stateCard({
    icon: 'alert',
    title,
    message: error?.message || '暂时没有加载出来，请稍后再试。',
    actions: actionHtml || `<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新加载</button>`,
    compact: true,
  })}</div>`;
}

function resultSkeletonRows(count = 4) {
  return `<div class="result-skeletons" aria-hidden="true">${Array.from({ length: count }, () => '<div class="skeleton sk-result"></div>').join('')}</div>`;
}

/* ==========================================================================
   按标签找书
   ========================================================================== */

const TAG_DISCOVER_POINTS = `
  <span>${ic('tag')}标签由读者给书写下，所有人都能看见</span>
  <span>${ic('users')}同意票越多，标签排得越靠前</span>
  <span>${ic('search')}最多选 5 个标签一起找书</span>`;

export async function renderTags(root, route, ctx) {
  document.title = '按标签找书 · 墨舟';
  let selected = uniqLabels(route.tags, 5);
  let mode = route.mode === 'any' ? 'any' : 'all';
  let popular = undefined; // undefined = 加载中，null = 加载失败，[] = 成功但为空
  let requestSeq = 0;
  let lastSearchedKey = '';
  let lastMissingKeys = new Set();

  root.innerHTML = `<div class="view container">
    <header class="page-head">
      <span class="eyebrow">DISCOVER · 按标签找书</span>
      <h1>顺着标签，找到下一本书</h1>
      <p class="lead">标签由读者给书城里的书打下，再由其他读者投票。同意越多、反对越少，标签就越靠前；选几个词，看看书城里谁和你气味相投。</p>
    </header>
    <div class="tag-builder">
      <section class="panel" aria-labelledby="tag-builder-title">
        <h2 id="tag-builder-title">选出你想找的标签</h2>
        <p class="tag-add-hint tag-builder-hint">最多同时选 5 个。输入后按回车添加；每次改动都会立刻按新标签找书。</p>
        <div class="selected-tags" id="tag-selected" aria-live="polite"></div>
        <form class="tag-add-form" id="tag-add-form" autocomplete="off">
          <input class="input" id="tag-input" name="tag" type="text" maxlength="20" placeholder="输入一个标签，例如：凡人流" aria-label="输入要添加的标签">
          <button class="btn btn-dark" type="submit">${ic('plus')}添加</button>
        </form>
        <div class="tag-mode-row">
          <span class="tag-mode-label">多个标签的匹配方式</span>
          <div class="segmented" id="tag-mode" role="group" aria-label="标签匹配方式">
            <button type="button" class="seg-opt" data-tag-mode="all">同时包含全部</button>
            <button type="button" class="seg-opt" data-tag-mode="any">包含任意一个</button>
          </div>
        </div>
        <div class="tag-mode-row tag-action-row">
          <button type="button" class="btn btn-ghost btn-sm" id="tag-clear">${ic('x')}清空已选</button>
          <button type="button" class="btn btn-primary" id="tag-search-btn">${ic('search')}用这些标签找书</button>
        </div>
      </section>
      <aside class="panel" aria-labelledby="tag-popular-title">
        <h2 id="tag-popular-title">大家在用的标签</h2>
        <p class="tag-add-hint tag-builder-hint">按同意票数与覆盖书籍数排序。点一下加入左侧，再点一下取消。</p>
        <div class="tag-cloud-pop" id="tag-popular" aria-live="polite">
          <div class="skeleton sk-line w60"></div>
          <div class="skeleton sk-line"></div>
          <div class="skeleton sk-line w40"></div>
          <div class="skeleton sk-line"></div>
        </div>
      </aside>
    </div>
    <section class="tags-results home-section" id="tag-results" aria-live="polite" aria-label="标签找书结果"></section>
  </div>`;

  const selectedEl = root.querySelector('#tag-selected');
  const popularEl = root.querySelector('#tag-popular');
  const resultsEl = root.querySelector('#tag-results');
  const formEl = root.querySelector('#tag-add-form');
  const inputEl = root.querySelector('#tag-input');
  const modeEl = root.querySelector('#tag-mode');
  const clearEl = root.querySelector('#tag-clear');
  const searchEl = root.querySelector('#tag-search-btn');
  const keyOfSelection = () => `${mode}|${selected.map(tagKey).sort().join('|')}`;

  function syncUrl() {
    history.replaceState(null, '', makeHash('/tags', selected.length ? { tags: selected.join(','), mode: mode === 'any' ? 'any' : '' } : {}));
  }

  function syncTitle() {
    document.title = selected.length ? `按标签找书：${selected.join('、')} · 墨舟` : '按标签找书 · 墨舟';
  }

  function renderSelected() {
    selectedEl.innerHTML = selected.length
      ? selected.map((name) => `<span class="selected-tag">${esc(name)}<button type="button" data-remove-tag="${esc(name)}" aria-label="移除标签 ${esc(name)}">${ic('x')}</button></span>`).join('')
      : '<span class="selected-tags-empty">还没有选择标签。从右侧点选一个，或在上方输入一个词。</span>';
    searchEl.disabled = selected.length === 0;
    clearEl.disabled = selected.length === 0;
  }

  function renderMode() {
    modeEl.querySelectorAll('[data-tag-mode]').forEach((button) => {
      const active = button.dataset.tagMode === mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function renderPopular() {
    if (popular === undefined) {
      popularEl.innerHTML = '<div class="skeleton sk-line w60"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line w40"></div>';
      return;
    }
    if (popular === null) {
      popularEl.innerHTML = '<div class="tags-popular-empty">热门标签暂时没有加载出来，可以直接在上方输入标签；也可以稍后刷新页面。</div>';
      return;
    }
    if (!popular.length) {
      popularEl.innerHTML = '<div class="tags-popular-empty">还没有读者给书打标签。去书城挑一本读过的书，写下第一个标签吧。<div class="community-foot"><a class="link-more" href="#/">去书城打标签 ' + ic('arrow-right') + '</a></div></div>';
      return;
    }
    const selectedKeys = new Set(selected.map(tagKey));
    popularEl.innerHTML = popular.map((tag) => {
      const active = selectedKeys.has(tagKey(tag.name));
      return `<button type="button" class="tag-cloud-option ${active ? 'is-selected' : ''}" data-tag-option="${esc(tag.name)}" aria-pressed="${active ? 'true' : 'false'}">
        <span class="tag-cloud-main">${esc(tag.name)}</span>
        <span class="tag-cloud-meta"><strong>${formatCount(tag.agreeCount)}</strong> 同意 · ${formatCount(tag.bookCount)} 本书</span>
      </button>`;
    }).join('');
  }

  function renderResultsIdle() {
    resultsEl.innerHTML = `<div class="tags-empty-state">${stateCard({
      icon: 'tag',
      title: '先选一个标签',
      message: '从右侧的热门标签里点选，或者在上方输入一个词。最多选 5 个标签；选好后会自动按标签找书。也可以直接试试下面的建议。',
      features: ['只有一个标签时，会按同意票从高到低展示书籍', '标签由读者共创：给一本书打上它，再让其他读者投票', '未登录也可以查标签，登录后可以给标签投票'],
      compact: true,
    })}</div>`;
  }

  function renderResultsLoading() {
    resultsEl.innerHTML = `<div class="results-head"><div><h2>正在按标签查找…</h2><p class="results-count">${selected.map((name) => `#${esc(name)}`).join(' ')} · ${mode === 'all' ? '需要同时包含全部标签' : '包含任意一个即可'}</p></div></div>${resultSkeletonRows(4)}`;
  }

  function renderResultsError(error) {
    resultsEl.innerHTML = errorState('标签查书没有成功', error, `<button type="button" class="btn btn-primary" data-tag-retry>${ic('refresh')}重新查找</button><button type="button" class="btn btn-ghost" data-tag-clear-all>${ic('x')}清空已选</button>`);
  }

  function renderResults(data) {
    const books = Array.isArray(data.books) ? data.books.filter((book) => book && book.title) : [];
    const missing = Array.isArray(data.missing) ? data.missing.map(tagLabel).filter(Boolean) : [];
    lastMissingKeys = new Set(missing.map(tagKey));
    const dataTags = Array.isArray(data.tags) ? data.tags : [];
    const tagMap = new Map(dataTags.map((tag) => [tagKey(tag.name), tag]));
    const total = Number.isFinite(Number(data.total)) ? Number(data.total) : books.length;
    const heading = mode === 'all' ? '同时带着这些标签的书' : '带着任意一个标签的书';
    const summary = selected.map((name) => {
      const tag = tagMap.get(tagKey(name));
      return `<span class="summary-chip">#${esc(name)}${tag ? ` <b>${formatCount(tag.agreeCount)} 票同意</b>` : ' <b>未收录</b>'}</span>`;
    }).join('');
    let html = `<div class="results-head">
      <div>
        <h2>${esc(heading)}</h2>
        <p class="results-count">共 ${formatCount(total)} 本 · 按标签同意票从高到低排序${missing.length ? ` · 未收录：${missing.map(esc).join('、')}` : ''}</p>
      </div>
      <div class="tag-summary-chips">${summary}</div>
    </div>`;
    if (books.length) {
      html += `<div class="result-list">${books.map((book) => resultCard(book, { matchedTags: Array.isArray(book.matchedTags) ? book.matchedTags : [] })).join('')}</div>`;
      resultsEl.innerHTML = html;
      return;
    }
    let empty;
    if (missing.length && missing.length === selected.length) {
      empty = stateCard({
        icon: 'tag',
        title: '这些标签还没有被收录',
        message: '读者还没有在书城里使用这些标签。可以换一个更常见的标签，或回书城给书打上第一个标签。',
        actions: `<button type="button" class="btn btn-primary" data-tag-remove-missing>${ic('x')}移除未收录标签</button><a class="btn btn-ghost" href="#/">${ic('book')}去书城打标签</a>`,
        compact: true,
      });
    } else if (mode === 'all') {
      empty = stateCard({
        icon: 'tag',
        title: '没有同时满足这些标签的书',
        message: '可以少选一个标签，或把匹配方式改成“包含任意一个”。读者标签很细，放宽一点往往会有惊喜。',
        actions: `<button type="button" class="btn btn-primary" data-tag-use-mode="any">${ic('refresh')}改为任意一个</button><button type="button" class="btn btn-ghost" id="tag-empty-clear">${ic('x')}重新选择</button>`,
        compact: true,
      });
    } else {
      empty = stateCard({
        icon: 'tag',
        title: '这些标签下暂时还没有书',
        message: '标签存在，但还没有关联到书城的书。换一个标签，或者去书城给书打上这个标签。',
        actions: `<a class="btn btn-primary" href="#/">${ic('book')}去书城</a><button type="button" class="btn btn-ghost" data-tag-clear-all>${ic('x')}换个标签</button>`,
        compact: true,
      });
    }
    resultsEl.innerHTML = `${html}<div class="tags-empty-state">${empty}</div>`;
  }

  async function runSearch({ force = false } = {}) {
    const token = ++requestSeq;
    if (!selected.length) {
      lastSearchedKey = '';
      lastMissingKeys = new Set();
      renderResultsIdle();
      return;
    }
    const key = keyOfSelection();
    if (!force && key === lastSearchedKey) return;
    lastSearchedKey = '';
    resultsEl.setAttribute('aria-busy', 'true');
    renderResultsLoading();
    try {
      const data = await api(`/api/tags/search?tags=${encodeURIComponent(selected.join(','))}&mode=${mode}&limit=48`, { timeoutMs: 30000 });
      if (token !== requestSeq || !ctx.isCurrent()) return;
      lastSearchedKey = key;
      renderResults(data);
    } catch (error) {
      if (token !== requestSeq || !ctx.isCurrent()) return;
      lastSearchedKey = '';
      lastMissingKeys = new Set();
      renderResultsError(error);
    } finally {
      if (token === requestSeq && ctx.isCurrent()) resultsEl.setAttribute('aria-busy', 'false');
    }
  }

  function applySelection(next) {
    const clean = uniqLabels(next, 5);
    if (clean.length === selected.length && clean.every((item, index) => tagKey(item) === tagKey(selected[index]))) return;
    selected = clean;
    syncUrl();
    renderSelected();
    renderPopular();
    syncTitle();
    runSearch();
  }

  function addTag(raw) {
    const label = tagLabel(raw);
    if (!label) return false;
    if (Array.from(label).length > 20) {
      showToast('标签最多 20 个字。', 'error');
      return false;
    }
    const key = tagKey(label);
    if (selected.some((item) => tagKey(item) === key)) {
      showToast('这个标签已经选上了。', 'info');
      return false;
    }
    if (selected.length >= 5) {
      showToast('最多同时选择 5 个标签。', 'error');
      return false;
    }
    applySelection([...selected, label]);
    return true;
  }

  function setMode(next) {
    const value = next === 'any' ? 'any' : 'all';
    if (value === mode) {
      renderMode();
      return;
    }
    mode = value;
    syncUrl();
    renderMode();
    runSearch({ force: true });
  }

  // 事件委托
  formEl.addEventListener('submit', (event) => {
    event.preventDefault();
    if (addTag(inputEl.value)) inputEl.value = '';
    inputEl.focus();
  }, { signal: ctx.signal });

  selectedEl.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-remove-tag]') : null;
    if (!button) return;
    const key = tagKey(button.dataset.removeTag);
    applySelection(selected.filter((item) => tagKey(item) !== key));
  }, { signal: ctx.signal });

  popularEl.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-tag-option]') : null;
    if (!button) return;
    const label = tagLabel(button.dataset.tagOption);
    const key = tagKey(label);
    if (selected.some((item) => tagKey(item) === key)) applySelection(selected.filter((item) => tagKey(item) !== key));
    else addTag(label);
  }, { signal: ctx.signal });

  modeEl.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-tag-mode]') : null;
    if (button) setMode(button.dataset.tagMode);
  }, { signal: ctx.signal });

  clearEl.addEventListener('click', () => {
    inputEl.value = '';
    applySelection([]);
    inputEl.focus();
  }, { signal: ctx.signal });

  searchEl.addEventListener('click', () => runSearch({ force: true }), { signal: ctx.signal });

  resultsEl.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-tag-retry]')) {
      runSearch({ force: true });
      return;
    }
    if (target.closest('[data-tag-use-mode]')) {
      setMode('any');
      return;
    }
    if (target.closest('[data-tag-remove-missing]')) {
      applySelection(selected.filter((item) => !lastMissingKeys.has(tagKey(item))));
      return;
    }
    if (target.closest('#tag-empty-clear') || target.closest('[data-tag-clear-all]')) {
      inputEl.value = '';
      applySelection([]);
      inputEl.focus();
    }
  }, { signal: ctx.signal });

  // 首次渲染
  syncTitle();
  renderSelected();
  renderMode();
  renderPopular();
  if (selected.length) runSearch();
  else renderResultsIdle();

  try {
    const data = await api('/api/tags?limit=30');
    if (!ctx.isCurrent()) return;
    popular = Array.isArray(data.tags) ? data.tags : [];
  } catch {
    if (!ctx.isCurrent()) return;
    popular = null;
  }
  renderPopular();
}

/* ==========================================================================
   榜单：阅读总榜 + 标签榜
   ========================================================================== */

const TOTAL_FOOT = '总榜只统计在墨舟打开过官方免费章节的真实阅读：同一账号或同一匿名读者标识只计 1 位阅读人数，反复打开不会重复计数。搜索、查看详情和打开付费章节都不计入榜单。近 7 日阅读人数用于同分时的先后次序。';
const TAG_FOOT = '标签榜只展示带有该标签、且可以在墨舟阅读官方免费章节的书。排序先看同意票数；同意票相同时，反对票更少、阅读人数更多的书排前面。标签由读者创建并投票，给一本书打上你觉得准确的标签吧。';

function boardTabsHtml(type, activeTag) {
  const totalHref = makeHash('/rankings');
  const tagHref = makeHash('/rankings', { type: 'tag', tag: activeTag });
  return `<a class="board-tab ${type === 'total' ? 'is-active' : ''}" href="${esc(totalHref)}" role="tab" aria-selected="${type === 'total' ? 'true' : 'false'}">${ic('users')}阅读总榜</a>
    <a class="board-tab ${type === 'tag' ? 'is-active' : ''}" href="${esc(tagHref)}" role="tab" aria-selected="${type === 'tag' ? 'true' : 'false'}">${ic('tag')}标签榜</a>`;
}

function algorithmCard(type, algorithm, generatedAt) {
  const algo = algorithm && typeof algorithm === 'object' ? algorithm : {};
  const title = String(algo.title || (type === 'tag' ? '标签榜' : '阅读总榜'));
  const metric = String(algo.metric || (type === 'tag' ? '同意票数' : '去重阅读人数'));
  const rule = String(algo.rule || (type === 'tag' ? '按标签同意票数从高到低排序。' : '按去重后的阅读人数从高到低排序。'));
  const notes = String(algo.notes || '');
  const sideLabel = type === 'tag' ? '按所选标签的同意票排序' : '只统计官方免费章节的真实打开';
  return `<div class="algo-card">
    <span class="algo-icon">${ic(type === 'tag' ? 'tag' : 'users')}</span>
    <div class="algo-main">
      <div class="algo-kicker">榜单算法 · ${esc(title)}</div>
      <strong class="algo-metric">${esc(metric)}</strong>
      <div class="algo-body">
        <p>${esc(rule)}</p>
        <details class="algo-details">
          <summary>看排序与计数规则</summary>
          ${notes ? `<p>${esc(notes)}</p>` : ''}
          <p>${type === 'tag'
            ? '标签榜只展示所选标签下的可读书籍；同意票多的排在前面，同意票相同时比较反对票与阅读人数。'
            : '阅读人数按登录账号和匿名读者标识去重；同一本书被同一读者重复打开不会重复计数。榜单只统计可读书源。'}</p>
        </details>
      </div>
    </div>
    <div class="algo-side">${esc(sideLabel)}<br>${generatedAt ? `${esc(formatDate(generatedAt))} 更新` : '按真实行为更新'}</div>
  </div>`;
}

function rankingSkeleton(message) {
  return `<div class="results-head"><div><h2>${esc(message)}</h2><p class="results-count">榜单来自真实行为记录，稍等片刻。</p></div></div>${resultSkeletonRows(4)}`;
}

function rankRow(item, index, type) {
  const rank = Math.max(0, Number(item.rank) || index + 1);
  const href = bookHash(item.source, item.bookId);
  const meta = sourceMeta(item.source);
  const tags = (Array.isArray(item.tags) ? item.tags : [])
    .map((tag) => (typeof tag === 'string' ? tag : tag?.name))
    .filter((tag) => typeof tag === 'string' && tag.trim())
    .slice(0, 4);
  const stats = type === 'tag'
    ? `<div class="rank-main-stat">${formatCount(item.agreeCount || 0)}<small>票同意</small></div><div class="rank-sub-stat">${formatCount(item.disagreeCount || 0)} 票不同意 · ${formatCount(item.readers || 0)} 人在读</div>`
    : `<div class="rank-main-stat">${formatCount(item.readers || 0)}<small>人在读</small></div><div class="rank-sub-stat">近 7 日 ${formatCount(item.weekReaders || 0)} 人 · 打开 ${formatCount(item.opens || 0)} 次</div>`;
  return `<div class="rank-row rank-${rank >= 1 && rank <= 3 ? rank : 'x'}">
    <span class="rank-no">${String(rank).padStart(2, '0')}</span>
    <a class="rank-cover" href="${esc(href)}" aria-label="查看《${esc(item.title)}》">${coverHtml(item)}</a>
    <div class="rank-info">
      <div class="rank-title"><a href="${esc(href)}">${esc(item.title)}</a>${sourceTagHtml(item.source, meta.short)}</div>
      <div class="rank-meta">
        <span>${esc(item.author || '佚名')}</span>
        ${item.status ? `<span>${esc(item.status)}</span>` : ''}
        ${item.category ? `<span>${esc(item.category)}</span>` : ''}
      </div>
      ${tags.length ? `<div class="rank-tags">${tags.map((tag) => `<span class="mini-tag">${esc(tag)}</span>`).join('')}</div>` : ''}
    </div>
    <div class="rank-stats">${stats}</div>
  </div>`;
}

export async function renderRankings(root, route, ctx) {
  const type = route.type === 'tag' ? 'tag' : 'total';
  let activeTag = typeof route.tag === 'string' ? tagLabel(route.tag).slice(0, 40) : '';
  let popular; // undefined 加载中 / null 加载失败 / 数组
  let rankSeq = 0;
  let popularSeq = 0;

  root.innerHTML = `<div class="view container">
    <header class="page-head">
      <span class="eyebrow">RANKINGS · 两个榜单</span>
      <h1>好故事，用阅读和共识排座次</h1>
      <p class="lead">墨舟只做两个榜单：总榜看有多少人真的在读，标签榜看一个标签被多少读者认可。没有热搜、没有编辑权重，规则全部写在页面上。</p>
    </header>
    <div class="board-tabs" id="rank-tabs" role="tablist" aria-label="榜单类型"></div>
    <div id="rank-algo" aria-live="polite"></div>
    <div id="rank-selector-slot"></div>
    <div id="rank-list-slot" aria-live="polite" aria-busy="true"></div>
  </div>`;

  const tabsEl = root.querySelector('#rank-tabs');
  const algoEl = root.querySelector('#rank-algo');
  const selectorEl = root.querySelector('#rank-selector-slot');
  const listEl = root.querySelector('#rank-list-slot');

  function syncTitle() {
    if (type === 'total') document.title = '阅读总榜 · 墨舟';
    else document.title = activeTag ? `“${activeTag}”标签榜 · 墨舟` : '标签榜 · 墨舟';
  }

  function renderTabs() {
    tabsEl.innerHTML = boardTabsHtml(type, activeTag);
  }

  function renderSelector() {
    if (type !== 'tag') {
      selectorEl.innerHTML = '';
      return;
    }
    const list = Array.isArray(popular) ? popular : [];
    const activeKnown = activeTag && list.some((tag) => tag.name === activeTag);
    const options = [];
    if (activeTag && !activeKnown) {
      options.push(`<button type="button" class="tag-option is-active" data-rank-tag="${esc(activeTag)}" aria-pressed="true">${esc(activeTag)}<span>当前</span></button>`);
    }
    for (const tag of list) {
      const active = tag.name === activeTag;
      options.push(`<button type="button" class="tag-option ${active ? 'is-active' : ''}" data-rank-tag="${esc(tag.name)}" aria-pressed="${active ? 'true' : 'false'}">${esc(tag.name)}<span>${formatCount(tag.agreeCount)}</span></button>`);
    }
    selectorEl.innerHTML = `<div class="tag-selector" aria-label="选择标签榜的标签">
      <span class="tag-selector-label">选择标签</span>
      ${options.length ? options.join('') : `<span class="tag-add-hint">${popular === undefined ? '正在加载热门标签…' : popular === null ? '热门标签暂时没有加载出来' : '还没有已收录的标签'}</span>`}
    </div>`;
  }

  function renderError(title, error) {
    algoEl.innerHTML = '';
    listEl.innerHTML = errorState(title, error);
  }

  async function loadRanking() {
    const token = ++rankSeq;
    if (type === 'tag' && !activeTag) return;
    algoEl.innerHTML = '';
    listEl.setAttribute('aria-busy', 'true');
    listEl.innerHTML = rankingSkeleton(type === 'tag' ? `正在统计“${activeTag}”的标签榜…` : '正在统计阅读总榜…');
    try {
      const payload = type === 'tag'
        ? await api(`/api/rankings/tag?tag=${encodeURIComponent(activeTag)}&limit=50`)
        : await api('/api/rankings/total?limit=50');
      if (token !== rankSeq || !ctx.isCurrent()) return;
      syncTitle();
      algoEl.innerHTML = algorithmCard(type, payload.algorithm, payload.generatedAt);
      const items = Array.isArray(payload.items) ? payload.items.filter((item) => item && item.title && item.source) : [];
      let html = '';
      if (type === 'total') {
        html += `<div class="results-head"><div><h2>阅读总榜</h2><p class="results-count">按去重阅读人数排序 · 共 ${formatCount(items.length)} 本在榜</p></div></div>`;
        if (!items.length) {
          html += `<div class="tags-empty-state">${stateCard({
            icon: 'users',
            title: '总榜还空着，等你翻开第一本',
            message: '总榜只统计真正打开过官方免费章节的阅读。去书城挑一本，开始读第一章，这里就会出现第一本上榜的书。',
            actions: `<a class="btn btn-primary" href="#/">${ic('book')}去书城逛逛</a><a class="btn btn-ghost" href="#/tags">${ic('tag')}按标签找书</a>`,
            compact: true,
            className: 'rank-empty',
          })}</div>`;
        }
      } else {
        const tagInfo = payload.tag && typeof payload.tag === 'object' ? payload.tag : null;
        html += `<div class="results-head"><div><h2>“${esc(activeTag)}”标签榜</h2><p class="results-count">${tagInfo ? `共 ${formatCount(tagInfo.bookCount || 0)} 本书带有这个标签 · ` : ''}按同意票从高到低排序</p></div></div>`;
        if (!items.length) {
          const known = Boolean(tagInfo);
          html += `<div class="tags-empty-state">${stateCard({
            icon: 'tag',
            title: known ? '这个标签下暂时还没有可上榜的书' : `还没有“${activeTag}”这个标签`,
            message: known
              ? '标签已经存在，但还没有关联到可读书籍。换一个标签看看，或者去书城给其他书打上它。'
              : '可能是名称不完全一致，或者还没有读者使用它。试试上方的其他标签，也可以回书城给书打上这个标签。',
            actions: `<a class="btn btn-primary" href="#/">${ic('book')}去书城逛逛</a><button type="button" class="btn btn-ghost" data-rank-scroll-tags>${ic('tag')}换个标签</button>`,
            compact: true,
            className: 'rank-empty',
          })}</div>`;
        }
      }
      if (items.length) html += `<div class="ranking-list">${items.map((item, index) => rankRow(item, index, type)).join('')}</div>`;
      html += `<div class="ranking-foot">${ic('info')}<div>${type === 'tag' ? TAG_FOOT : TOTAL_FOOT}</div></div>`;
      listEl.innerHTML = html;
    } catch (error) {
      if (token !== rankSeq || !ctx.isCurrent()) return;
      renderError(type === 'tag' ? '标签榜暂时没有加载出来' : '阅读总榜暂时没有加载出来', error);
    } finally {
      if (token === rankSeq && ctx.isCurrent()) listEl.setAttribute('aria-busy', 'false');
    }
  }

  async function fetchPopular() {
    const data = await api('/api/tags?limit=20');
    return Array.isArray(data.tags) ? data.tags : [];
  }

  function setActiveTag(name) {
    const label = tagLabel(name);
    if (!label || label === activeTag) return;
    activeTag = label;
    history.replaceState(null, '', makeHash('/rankings', { type: 'tag', tag: activeTag }));
    syncTitle();
    renderTabs();
    renderSelector();
    loadRanking();
  }

  // 事件委托
  root.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const tagButton = target.closest('[data-rank-tag]');
    if (tagButton) {
      setActiveTag(tagButton.dataset.rankTag);
      return;
    }
    if (target.closest('[data-rank-scroll-tags]')) {
      selectorEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const first = selectorEl.querySelector('.tag-option:not(.is-active)');
      if (first) first.focus({ preventScroll: true });
    }
  }, { signal: ctx.signal });

  syncTitle();
  renderTabs();
  renderSelector();

  if (type === 'tag' && !activeTag) {
    listEl.innerHTML = rankingSkeleton('正在看看大家最近在用什么标签…');
    let tags;
    try {
      tags = await fetchPopular();
    } catch (error) {
      if (!ctx.isCurrent()) return;
      popular = null;
      renderSelector();
      renderError('标签榜暂时没有加载出来', error);
      return;
    }
    if (!ctx.isCurrent()) return;
    popular = tags;
    if (!activeTag && popular.length) {
      activeTag = popular[0].name;
      history.replaceState(null, '', makeHash('/rankings', { type: 'tag', tag: activeTag }));
    }
    syncTitle();
    renderTabs();
    renderSelector();
    if (activeTag) {
      loadRanking();
    } else {
      listEl.setAttribute('aria-busy', 'false');
      listEl.innerHTML = `<div class="tags-empty-state">${stateCard({
        icon: 'tag',
        title: '标签榜还在等第一个标签',
        message: '还没有读者给书城里的书打标签。去书城打开一本书，写下你最先想到的那个词，标签榜就会从这里开始生长。',
        actions: `<a class="btn btn-primary" href="#/">${ic('book')}去书城打标签</a><a class="btn btn-ghost" href="#/tags">${ic('search')}按标签找书</a>`,
        compact: true,
        className: 'rank-empty',
      })}</div>`;
    }
    return;
  }

  loadRanking();

  if (type === 'tag') {
    const token = ++popularSeq;
    try {
      const tags = await fetchPopular();
      if (token !== popularSeq || !ctx.isCurrent()) return;
      popular = tags;
      renderSelector();
    } catch {
      if (token !== popularSeq || !ctx.isCurrent()) return;
      popular = null;
      renderSelector();
    }
  }
}

/* ==========================================================================
   媒体中心（预留）
   ========================================================================== */

const MEDIA_KIND = {
  video: { label: '视频', icon: 'video' },
  audio: { label: '音频', icon: 'audio' },
  live: { label: '直播', icon: 'live' },
};

const MEDIA_PALETTES = [
  ['#3c1e17', '#9b4c32'],
  ['#163532', '#3d7a74'],
  ['#3c3020', '#98733e'],
  ['#232045', '#5b5096'],
  ['#2d223a', '#75528f'],
  ['#1d2f3f', '#457391'],
];

const MEDIA_VISUALS = {
  trailers: ['#3c1e17', '#9b4c32'],
  audio: ['#163532', '#3d7a74'],
  shorts: ['#3c3020', '#98733e'],
  live: ['#232045', '#5b5096'],
};

function mediaCard(slot, index) {
  const kind = MEDIA_KIND[slot.kind] || MEDIA_KIND.video;
  const palette = MEDIA_VISUALS[slot.id] || MEDIA_PALETTES[index % MEDIA_PALETTES.length];
  const formats = Array.isArray(slot.plannedFormats) ? slot.plannedFormats.filter((item) => typeof item === 'string' && item.trim()) : [];
  return `<article class="media-card">
    <div class="media-visual" style="--slot-a:${palette[0]};--slot-b:${palette[1]}" aria-hidden="true">
      <span class="media-slot-badge">RESERVED · 预留位 ${String(index + 1).padStart(2, '0')}</span>
      ${ic(kind.icon)}
      <span class="media-reserved-tag">${ic('lock')}筹备中</span>
    </div>
    <div class="media-body">
      <div class="media-kind">${esc(kind.label)} · 频道预留</div>
      <h2>${esc(slot.title || kind.label)}</h2>
      <div class="media-sub">${esc(slot.subtitle || '')}</div>
      <p>${esc(slot.description || '')}</p>
      ${formats.length ? `<div class="media-formats">${formats.map((item) => `<span>${esc(item)}</span>`).join('')}</div>` : ''}
    </div>
  </article>`;
}

function mediaMarkup(data) {
  const slots = Array.isArray(data.slots) ? data.slots.filter((slot) => slot && typeof slot === 'object') : [];
  const notice = typeof data.notice === 'string' && data.notice.trim() ? data.notice.trim() : '媒体频道目前只预留展示位与数据结构，不提供上传、播放或直播功能。';
  return `<div class="notice">${ic('info')}<div>${esc(notice)}</div></div>
    ${slots.length
      ? `<div class="media-grid">${slots.map((slot, index) => mediaCard(slot, index)).join('')}</div>`
      : `<div class="tags-empty-state">${stateCard({ icon: 'play', title: '媒体频道正在筹备', message: '这里会展示预告片、有声书、短视频和直播回放；目前还没有配置任何预留频道。', compact: true })}</div>`}
    <div class="info-tiles">
      <div class="info-tile">${ic('video')}<div><h3>内容流接入</h3><p>视频预告、作者访谈、有声试听、竖屏解说和直播回放会共用同一套内容模型，用 kind、status 与播放来源区分，后续可直接接入。</p></div></div>
      <div class="info-tile">${ic('audio')}<div><h3>播放与分发</h3><p>计划支持 MP4 / WebM 与 HLS 播放、MP3 / M4A 音频流，以及直播回放；播放器和分发链路会在内容与版权就绪后上线。</p></div></div>
      <div class="info-tile">${ic('lock')}<div><h3>内容与版权</h3><p>媒体中心只会接入有明确授权的内容。当前版本不提供上传入口，也不会抓取或转存任何流媒体内容。</p></div></div>
    </div>
    <div class="media-footnote">${ic('info')}<div>这是一个预留频道：版式、导航和接口已经就位，等到有授权的流媒体内容时，不需要改动现有书城结构就能在这里开放。</div></div>`;
}

export async function renderMedia(root, route, ctx) {
  document.title = '媒体中心 · 墨舟';
  const head = `<header class="page-head">
    <span class="eyebrow">MEDIA · 流媒体预留频道</span>
    <h1>视频、音频与直播，<br>先把位置留好</h1>
    <p class="lead">故事不止文字。预告片、作者访谈、有声书、短视频解说和直播回放——媒体中心的展示位与数据结构已经预留，后续会在这里接入有授权的内容。</p>
  </header>`;
  root.innerHTML = `<div class="view container">${head}<div class="result-skeletons" aria-hidden="true"><div class="skeleton sk-result"></div><div class="skeleton sk-result"></div><div class="skeleton sk-result"></div></div></div>`;
  let data;
  try {
    data = await api('/api/media');
  } catch (error) {
    if (!ctx.isCurrent()) return;
    root.innerHTML = `<div class="view container">${head}<div class="tags-empty-state">${stateCard({
      icon: 'alert',
      title: '媒体中心暂时没有加载出来',
      message: error?.message || '请稍后再试。',
      actions: `<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新加载</button>`,
      compact: true,
    })}</div></div>`;
    return;
  }
  if (!ctx.isCurrent()) return;
  root.innerHTML = `<div class="view container">${head}${mediaMarkup(data)}</div>`;
}
