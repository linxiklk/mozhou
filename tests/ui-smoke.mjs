#!/usr/bin/env node
/**
 * 墨舟 front-end smoke test.
 *
 * Uses a locally installed Chrome/Edge through the DevTools protocol; no npm
 * dependencies are required. Start the app first, then run:
 *
 *   node tests/ui-smoke.mjs
 *
 * Set BASE_URL to test another address and CHROME_PATH to pick a browser.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:4399').replace(/\/+$/, '');
const DEBUG_PORT = Number(process.env.CHROME_DEBUG_PORT) || 9334;
const SHOTS_DIR = path.join(ROOT, 'tests', 'screenshots');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);
const CHROME_PATH = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
if (!CHROME_PATH) {
  console.error('找不到 Chrome 或 Edge。请设置 CHROME_PATH 后重试。');
  process.exit(2);
}

const PAID_CHAPTER = {
  source: 'qidian',
  bookId: '1037224403',
  chapterId: '912648503',
};
const FANQIE_SAMPLE = {
  source: 'fanqie',
  bookId: '7143038691944959011',
  chapterId: '7173216089122439711',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function imageProxyFailure(entry) {
  try {
    return entry.status >= 400 && new URL(entry.url).pathname === '/api/image';
  } catch {
    return false;
  }
}

function expectedPaymentFailure(entry) {
  try {
    const url = new URL(entry.url);
    return (
      entry.status === 403 &&
      url.pathname === `/api/chapter/${PAID_CHAPTER.source}/${PAID_CHAPTER.bookId}/${PAID_CHAPTER.chapterId}`
    );
  } catch {
    return false;
  }
}

class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.runtimeErrors = [];
    this.consoleErrors = [];
    this.httpErrors = [];
    this.networkFailures = [];
    this.requests = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')));
      ws.addEventListener('message', (event) => this.handleMessage(event.data));
      ws.addEventListener('close', () => {
        for (const pending of this.pending.values()) {
          pending.reject(new Error('Chrome DevTools 连接已关闭'));
        }
        this.pending.clear();
      });
    });
  }

  handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(`${pending.method}: ${message.error.message}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method) {
      this.handleEvent(message.method, message.params || {});
    }
  }

  handleEvent(method, params) {
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails || {};
      const description =
        details.exception?.description || details.exception?.value || details.text || '未知异常';
      this.runtimeErrors.push(String(description));
      return;
    }
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      const text = (params.args || [])
        .map((arg) => arg.value ?? arg.description ?? arg.type)
        .join(' ');
      this.consoleErrors.push(text);
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      this.requests.set(params.requestId, {
        url: params.request?.url || '',
        type: params.type || '',
      });
      return;
    }
    if (method === 'Network.responseReceived') {
      const response = params.response || {};
      if (response.status >= 400) {
        this.httpErrors.push({
          status: response.status,
          url: response.url || this.requests.get(params.requestId)?.url || '',
        });
      }
      return;
    }
    if (method === 'Network.loadingFailed') {
      const request = this.requests.get(params.requestId);
      if (!request) return;
      if (request.type === 'Fetch' || request.type === 'XHR') {
        this.networkFailures.push(`${params.errorText || 'failed'} ${request.url}`);
      }
    }
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

class BrowserPage {
  constructor(target) {
    this.target = target;
    this.cdp = new CdpConnection(target.webSocketDebuggerUrl);
  }

  async init() {
    await this.cdp.connect();
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Network.enable');
  }

  async evaluate(expression) {
    const response = await this.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      const details = response.exceptionDetails;
      throw new Error(
        `页面脚本执行失败：${details.exception?.description || details.text || '未知错误'}`
      );
    }
    return response.result?.value;
  }

  async waitFor(expression, { timeout = 20000, label = expression.slice(0, 80) } = {}) {
    const deadline = Date.now() + timeout;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const result = await this.evaluate(
          `(() => { try { return Boolean(${expression}); } catch { return false; } })()`
        );
        if (result) return;
      } catch (error) {
        lastError = error;
      }
      await sleep(120);
    }
    let snapshot = '';
    try {
      snapshot = await this.evaluate(
        `(() => { try { return JSON.stringify({ href: location.href, title: document.title, main: (document.querySelector('#main')?.innerText || '').slice(0, 500) }); } catch { return ''; } })()`
      );
    } catch {
      // Ignore diagnostic failures.
    }
    throw new Error(
      `等待超时（${label}）${lastError ? `：${lastError.message}` : ''}${snapshot ? `\n页面状态：${snapshot}` : ''}`
    );
  }

  async setViewport(width, height, mobile = false) {
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
      screenWidth: width,
      screenHeight: height,
    });
  }

  async goto(url) {
    await this.cdp.send('Page.navigate', { url });
    await sleep(200);
    await this.waitFor(`document.readyState === 'complete'`, { timeout: 20000, label: `打开 ${url}` });
  }

  async reload() {
    await this.cdp.send('Page.reload', { ignoreCache: true });
    await sleep(400);
    await this.waitFor(`document.readyState === 'complete'`, { timeout: 20000, label: '刷新页面' });
  }

  async screenshot(name, { fullPage = false, settle = true } = {}) {
    if (settle) {
      // Let the page-enter animation and drawer transitions finish, and wait
      // out transient toasts so screenshots show the settled UI.
      await this.waitFor(`!document.querySelector('#toast-root .toast')`, {
        timeout: 3600,
        label: 'toast 消失',
      }).catch(() => {});
      await sleep(900);
    }
    const params = { format: 'png', fromSurface: true, captureBeyondViewport: fullPage };
    if (fullPage) {
      const metrics = await this.cdp.send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize;
      params.clip = {
        x: 0,
        y: 0,
        width: Math.ceil(size.width),
        height: Math.ceil(Math.min(size.height, 14000)),
        scale: 1,
      };
    }
    const result = await this.cdp.send('Page.captureScreenshot', params);
    const file = path.join(SHOTS_DIR, `${name}.png`);
    await fs.writeFile(file, Buffer.from(result.data, 'base64'));
    return file;
  }

  async pressKey(key, code, virtualKeyCode) {
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
    });
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: virtualKeyCode,
      nativeVirtualKeyCode: virtualKeyCode,
    });
  }
}

async function waitForChrome() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (response.ok) return await response.json();
    } catch {
      // Chrome is still starting.
    }
    await sleep(150);
  }
  throw new Error('Chrome 远程调试端口没有就绪');
}

async function waitForImages(page, selector) {
  await page.evaluate(`(async () => {
    const images = [...document.querySelectorAll(${JSON.stringify(selector)})];
    await Promise.all(images.map((img) => new Promise((resolve) => {
      if (img.complete) { resolve(); return; }
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
      setTimeout(resolve, 6000);
    })));
    return images.length;
  })()`);
}

async function warmUpLazyImages(page) {
  await page.evaluate(`(async () => {
    const root = document.scrollingElement || document.documentElement;
    const step = Math.max(320, Math.floor(window.innerHeight * 0.7));
    for (let y = 0; y <= root.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    window.scrollTo(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 120));
    // Inactive carousel slides are [hidden], and cards scrolled out of a
    // horizontal shelf are intentionally lazy too. Wait only on covers that
    // are actually visible in the current shelf viewport.
    const images = [...document.querySelectorAll('.shelf-section .cover-img')].filter((img) => {
      if (img.closest('[hidden]')) return false;
      const scroller = img.closest('.shelf-scroller');
      if (!scroller) return true;
      const rect = img.getBoundingClientRect();
      const box = scroller.getBoundingClientRect();
      return rect.right > box.left + 2 && rect.left < box.right - 2;
    });
    await Promise.all(images.map((img) => new Promise((resolve) => {
      if (img.complete) { resolve(); return; }
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
      setTimeout(resolve, 8000);
    })));
    await new Promise((resolve) => setTimeout(resolve, 120));
    return images.length;
  })()`);
}

async function main() {
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mozhou-ui-'));
  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profileDir}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1440,1000',
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true }
  );

  let target = null;
  let page = null;
  const passed = [];
  const LOGIN = { email: 'demo1@mozhou.local', password: 'Mozhou@2026', name: '阿舟' };

  const step = async (name, fn) => {
    const started = Date.now();
    try {
      await fn();
      passed.push(name);
      console.log(`  [ok] ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    } catch (error) {
      console.error(`  [FAIL] ${name}`);
      throw error;
    }
  };

  const click = async (selector) => {
    const clicked = await page.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`
    );
    assert.equal(clicked, true, `找不到可点击元素：${selector}`);
  };

  const clickByText = async (selector, text) => {
    const clicked = await page.evaluate(
      `(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((item) => item.textContent.includes(${JSON.stringify(text)})); if (!el) return false; el.click(); return true; })()`
    );
    assert.equal(clicked, true, `找不到元素：${selector} 包含「${text}」`);
  };

  const fill = async (selector, value) => {
    const filled = await page.evaluate(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`
    );
    assert.equal(filled, true, `找不到输入框：${selector}`);
  };

  const go = async (hash) => {
    await page.evaluate(`window.location.hash = ${JSON.stringify(hash)}`);
    await sleep(180);
  };

  const scrollTop = () => page.evaluate('window.scrollTo(0, 0)');

  const assertNoOverflow = async (label) => {
    const widths = await page.evaluate(
      '({ doc: document.documentElement.scrollWidth, inner: window.innerWidth })'
    );
    assert.ok(widths.doc <= widths.inner + 1, `${label} 出现横向溢出：${widths.doc} > ${widths.inner}`);
  };

  const tagRowState = (tagName) =>
    page.evaluate(`(() => {
      const row = [...document.querySelectorAll('#tag-panel-slot .tag-row')].find((item) => item.querySelector('.tag-name')?.textContent.trim() === ${JSON.stringify('TAG_NAME')});
      if (!row) return null;
      const agree = row.querySelector('.vote-btn.agree');
      const text = agree?.textContent || '';
      const match = text.match(/[0-9]+/);
      return {
        agreeCount: match ? Number(match[0]) : 0,
        active: Boolean(agree?.classList.contains('is-active')),
        hasCancel: Boolean(row.querySelector('.vote-cancel')),
      };
    })()`.replace('TAG_NAME', tagName));

  const clickTagVote = (tagName, kind) =>
    page.evaluate(`(() => {
      const row = [...document.querySelectorAll('#tag-panel-slot .tag-row')].find((item) => item.querySelector('.tag-name')?.textContent.trim() === ${JSON.stringify('TAG_NAME')});
      const button = row?.querySelector(${JSON.stringify(kind)});
      if (!button) return false;
      button.click();
      return true;
    })()`.replace('TAG_NAME', tagName));

  try {
    await waitForChrome();
    const targetResponse = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, {
      method: 'PUT',
    });
    target = await targetResponse.json();
    page = new BrowserPage(target);
    await page.init();
    await page.setViewport(1440, 1000, false);

    console.log(`\n墨舟 UI smoke @ ${BASE_URL}\n`);

    /* ------------------------------------------------------------------ *
     * 1. 游客首页
     * ------------------------------------------------------------------ */
    await step('书城首页：英雄区、四组书架与全部懒加载封面', async () => {
      await page.goto(`${BASE_URL}/#/`);
      await page.waitFor(`document.querySelector('.hero-slide.is-active .hero-title')`);
      await page.waitFor(`document.querySelectorAll('.shelf-section').length >= 4`);
      await page.waitFor(`!document.querySelector('#main .skeleton')`);
      const heroTitle = await page.evaluate(
        `document.querySelector('.hero-slide.is-active .hero-title').textContent.trim()`
      );
      assert.ok(heroTitle.length > 0, '首页英雄标题为空');
      const secondary = await page.evaluate(
        `(() => { const link = [...document.querySelectorAll('.hero-slide.is-active .hero-cta a')].find((item) => item.textContent.includes('查看详情')); return link ? link.className : ''; })()`
      );
      assert.match(secondary, /btn-light-outline/, '深色英雄区次按钮应使用 btn-light-outline');
      assert.ok(await page.evaluate(`document.querySelectorAll('.shelf-section').length >= 4`));
      assert.equal(
        await page.evaluate(`document.querySelector('.nav-link.is-active')?.getAttribute('data-nav')`),
        'home'
      );
      await warmUpLazyImages(page);
      await waitForImages(page, '.shelf-section .cover-img');
      await scrollTop();
      await page.screenshot('01-home-desktop');
      await page.screenshot('02-home-desktop-full', { fullPage: true });
    });

    /* ------------------------------------------------------------------ *
     * 2. 搜索
     * ------------------------------------------------------------------ */
    await step('搜索：表单提交、四源结果与起点筛选', async () => {
      await click('a.header-search-link');
      await page.waitFor(`location.hash === '#/search'`);
      await page.waitFor(`document.querySelector('.search-page-form input[name="q"]')`);
      await fill('.search-page-form input[name="q"]', '凡人修仙传');
      await click('.search-page-form button[type="submit"]');
      await page.waitFor(`location.hash.includes('q=')`);
      await page.waitFor(`document.querySelectorAll('.search-page-body .result-card').length >= 5`, {
        timeout: 30000,
        label: '搜索完成并渲染结果',
      });
      await page.waitFor(`document.querySelectorAll('.source-tabs .source-tab').length === 5`);
      const firstTitle = await page.evaluate(
        `document.querySelector('.search-page-body .result-title')?.textContent.trim() || ''`
      );
      assert.match(firstTitle, /凡人修仙传/, '搜索结果第一条应是《凡人修仙传》');
      const counts = await page.evaluate(
        `document.querySelector('.search-page-body .results-count')?.textContent || ''`
      );
      assert.match(counts, /共\s*\d+\s*本/, '搜索结果应显示总数');
      await waitForImages(page, '.search-page-body .result-card .cover-img');
      await scrollTop();
      await page.screenshot('03-search-desktop');

      await click('.source-tab.src-qidian');
      await page.waitFor(`location.hash.includes('source=qidian')`);
      await page.waitFor(
        `document.querySelector('.source-tab.src-qidian.is-active') && document.querySelectorAll('.search-page-body .result-card').length >= 1`,
        { timeout: 30000, label: '起点筛选结果' }
      );
      await page.waitFor(
        `[...document.querySelectorAll('.search-page-body .result-card')].every((card) => card.textContent.includes('起点中文网'))`
      );
    });

    /* ------------------------------------------------------------------ *
     * 3. 标签找书
     * ------------------------------------------------------------------ */
    await step('标签找书：点选、自动搜索、全部/任一模式与清空', async () => {
      await go('#/tags');
      await page.waitFor(`document.querySelector('[data-tag-option="凡人流"]')`, { timeout: 20000 });
      await click('[data-tag-option="凡人流"]');
      await page.waitFor(`document.querySelectorAll('#tag-results .result-card').length >= 1`, {
        timeout: 20000,
        label: '单标签搜索结果',
      });
      const singleTagTitles = await page.evaluate(
        `[...document.querySelectorAll('#tag-results .result-title')].map((item) => item.textContent.trim())`
      );
      assert.ok(singleTagTitles.some((title) => title.includes('凡人修仙传')), '凡人流应找到《凡人修仙传》');
      assert.ok(decodeURIComponent(await page.evaluate('location.hash')).includes('tags=凡人流'));

      await click('[data-tag-option="无限流"]');
      await page.waitFor(
        `document.querySelector('#tag-results')?.textContent.includes('没有同时满足这些标签的书')`,
        { timeout: 20000, label: '全部标签无结果状态' }
      );
      await click('#tag-mode [data-tag-mode="any"]');
      await page.waitFor(`document.querySelector('#tag-results')?.textContent.includes('十日终焉')`, {
        timeout: 20000,
        label: '任一标签结果',
      });
      const anyTitles = await page.evaluate(
        `[...document.querySelectorAll('#tag-results .result-title')].map((item) => item.textContent.trim())`
      );
      assert.ok(anyTitles.some((title) => title.includes('凡人修仙传')), '任一模式应包含《凡人修仙传》');
      assert.ok(anyTitles.some((title) => title.includes('十日终焉')), '任一模式应包含《十日终焉》');
      assert.ok(decodeURIComponent(await page.evaluate('location.hash')).includes('mode=any'));
      await warmUpLazyImages(page);
      await waitForImages(page, '#tag-results .cover-img');
      await scrollTop();
      await page.screenshot('04-tags-desktop', { fullPage: true });

      await click('#tag-clear');
      await page.waitFor(`document.querySelectorAll('#tag-selected .selected-tag').length === 0`);
      await page.waitFor(`document.querySelector('#tag-results')?.textContent.includes('先选一个标签')`);
    });

    /* ------------------------------------------------------------------ *
     * 4. 榜单
     * ------------------------------------------------------------------ */
    await step('榜单：总榜按去重阅读人数、标签榜按同意票排序', async () => {
      await go('#/rankings');
      await page.waitFor(`document.querySelectorAll('.ranking-list .rank-row').length >= 2`, {
        timeout: 20000,
        label: '总榜加载',
      });
      const boardTabs = await page.evaluate(
        `[...document.querySelectorAll('#rank-tabs .board-tab')].map((tab) => tab.textContent.trim())`
      );
      assert.equal(boardTabs.length, 2, '榜单只应有总榜与标签榜两个 tab');
      assert.ok(boardTabs.some((tab) => tab.includes('阅读总榜')));
      assert.ok(boardTabs.some((tab) => tab.includes('标签榜')));
      const totalFirst = await page.evaluate(
        `document.querySelector('.ranking-list .rank-row .rank-title')?.textContent.trim() || ''`
      );
      assert.match(totalFirst, /凡人修仙传/, '总榜第一应是《凡人修仙传》');
      assert.ok((await page.evaluate(`document.querySelector('#main').innerText`)).includes('去重阅读人数'));
      await waitForImages(page, '.ranking-list .cover-img');
      await scrollTop();
      await page.screenshot('05-rankings-total');

      await clickByText('#rank-tabs .board-tab', '标签榜');
      await page.waitFor(`location.hash.includes('type=tag')`);
      await page.waitFor(
        `document.querySelector('.tag-option.is-active')?.textContent.includes('凡人流') && document.querySelectorAll('.ranking-list .rank-row').length >= 1`,
        { timeout: 20000, label: '标签榜加载' }
      );
      const tagActive = await page.evaluate(
        `document.querySelector('.tag-option.is-active')?.textContent.trim() || ''`
      );
      assert.match(tagActive, /凡人流/, '标签榜默认应选中同意票最高的「凡人流」');
      const tagFirst = await page.evaluate(
        `document.querySelector('.ranking-list .rank-row .rank-title')?.textContent.trim() || ''`
      );
      assert.match(tagFirst, /凡人修仙传/, '凡人流标签榜第一应是《凡人修仙传》');
      await waitForImages(page, '.ranking-list .cover-img');
      await scrollTop();
      await page.screenshot('06-rankings-tag');

      await click('[data-rank-tag="无限流"]');
      await page.waitFor(`decodeURIComponent(location.hash).includes('tag=无限流')`);
      await page.waitFor(
        `document.querySelector('.tag-option.is-active')?.textContent.includes('无限流') && document.querySelector('.ranking-list .rank-row .rank-title')?.textContent.includes('十日终焉')`,
        { timeout: 20000, label: '切换标签榜到无限流' }
      );
    });

    /* ------------------------------------------------------------------ *
     * 5. 游客书架、登录、云端书架、本地导入
     * ------------------------------------------------------------------ */
    let importFilename = '';
    await step('书架：游客登录引导、演示账号登录弹窗与云端同步', async () => {
      await go('#/shelf');
      await page.waitFor(`document.querySelector('#main .auth-gate')`);
      assert.ok((await page.evaluate(`document.querySelector('#main').innerText`)).includes('登录后，书架跟着你走'));
      await page.screenshot('07-shelf-guest');

      await click('#header-account [data-action="open-auth"]');
      await page.waitFor(`document.querySelector('dialog.auth-modal[open]')`);
      await fill('#auth-email', LOGIN.email);
      await fill('#auth-password', LOGIN.password);
      await page.screenshot('08-login-dialog');
      await click('#auth-submit');
      await page.waitFor(`!document.querySelector('dialog.auth-modal')`, { label: '登录弹窗关闭' });
      await page.waitFor(
        `document.querySelector('#header-account .account-chip')?.textContent.includes(${JSON.stringify(LOGIN.name)})`,
        { timeout: 15000, label: '登录成功并显示账号' }
      );
      await page.waitFor(`document.querySelector('#import-drop') && document.querySelectorAll('.shelf-item').length >= 2`, {
        timeout: 20000,
        label: '云端书架加载',
      });
      assert.ok((await page.evaluate(`document.querySelector('#main').innerText`)).includes('已同步到云端'));
      const continueCount = await page.evaluate(`document.querySelectorAll('.continue-card').length`);
      assert.ok(continueCount >= 1, '云端书架应显示阅读进度卡片');
      await warmUpLazyImages(page);
      await waitForImages(page, '.shelf-item .cover-img, .continue-card .cover-img');
      await scrollTop();
      await page.screenshot('09-shelf-desktop');
    });

    await step('本地导入 TXT：上传、自动入架、本地详情与阅读、章节切换、删除', async () => {
      // 让重复运行保持幂等：先清掉之前失败/中断遗留的“界面验收-*”测试书。
      const cleanup = await page.evaluate(`(async () => {
        const response = await fetch('/api/me/imports');
        if (!response.ok) return { ok: false, status: response.status };
        const data = await response.json();
        let removed = 0;
        for (const item of data.items || []) {
          const title = String(item.title || '');
          const file = String(item.importInfo?.filename || '');
          if (title.startsWith('界面验收-') || file.startsWith('界面验收-')) {
            const result = await fetch('/api/me/imports/' + encodeURIComponent(item.bookId), { method: 'DELETE' });
            if (result.ok) removed += 1;
          }
        }
        return { ok: true, removed };
      })()`);
      assert.equal(cleanup.ok, true, '读取导入列表以清理历史测试书籍失败');
      if (cleanup.removed > 0) {
        await page.reload();
        await page.waitFor(`document.querySelector('#import-drop') && document.querySelector('.shelf-topbar')`, {
          timeout: 20000,
          label: '清理历史测试导入后刷新书架',
        });
        await page.waitFor(`!document.querySelector('#import-list')?.textContent.includes('界面验收-')`, {
          timeout: 15000,
          label: '历史测试导入已清理',
        });
      }

      importFilename = `界面验收-${Date.now()}.txt`;
      const importBase = importFilename.replace(/\.txt$/i, '');
      const importText = [
        '界面验收测试',
        '作者：墨舟验收',
        '',
        '第一章 初见',
        '这是从界面上传的本地测试书籍第一章，用来验证导入、解析与阅读。',
        '',
        '第二章 再会',
        '这是第二章的内容，章节切换也应该正常工作。',
        '',
      ].join('\n');
      const triggered = await page.evaluate(`(() => {
        const input = document.querySelector('#import-file');
        if (!input) return false;
        const file = new File([${JSON.stringify(importText)}], ${JSON.stringify(importFilename)}, { type: 'text/plain' });
        const transfer = new DataTransfer();
        transfer.items.add(file);
        input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      })()`);
      assert.equal(triggered, true, '找不到本地导入的文件输入框');
      await page.waitFor(
        `document.querySelector('#import-list')?.textContent.includes(${JSON.stringify(importFilename)})`,
        { timeout: 40000, label: 'TXT 上传并出现在导入列表' }
      );
      await page.waitFor(
        `[...document.querySelectorAll('.shelf-item-title')].some((item) => item.textContent.includes(${JSON.stringify(importBase)}))`,
        { timeout: 20000, label: '导入书籍出现在云端书架' }
      );
      await page.evaluate(`document.querySelector('.import-panel')?.scrollIntoView({ block: 'start' })`);
      await sleep(250);
      await page.screenshot('10-shelf-imported');

      const opened = await page.evaluate(`(() => {
        const item = [...document.querySelectorAll('#import-list .import-item')].find((element) => element.textContent.includes(${JSON.stringify(importFilename)}));
        const link = item?.querySelector('a[href^="#/book/local/"]');
        if (!link) return false;
        link.click();
        return true;
      })()`);
      assert.equal(opened, true, '找不到导入书籍的详情链接');
      await page.waitFor(`location.hash.startsWith('#/book/local/')`);
      await page.waitFor(`document.querySelector('.book-title')?.textContent.includes(${JSON.stringify(importBase)})`, {
        timeout: 20000,
        label: '本地书籍详情加载',
      });
      const localDetail = await page.evaluate(`document.querySelector('#main').innerText`);
      assert.ok(localDetail.includes('仅自己可见'), '本地书籍详情应标注仅自己可见');
      assert.ok(localDetail.includes('本地导入'), '本地书籍详情应说明本地导入');
      const chapterClicked = await page.evaluate(`(() => {
        const link = [...document.querySelectorAll('.chapter-link')].find((item) => item.textContent.includes('第一章 初见'));
        if (!link) return false;
        link.click();
        return true;
      })()`);
      assert.equal(chapterClicked, true, '找不到“第一章 初见”章节链接');
      await page.waitFor(`location.hash.startsWith('#/read/local/')`);
      await page.waitFor(
        `[...document.querySelectorAll('.reader-body p')].some((item) => item.textContent.includes('这是从界面上传的本地测试书籍第一章'))`,
        { timeout: 20000, label: '本地章节正文' }
      );
      assert.ok(
        (await page.evaluate(`document.querySelector('.reader-chapter-eyebrow')?.textContent || ''`)).includes('本地导入'),
        '本地章节应带“本地导入”标识'
      );
      const localFirstHash = await page.evaluate('location.hash');
      await page.pressKey('ArrowRight', 'ArrowRight', 39);
      await page.waitFor(`location.hash !== ${JSON.stringify(localFirstHash)}`);
      await page.waitFor(
        `[...document.querySelectorAll('.reader-body p')].some((item) => item.textContent.includes('这是第二章的内容'))`,
        { timeout: 20000, label: '本地章节键盘切换' }
      );

      await go('#/shelf');
      await page.waitFor(`document.querySelector('#import-list')?.textContent.includes(${JSON.stringify(importFilename)})`, {
        timeout: 20000,
        label: '返回书架并加载导入列表',
      });
      const deleteClicked = await page.evaluate(`(() => {
        const item = [...document.querySelectorAll('#import-list .import-item')].find((element) => element.textContent.includes(${JSON.stringify(importFilename)}));
        const button = item?.querySelector('[data-import-delete]');
        if (!button) return false;
        button.click();
        return true;
      })()`);
      assert.equal(deleteClicked, true, '找不到删除本地书按钮');
      await page.waitFor(`document.querySelector('dialog.confirm-modal[open]')`);
      await click('[data-confirm="ok"]');
      await page.waitFor(`!document.querySelector('#import-list')?.textContent.includes(${JSON.stringify(importFilename)})`, {
        timeout: 20000,
        label: '导入书籍已删除',
      });
      await page.waitFor(
        `![...document.querySelectorAll('.shelf-item-title')].some((item) => item.textContent.includes(${JSON.stringify(importBase)}))`,
        { timeout: 20000, label: '本地书已从书架移除' }
      );
    });

    /* ------------------------------------------------------------------ *
     * 6. 书籍详情：收起/展开、书架切换、读者标签投票与新增
     * ------------------------------------------------------------------ */
    await step('书籍详情：书架切换、读者标签投票/取消、添加标签', async () => {
      await go('#/book/qidian/107580');
      await page.waitFor(`document.querySelector('.book-title')?.textContent.includes('凡人修仙传')`, {
        timeout: 20000,
        label: '详情页加载',
      });
      await page.waitFor(`document.querySelectorAll('#tag-panel-slot .tag-row').length >= 1`, {
        timeout: 20000,
        label: '读者标签加载',
      });
      await page.waitFor(`document.querySelectorAll('.chapter-link').length >= 20`, {
        timeout: 20000,
        label: '目录加载',
      });
      const detailText = await page.evaluate(`document.querySelector('#main').innerText`);
      assert.ok(detailText.includes('245'), '《凡人修仙传》应显示 245 章免费章节');
      assert.ok(detailText.includes('只看免费章节'), '详情页应有免费章节说明');

      const initialShelf = await page.evaluate(`document.querySelector('#shelf-toggle')?.textContent.trim() || ''`);
      await click('#shelf-toggle');
      await page.waitFor(
        `document.querySelector('#shelf-toggle') && !document.querySelector('#shelf-toggle').disabled && document.querySelector('#shelf-toggle').textContent.trim() !== ${JSON.stringify(initialShelf)}`,
        { timeout: 15000, label: '加入/移出书架切换' }
      );
      await click('#shelf-toggle');
      await page.waitFor(
        `document.querySelector('#shelf-toggle') && !document.querySelector('#shelf-toggle').disabled && document.querySelector('#shelf-toggle').textContent.trim() === ${JSON.stringify(initialShelf)}`,
        { timeout: 15000, label: '书架状态恢复' }
      );

      let classic = await tagRowState('经典');
      assert.ok(classic, '应存在「经典」标签');
      if (classic.hasCancel) {
        assert.equal(await clickTagVote('经典', '.vote-cancel'), true);
        await page.waitFor(`!document.querySelector('#tag-panel-slot .tag-row .vote-cancel')`, {
          timeout: 12000,
          label: '取消已有投票',
        });
        classic = await tagRowState('经典');
      }
      const agreeBefore = classic.agreeCount;
      assert.equal(await clickTagVote('经典', '.vote-btn.agree'), true);
      await page.waitFor(
        `(() => {
          const row = [...document.querySelectorAll('#tag-panel-slot .tag-row')].find((item) => item.querySelector('.tag-name')?.textContent.trim() === '经典');
          if (!row) return false;
          const agree = row.querySelector('.vote-btn.agree');
          const count = Number((agree?.textContent.match(/[0-9]+/) || [0])[0]);
          return agree?.classList.contains('is-active') && count === ${agreeBefore + 1} && Boolean(row.querySelector('.vote-cancel'));
        })()`,
        { timeout: 12000, label: '同意标签后票数加一' }
      );
      assert.equal(await clickTagVote('经典', '.vote-cancel'), true);
      await page.waitFor(
        `(() => {
          const row = [...document.querySelectorAll('#tag-panel-slot .tag-row')].find((item) => item.querySelector('.tag-name')?.textContent.trim() === '经典');
          if (!row) return false;
          const agree = row.querySelector('.vote-btn.agree');
          const count = Number((agree?.textContent.match(/[0-9]+/) || [0])[0]);
          return !agree?.classList.contains('is-active') && count === ${agreeBefore} && !row.querySelector('.vote-cancel');
        })()`,
        { timeout: 12000, label: '取消投票后票数恢复' }
      );

      const newTagName = '慢热但上头';
      const tagExists = await page.evaluate(
        `[...document.querySelectorAll('#tag-panel-slot .tag-name')].some((item) => item.textContent.trim() === ${JSON.stringify(newTagName)})`
      );
      if (!tagExists) {
        await fill('#tag-add-input', newTagName);
        await page.evaluate(`document.querySelector('#tag-add-form').requestSubmit()`);
        await page.waitFor(
          `[...document.querySelectorAll('#tag-panel-slot .tag-name')].some((item) => item.textContent.trim() === ${JSON.stringify(newTagName)})`,
          { timeout: 12000, label: '新标签出现在列表' }
        );
      }
      const added = await tagRowState(newTagName);
      assert.ok(added && added.agreeCount >= 1 && added.active, '新标签应自动带有一票同意');

      await waitForImages(page, '.book-view .cover-img');
      await scrollTop();
      await page.screenshot('11-book-detail');
    });

    /* ------------------------------------------------------------------ *
     * 7. 阅读器
     * ------------------------------------------------------------------ */
    await step('阅读器：免费正文、设置抽屉与持久化、目录、键盘翻章、付费拦截', async () => {
      await go('#/read/qidian/107580/4631519');
      await page.waitFor(
        `document.querySelector('.reader-chapter-title')?.textContent.includes('山边小村') && document.querySelectorAll('.reader-body p').length >= 5`,
        { timeout: 25000, label: '章节正文加载' }
      );
      const eyebrow = await page.evaluate(`document.querySelector('.reader-chapter-eyebrow')?.textContent || ''`);
      assert.ok(eyebrow.includes('起点中文网') && eyebrow.includes('免费章节'), '阅读器应标明免费章节');
      const defaultFontSize = await page.evaluate(
        `parseFloat(getComputedStyle(document.querySelector('.reader-body p')).fontSize)`
      );
      const firstTitle = await page.evaluate(`document.querySelector('.reader-chapter-title').textContent.trim()`);
      await scrollTop();
      await page.screenshot('12-reader-paper');

      await click('[data-open-drawer="settings"]');
      await page.waitFor(`document.querySelector('#settings-drawer.is-open')`);
      await sleep(450);
      const drawerBox = await page.evaluate(`(() => { const rect = document.querySelector('#settings-drawer').getBoundingClientRect(); return { left: rect.left, right: rect.right, width: rect.width, inner: window.innerWidth }; })()`);
      assert.ok(drawerBox.width >= 300, '设置抽屉宽度异常');
      assert.ok(Math.abs(drawerBox.right - drawerBox.inner) <= 2, '设置抽屉没有贴齐右侧');
      await page.screenshot('13-reader-settings');
      await click('[data-setting="theme"][data-value="dark"]');
      await page.waitFor(`document.querySelector('.reader-shell')?.getAttribute('data-reader-theme') === 'dark'`);
      await click('[data-font-step="2"]');
      await page.waitFor(
        `parseFloat(getComputedStyle(document.querySelector('.reader-body p')).fontSize) > ${defaultFontSize}`
      );
      const largerFont = await page.evaluate(
        `parseFloat(getComputedStyle(document.querySelector('.reader-body p')).fontSize)`
      );
      await page.pressKey('Escape', 'Escape', 27);
      await page.waitFor(`!document.querySelector('#settings-drawer.is-open')`);
      await sleep(500);
      await page.screenshot('14-reader-dark');
      await sleep(1000);

      await page.reload();
      await page.waitFor(
        `document.querySelector('.reader-chapter-title')?.textContent.includes('山边小村') && document.querySelector('.reader-body')`,
        { timeout: 25000, label: '阅读器刷新' }
      );
      assert.equal(
        await page.evaluate(`document.querySelector('.reader-shell').getAttribute('data-reader-theme')`),
        'dark',
        '刷新后阅读主题应从云端/本地恢复为夜间'
      );
      assert.ok(
        (await page.evaluate(`parseFloat(getComputedStyle(document.querySelector('.reader-body p')).fontSize)`)) > defaultFontSize,
        '刷新后字号应从云端/本地恢复'
      );
      assert.equal(
        await page.evaluate(`parseFloat(getComputedStyle(document.querySelector('.reader-body p')).fontSize)`),
        largerFont,
        '刷新后字号应与设置一致'
      );

      await click('[data-open-drawer="settings"]');
      await page.waitFor(`document.querySelector('#settings-drawer.is-open')`);
      await click('#reader-reset');
      await page.waitFor(
        `document.querySelector('.reader-shell').getAttribute('data-reader-theme') === 'paper' && Math.abs(parseFloat(getComputedStyle(document.querySelector('.reader-body p')).fontSize) - ${defaultFontSize}) < 0.1`,
        { timeout: 8000, label: '恢复默认阅读设置' }
      );
      await page.pressKey('Escape', 'Escape', 27);
      await page.waitFor(`!document.querySelector('#settings-drawer.is-open')`);
      await sleep(1000);

      await click('[data-open-drawer="catalog"]');
      await page.waitFor(`document.querySelector('#catalog-drawer.is-open')`);
      await page.waitFor(`document.querySelectorAll('#catalog-drawer .catalog-item').length >= 20`, {
        timeout: 25000,
        label: '目录抽屉加载免费章节',
      });
      await sleep(450);
      const catalogBox = await page.evaluate(`(() => { const rect = document.querySelector('#catalog-drawer').getBoundingClientRect(); return { right: rect.right, width: rect.width, inner: window.innerWidth }; })()`);
      assert.ok(catalogBox.width >= 300 && Math.abs(catalogBox.right - catalogBox.inner) <= 2, '目录抽屉位置或宽度异常');
      await fill('#drawer-search', '山边');
      await page.waitFor(
        `document.querySelectorAll('#catalog-drawer .catalog-item').length === 1 && document.querySelector('#catalog-drawer .catalog-item').textContent.includes('山边小村')`,
        { label: '目录搜索定位当前章' }
      );
      await fill('#drawer-search', '');
      await page.waitFor(`document.querySelectorAll('#catalog-drawer .catalog-item').length >= 20`);
      await page.screenshot('15-reader-catalog');
      await page.pressKey('Escape', 'Escape', 27);
      await page.waitFor(`!document.querySelector('#catalog-drawer.is-open')`);
      await sleep(500);

      const beforeNext = await page.evaluate('location.hash');
      await page.pressKey('ArrowRight', 'ArrowRight', 39);
      await page.waitFor(`location.hash !== ${JSON.stringify(beforeNext)}`);
      await page.waitFor(
        `document.querySelector('.reader-chapter-title') && document.querySelector('.reader-chapter-title').textContent.trim() !== ${JSON.stringify(firstTitle)} && document.querySelectorAll('.reader-body p').length >= 3`,
        { timeout: 25000, label: '键盘切到下一章' }
      );
      const nextTitle = await page.evaluate(`document.querySelector('.reader-chapter-title').textContent.trim()`);
      await page.pressKey('ArrowLeft', 'ArrowLeft', 37);
      await page.waitFor(`location.hash === ${JSON.stringify(beforeNext)}`);
      await page.waitFor(
        `document.querySelector('.reader-chapter-title')?.textContent.trim() === ${JSON.stringify(firstTitle)}`,
        { timeout: 25000, label: '键盘切回上一章' }
      );
      assert.notEqual(nextTitle, firstTitle);

      await go('#/read/qidian/1037224403/912648503');
      await page.waitFor(`document.querySelector('.reader-error-page')?.textContent.includes('这一章不在免费范围内')`, {
        timeout: 25000,
        label: '付费章节拦截页',
      });
      const paidPage = await page.evaluate(`document.querySelector('.reader-error-page').innerText`);
      assert.ok(paidPage.includes('前往官方阅读'), '付费章节拦截页应提供官方阅读入口');
      assert.ok(await page.evaluate(`Boolean(document.querySelector('.reader-error-page a[href*="qidian.com"]'))`));
      await page.screenshot('16-reader-paid');
    });

    /* ------------------------------------------------------------------ *
     * 8. 媒体预留位
     * ------------------------------------------------------------------ */
    await step('媒体中心：四个流媒体预留位', async () => {
      await go('#/media');
      await page.waitFor(`document.querySelectorAll('.media-card').length === 4`, { timeout: 20000 });
      const mediaText = await page.evaluate(`document.querySelector('#main').innerText`);
      assert.ok(mediaText.includes('预留'), '媒体页应显示预留说明');
      for (const kind of ['视频', '音频']) assert.ok(mediaText.includes(kind), `媒体页应包含${kind}`);
      await scrollTop();
      await page.screenshot('17-media-desktop');
    });

    /* ------------------------------------------------------------------ *
     * 9. PWA 与退出登录
     * ------------------------------------------------------------------ */
    await step('PWA：manifest、图标与 Service Worker 可用', async () => {
      const pwa = await page.evaluate(`(async () => {
        const link = document.querySelector('link[rel="manifest"]');
        const response = await fetch(link ? link.href : '/manifest.webmanifest');
        const manifest = await response.json();
        let sw = { supported: 'serviceWorker' in navigator };
        if (sw.supported) {
          const ready = navigator.serviceWorker.ready.then((registration) => ({
            ready: true,
            active: Boolean(registration.active),
            scope: registration.scope,
          }));
          const timeout = new Promise((resolve) => setTimeout(() => resolve({ ready: false }), 6000));
          sw = { ...sw, ...(await Promise.race([ready, timeout])) };
        }
        return {
          href: link ? link.getAttribute('href') : null,
          name: manifest.name || '',
          display: manifest.display || '',
          icons: (manifest.icons || []).map((icon) => icon.sizes + ':' + icon.src),
          sw,
        };
      })()`);
      assert.ok(pwa.href, '页面应引用 manifest');
      assert.match(pwa.name, /墨舟/);
      assert.equal(pwa.display, 'standalone');
      assert.ok(pwa.icons.some((icon) => icon.includes('192x192')));
      assert.ok(pwa.icons.some((icon) => icon.includes('512x512')));
      assert.equal(pwa.sw.supported, true, '浏览器应支持 Service Worker');
      assert.equal(pwa.sw.ready, true, 'Service Worker 未在 6 秒内就绪');
      assert.equal(pwa.sw.active, true, 'Service Worker 未激活');
    });

    await step('退出登录：头部恢复登录按钮、书架回到登录引导', async () => {
      await go('#/shelf');
      await page.waitFor(`document.querySelector('.shelf-topbar [data-action="logout"]')`, {
        timeout: 20000,
        label: '书架页加载退出按钮',
      });
      await click('.shelf-topbar [data-action="logout"]');
      await page.waitFor(`document.querySelector('#header-account [data-action="open-auth"]')`);
      await page.waitFor(`document.querySelector('#main .auth-gate')`, { timeout: 20000 });
      assert.ok((await page.evaluate(`document.querySelector('#header-account').innerText`)).includes('登录'));
    });

    /* ------------------------------------------------------------------ *
     * 10. 手机尺寸
     * ------------------------------------------------------------------ */
    await step('手机 390×844：首页、标签找书、番茄阅读器无横向溢出', async () => {
      await page.setViewport(390, 844, true);
      await page.goto(`${BASE_URL}/#/`);
      await page.waitFor(`document.querySelector('.hero-slide.is-active .hero-title')`, { timeout: 25000 });
      await page.waitFor(`document.querySelectorAll('.shelf-section').length >= 4`, { timeout: 25000 });
      await waitForImages(page, '.hero-slide.is-active .cover-img');
      await assertNoOverflow('手机首页');
      await scrollTop();
      await page.screenshot('18-home-mobile');

      await go('#/tags');
      await page.waitFor(`document.querySelector('[data-tag-option="凡人流"]')`, { timeout: 20000 });
      await assertNoOverflow('手机标签找书');
      await scrollTop();
      await page.screenshot('19-tags-mobile');

      await page.goto(`${BASE_URL}/#/read/fanqie/${FANQIE_SAMPLE.bookId}/${FANQIE_SAMPLE.chapterId}`);
      await page.waitFor(
        `document.querySelector('.reader-chapter-title') && document.querySelectorAll('.reader-body p').length >= 5`,
        { timeout: 25000, label: '手机番茄阅读器加载' }
      );
      const fanqieText = await page.evaluate(`document.querySelector('.reader-body').innerText`);
      assert.ok(fanqieText.includes('钨丝灯'), '番茄正文应已解码并正常显示');
      await assertNoOverflow('手机阅读器');
      await scrollTop();
      await page.screenshot('20-reader-mobile');
    });

    /* ------------------------------------------------------------------ *
     * 11. 错误收集
     * ------------------------------------------------------------------ */
    await step('全过程无未预期脚本错误、HTTP 错误或网络失败', async () => {
      const unexpectedHttp = page.cdp.httpErrors.filter(
        (entry) => !imageProxyFailure(entry) && !expectedPaymentFailure(entry)
      );
      const unexpectedConsole = page.cdp.consoleErrors.filter(
        (entry) => !/Failed to load resource/.test(entry)
      );
      const unexpectedNetwork = page.cdp.networkFailures.filter(
        (entry) => !entry.includes('net::ERR_ABORTED')
      );
      assert.deepEqual(page.cdp.runtimeErrors, [], '存在未捕获的运行时错误');
      assert.deepEqual(unexpectedConsole, [], '存在未预期的 console.error');
      assert.deepEqual(unexpectedHttp, [], '存在未预期的 HTTP 4xx/5xx');
      assert.deepEqual(unexpectedNetwork, [], '存在未预期的网络失败');
    });

    console.log(`\nUI smoke 通过：${passed.length} 组检查，截图位于 ${path.relative(ROOT, SHOTS_DIR)}`);
  } catch (error) {
    if (page) await page.screenshot('_failure', { settle: false }).catch(() => {});
    throw error;
  } finally {
    if (target) {
      await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/close/${target.id}`).catch(() => {});
    }
    chrome.kill();
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
