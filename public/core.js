/* ==========================================================================
   墨舟 · 核心模块
   共享：状态、API、阅读设置、通用 UI（图标/封面/提示/对话框）与账号弹窗
   ========================================================================== */

export const SOURCES = [
  { id: 'fanqie', name: '番茄小说', short: '番茄', color: '#e8653d', readable: true, home: true },
  { id: 'qidian', name: '起点中文网', short: '起点', color: '#c5463a', readable: true, home: true },
  { id: 'zongheng', name: '纵横中文网', short: '纵横', color: '#3b6fd4', readable: false, home: false },
  { id: 'jinjiang', name: '晋江文学城', short: '晋江', color: '#2b9270', readable: false, home: false },
  { id: 'local', name: '本地导入', short: '本地', color: '#a98448', readable: true, home: false },
];
export const SOURCE_MAP = Object.fromEntries(SOURCES.map((item) => [item.id, item]));
export const EXTERNAL_SOURCES = ['fanqie', 'qidian', 'zongheng', 'jinjiang'];
export const HOME_SOURCES = ['fanqie', 'qidian'];

export const HOT_SEARCHES = ['凡人修仙传', '诡秘之主', '十日终焉', '庆余年', '剑来', '大奉打更人', '道诡异仙', '宿命之环'];
export const QUICK_TAG_SUGGESTIONS = ['凡人流', '慢热', '群像', '悬疑', '无限流', '古典仙侠'];

export const THEMES = [
  { id: 'paper', name: '纸白', color: '#f4efe4' },
  { id: 'sepia', name: '羊皮', color: '#e9dcc2' },
  { id: 'green', name: '护眼', color: '#d9e2d4' },
  { id: 'dark', name: '夜间', color: '#151719' },
];
export const LINE_HEIGHTS = [
  { id: 'compact', name: '紧凑', value: 1.65 },
  { id: 'normal', name: '标准', value: 1.9 },
  { id: 'loose', name: '宽松', value: 2.15 },
];
export const FONT_FAMILIES = [
  { id: 'serif', name: '宋体' },
  { id: 'sans', name: '黑体' },
];
export const READER_WIDTHS = [
  { id: 'narrow', name: '窄', value: 640 },
  { id: 'normal', name: '标准', value: 760 },
  { id: 'wide', name: '宽', value: 880 },
];
export const DEFAULT_SETTINGS = Object.freeze({ theme: 'paper', fontSize: 20, lineHeight: 'normal', fontFamily: 'serif', width: 'normal' });

const SETTINGS_KEY = 'mozhou.settings.v2';

export const state = {
  user: null,
  cloud: null,
  settings: loadLocalSettings(),
  bookCache: new Map(),
};

/* ---------- 基础工具 ---------- */
export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function ic(name, extra = '') {
  return `<svg class="icon ${extra}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function sourceMeta(id) {
  return SOURCE_MAP[id] || { id: String(id || 'unknown'), name: '其他书源', short: '书源', color: '#8a7a6c', readable: false };
}

export function sourceClass(id) {
  return SOURCE_MAP[id] ? `src-${id}` : 'src-all';
}

export function sourceTagHtml(id, label) {
  const meta = sourceMeta(id);
  return `<span class="source-tag ${sourceClass(id)}"><i class="source-dot"></i>${esc(label || meta.name)}</span>`;
}

export function formatCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return '0';
  if (number >= 100000000) return `${(number / 100000000).toFixed(number % 100000000 === 0 ? 0 : 1)}亿`;
  if (number >= 10000) return `${(number / 10000).toFixed(number % 10000 === 0 ? 0 : 1)}万`;
  return String(Math.round(number));
}

export function formatBytes(value) {
  const number = Number(value) || 0;
  if (number >= 1024 * 1024) return `${(number / 1024 / 1024).toFixed(1)} MB`;
  if (number >= 1024) return `${(number / 1024).toFixed(0)} KB`;
  return `${number} B`;
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function safeCover(url) {
  if (typeof url !== 'string' || !url) return '';
  const trimmed = url.trim();
  if (trimmed.startsWith('/api/image?')) return trimmed;
  return '';
}

export function safeExternal(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
  } catch { /* ignore invalid URLs */ }
  return '';
}

export function coverHtml(book, { size = '', flag = null, className = '' } = {}) {
  const title = String(book?.title || '未命名');
  const glyphSource = Array.from(title.replace(/[\s《》「」『』【】（）()·:：,，.。!！?？\-—_]/g, ''));
  const glyph = glyphSource[0] || '书';
  const src = safeCover(book?.cover);
  return `<div class="cover ${size} ${className}">${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-cover>` : ''}<span class="cover-fallback" aria-hidden="true"><span class="cover-glyph">${esc(glyph)}</span><span class="cover-title">${esc(title)}</span></span>${flag ? `<span class="book-flag ${flag.cls || ''}">${esc(flag.text)}</span>` : ''}</div>`;
}

export function bookFlag(book) {
  const source = book?.source;
  if (source === 'local') return { text: '本地', cls: '' };
  const meta = sourceMeta(source);
  if (!meta.readable || book?.readable === false) return { text: '资料', cls: '' };
  return { text: '免费', cls: 'is-free' };
}

export function bookHash(source, bookId) {
  return `#/book/${encodeURIComponent(String(source))}/${encodeURIComponent(String(bookId))}`;
}

export function chapterHash(source, bookId, chapterId) {
  return `#/read/${encodeURIComponent(String(source))}/${encodeURIComponent(String(bookId))}/${encodeURIComponent(String(chapterId))}`;
}

export function makeHash(path, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
  }
  const text = query.toString();
  return `#${path}${text ? `?${text}` : ''}`;
}

export function isExternalReadable(source, book) {
  return Boolean(SOURCE_MAP[source]?.readable) && book?.readable !== false;
}

export function progressPercent(item) {
  const position = Math.max(0, Number(item?.position) || 0);
  const total = Math.max(0, Number(item?.totalChapters) || 0);
  if (!total) return position > 0 ? 1 : 0;
  return Math.max(0, Math.min(100, Math.round((position / total) * 100)));
}

/* ---------- API ---------- */
export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK', extra = {} } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.extra = extra && typeof extra === 'object' ? extra : {};
  }
}

export async function api(path, { method = 'GET', body, rawBody, headers = {}, timeoutMs = 28000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const init = { method, credentials: 'same-origin', signal: controller.signal, headers: { Accept: 'application/json', ...headers } };
  try {
    if (rawBody !== undefined) {
      init.body = rawBody;
    } else if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await fetch(path, init);
    let data = null;
    const text = await response.text();
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (!response.ok) {
      const error = data && typeof data === 'object' ? data : {};
      const fallback = response.status === 401 ? '请先登录后再继续。'
        : response.status === 404 ? '没有找到这项内容。'
        : response.status === 403 ? '当前无法访问这项内容。'
        : '服务暂时没有响应，请稍后再试。';
      throw new ApiError(error.message || fallback, { status: response.status, code: error.code || `HTTP_${response.status}`, extra: error });
    }
    if (data === null) throw new ApiError('服务返回了无法识别的内容，请稍后再试。', { status: response.status, code: 'BAD_RESPONSE' });
    return data;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === 'AbortError') throw new ApiError('请求超时了，请检查网络后再试。', { code: 'TIMEOUT' });
    throw new ApiError('连不上墨舟服务，请检查网络后再试。', { code: 'NETWORK' });
  } finally {
    clearTimeout(timer);
  }
}

/* ---------- 阅读设置（本机 + 云端） ---------- */
export function normalizeSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const theme = THEMES.some((item) => item.id === input.theme) ? input.theme : DEFAULT_SETTINGS.theme;
  const lineHeight = LINE_HEIGHTS.some((item) => item.id === input.lineHeight) ? input.lineHeight : DEFAULT_SETTINGS.lineHeight;
  const fontFamily = FONT_FAMILIES.some((item) => item.id === input.fontFamily) ? input.fontFamily : DEFAULT_SETTINGS.fontFamily;
  const width = READER_WIDTHS.some((item) => item.id === input.width) ? input.width : DEFAULT_SETTINGS.width;
  let fontSize = Number(input.fontSize);
  if (!Number.isFinite(fontSize)) fontSize = DEFAULT_SETTINGS.fontSize;
  fontSize = Math.min(30, Math.max(16, Math.round(fontSize)));
  return { theme, fontSize, lineHeight, fontFamily, width };
}

export function loadLocalSettings() {
  try {
    const text = localStorage.getItem(SETTINGS_KEY);
    return text ? normalizeSettings(JSON.parse(text)) : { ...DEFAULT_SETTINGS };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveLocalSettings(settings = state.settings) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(normalizeSettings(settings))); } catch { /* storage unavailable */ }
}

let settingsTimer = 0;
let pendingSettings = null;

export function updateSettings(patch, { sync = true } = {}) {
  state.settings = normalizeSettings({ ...state.settings, ...patch });
  saveLocalSettings();
  if (sync && state.user) {
    pendingSettings = state.settings;
    const userId = state.user.id;
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(async () => {
      const snapshot = pendingSettings;
      pendingSettings = null;
      if (!state.user || state.user.id !== userId || !snapshot) return;
      try {
        const result = await api('/api/me/settings', { method: 'PUT', body: { settings: snapshot } });
        if (result?.settings) {
          state.settings = normalizeSettings(result.settings);
          saveLocalSettings();
        }
        if (state.cloud) state.cloud.settings = state.settings;
      } catch (error) {
        if (error.status !== 401) showToast('设置已保存在本机，云端同步失败了。', 'error');
      }
    }, 600);
  }
  return state.settings;
}

export function cancelPendingSettingsSave() {
  clearTimeout(settingsTimer);
  settingsTimer = 0;
  pendingSettings = null;
}

export async function refreshCloud({ applySettings = true } = {}) {
  if (!state.user) {
    state.cloud = null;
    return null;
  }
  const data = await api('/api/me/sync');
  state.cloud = data;
  if (applySettings && data?.settings) {
    state.settings = normalizeSettings(data.settings);
    saveLocalSettings();
  }
  return data;
}

/* ---------- Toast / 确认框 ---------- */
export function showToast(message, type = 'info', duration = 3200) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info';
  toast.innerHTML = `${ic(iconName)}<span>${esc(message)}</span>`;
  while (root.children.length >= 4) root.firstElementChild?.remove();
  root.append(toast);
  const remove = () => {
    toast.classList.add('is-leaving');
    setTimeout(() => toast.remove(), 240);
  };
  setTimeout(remove, duration);
}

export function confirmDialog({ title = '请确认', message = '', confirmText = '确认', cancelText = '取消', danger = false } = {}) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal confirm-modal';
    dialog.innerHTML = `<div class="confirm-inner"><h2>${esc(title)}</h2><p>${esc(message)}</p><div class="confirm-actions"><button type="button" class="btn btn-ghost btn-sm" data-confirm="cancel">${esc(cancelText)}</button><button type="button" class="btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm="ok">${esc(confirmText)}</button></div></div>`;
    document.getElementById('modal-root')?.append(dialog);
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
      if (dialog.open) dialog.close();
      dialog.remove();
    };
    dialog.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-confirm]') : null;
      if (button) finish(button.dataset.confirm === 'ok');
      else if (event.target === dialog) finish(false);
    });
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
    dialog.showModal();
  });
}

export function stateCard({ icon = 'book', title = '', message = '', actions = '', features = [], compact = false, className = '' } = {}) {
  return `<section class="state-card ${compact ? 'compact' : ''} ${className}">
    <span class="state-icon">${ic(icon)}</span>
    <h2>${esc(title)}</h2>
    ${message ? `<p>${esc(message)}</p>` : ''}
    ${features.length ? `<div class="feature-list">${features.map((item) => `<span>${ic('check')}${esc(item)}</span>`).join('')}</div>` : ''}
    ${actions ? `<div class="state-actions">${actions}</div>` : ''}
  </section>`;
}

export function pageErrorState(error, { title = '页面没有加载出来', retry = true } = {}) {
  const message = error?.message || '服务暂时没有响应，请稍后再试。';
  const actions = `${retry ? `<button type="button" class="btn btn-primary" data-action="retry-route">${ic('refresh')}重新加载</button>` : ''}<a class="btn btn-ghost" href="#/">返回书城</a>`;
  return `<div class="view container">
    <div class="page-head"><span class="eyebrow">出了点小状况</span></div>
    ${stateCard({ icon: 'alert', title, message, actions })}
  </div>`;
}

/* ---------- 账号弹窗 ---------- */
let authHooks = {};
let authDialogOpen = false;

export function setAuthHooks(hooks = {}) {
  authHooks = { ...authHooks, ...hooks };
}

export function openAuthDialog(mode = 'login') {
  if (authDialogOpen && document.querySelector('dialog.auth-modal[open]')) return;
  document.querySelectorAll('dialog.auth-modal').forEach((item) => item.remove());
  const dialog = document.createElement('dialog');
  dialog.className = 'modal auth-modal';
  dialog.setAttribute('aria-labelledby', 'auth-title');
  dialog.innerHTML = `
    <div class="modal-inner">
      <div class="modal-head">
        <div>
          <span class="eyebrow">墨舟账号</span>
          <h2 id="auth-title">登录云端书架</h2>
          <p id="auth-sub">书架、阅读进度和设置保存在云端，手机与电脑都能接着读。</p>
        </div>
        <button type="button" class="modal-close" data-auth-close aria-label="关闭">${ic('x')}</button>
      </div>
      <div class="auth-tabs" role="tablist" aria-label="登录或注册">
        <button type="button" class="auth-tab" role="tab" data-auth-mode="login">登录</button>
        <button type="button" class="auth-tab" role="tab" data-auth-mode="register">注册</button>
      </div>
      <form class="auth-form" id="auth-form" novalidate>
        <div class="field">
          <label for="auth-email">邮箱</label>
          <input class="input" id="auth-email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="name@example.com" maxlength="120" required>
        </div>
        <div class="field field-name">
          <label for="auth-name">昵称（选填）</label>
          <input class="input" id="auth-name" name="name" type="text" autocomplete="nickname" placeholder="其他读者看到的名字" maxlength="24">
        </div>
        <div class="field">
          <label for="auth-password">密码</label>
          <input class="input" id="auth-password" name="password" type="password" autocomplete="current-password" placeholder="至少 8 位" maxlength="128" required>
        </div>
        <p class="auth-hint" id="auth-hint"></p>
        <p class="auth-error" id="auth-error" role="alert" hidden></p>
        <button class="btn btn-primary btn-block" id="auth-submit" type="submit">登录</button>
      </form>
      <p class="auth-note">测试版使用邮箱 + 密码登录，密码经 scrypt 加盐后保存，不会以明文存储。登录即表示你同意只把墨舟用于个人阅读，并尊重书源平台与作者的版权。</p>
    </div>`;
  document.getElementById('modal-root').append(dialog);
  authDialogOpen = true;

  const form = dialog.querySelector('#auth-form');
  const title = dialog.querySelector('#auth-title');
  const sub = dialog.querySelector('#auth-sub');
  const hint = dialog.querySelector('#auth-hint');
  const errorBox = dialog.querySelector('#auth-error');
  const submit = dialog.querySelector('#auth-submit');
  const emailInput = dialog.querySelector('#auth-email');
  const nameInput = dialog.querySelector('#auth-name');
  const passwordInput = dialog.querySelector('#auth-password');
  let currentMode = mode === 'register' ? 'register' : 'login';
  let busy = false;

  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.hidden = false;
  };
  const clearError = () => { errorBox.hidden = true; errorBox.textContent = ''; };

  const applyMode = (nextMode) => {
    currentMode = nextMode === 'register' ? 'register' : 'login';
    const isRegister = currentMode === 'register';
    dialog.querySelectorAll('[data-auth-mode]').forEach((button) => {
      const active = button.dataset.authMode === currentMode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    form.classList.toggle('hide-name', !isRegister);
    nameInput.disabled = !isRegister;
    title.textContent = isRegister ? '创建墨舟账号' : '登录云端书架';
    sub.textContent = isRegister ? '一个账号，把你的书架、阅读进度和阅读设置随身带着走。' : '书架、阅读进度和设置保存在云端，手机与电脑都能接着读。';
    hint.textContent = isRegister ? '注册后会自动登录，并立即获得属于你的云端书架与社区标签资格。' : '还没有账号？切换到「注册」，用邮箱创建一个，只需几秒。';
    submit.textContent = isRegister ? '注册并开始阅读' : '登录';
    passwordInput.autocomplete = isRegister ? 'new-password' : 'current-password';
    passwordInput.placeholder = isRegister ? '至少 8 位，建议字母和数字混合' : '输入密码';
    clearError();
  };

  dialog.querySelectorAll('[data-auth-mode]').forEach((button) => {
    button.addEventListener('click', () => applyMode(button.dataset.authMode));
  });
  dialog.querySelector('[data-auth-close]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => {
    authDialogOpen = false;
    dialog.remove();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError();
    const email = emailInput.value.trim();
    const name = nameInput.value.trim();
    const password = passwordInput.value;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showError('请输入有效的邮箱地址。');
      emailInput.focus();
      return;
    }
    if (currentMode === 'register' && password.length < 8) {
      showError('密码至少需要 8 位，建议字母和数字混合。');
      passwordInput.focus();
      return;
    }
    if (currentMode === 'login' && !password) {
      showError('请输入密码。');
      passwordInput.focus();
      return;
    }
    busy = true;
    submit.disabled = true;
    const originalLabel = submit.textContent;
    submit.textContent = currentMode === 'register' ? '正在创建账号…' : '正在登录…';
    try {
      const payload = { email, password };
      if (currentMode === 'register' && name) payload.name = name;
      const data = await api(currentMode === 'register' ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: payload });
      state.user = data.user;
      try {
        await refreshCloud();
      } catch (error) {
        state.cloud = null;
        if (error.status === 401) state.user = null;
      }
      if (!state.user) throw new ApiError('登录状态没有保持住，请再试一次。', { code: 'AUTH_LOST' });
      dialog.close();
      showToast(currentMode === 'register' ? '账号已创建，云端书架准备好了。' : '欢迎回来，云端书架已同步。', 'success');
      if (typeof authHooks.onAuthenticated === 'function') authHooks.onAuthenticated({ mode: currentMode });
    } catch (error) {
      showError(error?.message || '操作没有成功，请稍后再试。');
      busy = false;
      submit.disabled = false;
      submit.textContent = originalLabel;
    }
  });

  applyMode(currentMode);
  dialog.showModal();
  setTimeout(() => emailInput.focus(), 40);
}
