#!/usr/bin/env node
/**
 * 墨舟官网静态页验收测试。
 * 先启动官网：npm run site（默认 http://127.0.0.1:4400），然后运行：
 *   node tests/site-smoke.mjs
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE_URL = (process.env.SITE_URL || 'http://127.0.0.1:4400').replace(/\/+$/, '');
const DEBUG_PORT = Number(process.env.SITE_DEBUG_PORT) || 9336;
const SHOTS_DIR = path.join(ROOT, 'tests', 'screenshots');
const CHROME_PATH = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean).find((candidate) => existsSync(candidate));
if (!CHROME_PATH) {
  console.error('找不到 Chrome 或 Edge。请设置 CHROME_PATH 后重试。');
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.runtimeErrors = [];
    this.consoleErrors = [];
    this.httpErrors = [];
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error('无法连接 Chrome DevTools')), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message));
        else pending.resolve(message.result);
        return;
      }
      if (message.method === 'Runtime.exceptionThrown') {
        const details = message.params?.exceptionDetails || {};
        this.runtimeErrors.push(String(details.exception?.description || details.text || '未知异常'));
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params?.type === 'error') {
        this.consoleErrors.push((message.params.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' '));
      }
      if (message.method === 'Network.responseReceived' && (message.params?.response?.status || 0) >= 400) {
        this.httpErrors.push({
          status: message.params.response.status,
          url: message.params.response.url,
        });
      }
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

class Page {
  constructor(target) {
    this.target = target;
    this.cdp = new Cdp(target.webSocketDebuggerUrl);
  }

  async init() {
    await this.cdp.connect();
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Network.enable');
  }

  async evaluate(expression) {
    const result = await this.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || '页面脚本错误');
    }
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 20000, label = expression.slice(0, 80) } = {}) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try {
        if (await this.evaluate(`(() => { try { return Boolean(${expression}); } catch { return false; } })()`)) return;
      } catch {
        // The page may still be navigating.
      }
      await sleep(120);
    }
    throw new Error(`等待超时（${label}）`);
  }

  async goto(url) {
    await this.cdp.send('Page.navigate', { url });
    await sleep(200);
    await this.waitFor(`document.readyState === 'complete'`, { label: `打开 ${url}` });
  }

  async setViewport(width, height, mobile) {
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
      screenWidth: width,
      screenHeight: height,
    });
  }

  async screenshot(name, { fullPage = false } = {}) {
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
    await fs.writeFile(path.join(SHOTS_DIR, `${name}.png`), Buffer.from(result.data, 'base64'));
  }
}

async function waitForChrome() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (response.ok) return;
    } catch {
      // Chrome is still starting.
    }
    await sleep(150);
  }
  throw new Error('Chrome 远程调试端口没有就绪');
}

async function warmUpPage(page) {
  await page.evaluate(`(async () => {
    const root = document.scrollingElement || document.documentElement;
    const step = Math.max(300, Math.floor(window.innerHeight * 0.65));
    for (let y = 0; y <= root.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    window.scrollTo(0, 0);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const images = [...document.images];
    await Promise.all(images.map((img) => new Promise((resolve) => {
      if (img.complete) { resolve(); return; }
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
      setTimeout(resolve, 5000);
    })));
    return images.length;
  })()`);
}

async function main() {
  await fs.mkdir(SHOTS_DIR, { recursive: true });

  console.log(`\n墨舟官网 smoke @ ${SITE_URL}\n`);

  /* ---------- 静态资源与下载包（HTTP 校验） ---------- */
  const indexResponse = await fetch(`${SITE_URL}/`);
  assert.equal(indexResponse.status, 200, '官网首页应返回 200');
  const indexHtml = await indexResponse.text();
  assert.match(indexHtml, /把想读的书，放在同一个地方/, '首页应包含主标题');
  assert.match(indexHtml, /site-config\.js/, '首页应加载 site-config.js');

  const manifestResponse = await fetch(`${SITE_URL}/downloads/manifest.json`, { cache: 'no-store' });
  assert.equal(manifestResponse.status, 200, 'manifest.json 应存在');
  const manifest = await manifestResponse.json();
  assert.equal(manifest.version, '0.2.0');
  assert.equal(manifest.downloads.length, 2, '应包含 Windows 包和源码包两个下载项');
  const sums = await (await fetch(`${SITE_URL}/downloads/SHA256SUMS.txt`)).text();
  let windowsItem = null;
  for (const item of manifest.downloads) {
    assert.match(item.sha256, /^[a-f0-9]{64}$/, `${item.id} 应提供 SHA-256`);
    assert.ok(sums.includes(item.sha256), `SHA256SUMS.txt 应包含 ${item.file}`);
    const downloadUrl = new URL(item.href, `${SITE_URL}/`);
    const head = await fetch(downloadUrl, { method: 'HEAD' });
    assert.equal(head.status, 200, `下载链接应可访问：${item.href}`);
    assert.equal(Number(head.headers.get('content-length')), item.size, `${item.id} 的 Content-Length 应与清单一致`);
    assert.match(head.headers.get('content-type') || '', /application\/zip/);
    assert.match(head.headers.get('content-disposition') || '', /attachment/);
    if (item.id === 'windows') windowsItem = item;
  }
  assert.ok(windowsItem, '清单中应有 Windows 包');
  console.log(`  [ok] 静态页面与下载清单：Windows 包 ${(windowsItem.size / 1024 / 1024).toFixed(1)} MB，两个包均存在且校验值一致`);

  /* ---------- 浏览器交互与视觉验收 ---------- */
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mozhou-site-'));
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
  try {
    await waitForChrome();
    target = await (
      await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: 'PUT' })
    ).json();
    page = new Page(target);
    await page.init();
    await page.setViewport(1440, 1000, false);
    await page.goto(`${SITE_URL}/`);
    await page.waitFor(`document.querySelector('.hero h1')`);
    await page.waitFor(`/MB/.test(document.querySelector('[data-size="windows"]')?.textContent || '')`, {
      timeout: 15000,
      label: '下载清单回填文件大小',
    });

    const structure = await page.evaluate(`({
      title: document.title,
      features: document.querySelectorAll('#features .feature-card').length,
      futureSlots: document.querySelectorAll('#future .future-slot').length,
      shots: document.querySelectorAll('#screens .showcase .reveal').length,
      faqs: document.querySelectorAll('#faq .faq-item').length,
      downloadCards: document.querySelectorAll('#downloads .download-card').length,
      webAppHref: document.querySelector('[data-site-link="web-app"]')?.href || '',
      pendingRepo: document.querySelectorAll('[data-repo-pending]:not([hidden])').length,
      visibleRepoLinks: [...document.querySelectorAll('[data-site-link="repo"]')].filter((node) => !node.hidden).length,
      repoHref: [...document.querySelectorAll('[data-site-link="repo"]')].filter((node) => !node.hidden)[0]?.href || '',
      winHref: document.querySelector('[data-download="windows"]')?.getAttribute('href') || '',
      srcHref: document.querySelector('[data-download="source"]')?.getAttribute('href') || '',
      winSha: document.querySelector('[data-sha="windows"]')?.textContent.trim() || '',
      winCopySha: document.querySelector('[data-copy-sha="windows"]')?.dataset.sha || '',
    })`);
    assert.match(structure.title, /墨舟/);
    assert.equal(structure.features, 6, '功能特性应有 6 张卡片');
    assert.equal(structure.futureSlots, 4, '流媒体预留位应有 4 个');
    assert.equal(structure.shots, 5, '界面预览应有 5 张截图');
    assert.equal(structure.faqs, 6, '常见问题应有 6 条');
    assert.equal(structure.downloadCards, 2, '下载区应有 Windows 和源码两张主卡');
    assert.equal(structure.webAppHref, 'http://127.0.0.1:4399/', '网页版入口应指向本机应用');
    if (structure.repoHref) {
      assert.equal(structure.pendingRepo, 0, '仓库配置后不应再显示待授权说明');
      assert.ok(structure.visibleRepoLinks >= 1, '仓库配置后应展示可点击的仓库链接');
      assert.match(structure.repoHref, /^https:\/\/github\.com\/linxiklk\/mozhou$/, '仓库链接应指向正式仓库');
    } else {
      assert.ok(structure.pendingRepo >= 1, '仓库未配置时应显示待授权说明');
      assert.equal(structure.visibleRepoLinks, 0, '仓库未配置时不应展示可点击仓库链接');
    }
    assert.match(structure.winHref, /mozhou-0\.2\.0-windows-x64\.zip/);
    assert.match(structure.srcHref, /mozhou-0\.2\.0-source\.zip/);
    assert.equal(structure.winSha, windowsItem.sha256, '页面应显示 Windows 包的真实 SHA-256');
    assert.equal(structure.winCopySha, windowsItem.sha256, '复制按钮应携带真实 SHA-256');
    console.log('  [ok] 页面结构与下载清单回填：6 项功能、5 张截图、4 个媒体预留位、真实文件大小与 SHA-256');

    await warmUpPage(page);
    const images = await page.evaluate(`(() => {
      const all = [...document.images];
      return {
        total: all.length,
        broken: all.filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.getAttribute('src')),
      };
    })()`);
    assert.ok(images.total >= 9, `官网截图数量偏少：${images.total}`);
    assert.deepEqual(images.broken, [], '官网图片应全部加载成功');
    const reveals = await page.evaluate(`({ total: document.querySelectorAll('.reveal').length, visible: document.querySelectorAll('.reveal.is-visible').length })`);
    assert.equal(reveals.visible, reveals.total, '滚动后所有进入视口的内容都应完成浮现');

    const copy = await page.evaluate(`(() => {
      const button = document.querySelector('[data-copy-sha="windows"]');
      if (!button) return { clicked: false, toast: '' };
      button.click();
      return { clicked: true, toast: document.querySelector('.site-toast')?.textContent || '' };
    })()`);
    assert.equal(copy.clicked, true);
    await page.waitFor(`document.querySelector('.site-toast.is-visible')`, { timeout: 5000, label: '复制校验值后的提示' });
    const toastText = await page.evaluate(`document.querySelector('.site-toast').textContent`);
    assert.match(toastText, /SHA-256|复制|手动/, '复制按钮应给出反馈');
    await sleep(2400);

    await page.evaluate('window.scrollTo(0, 0)');
    await sleep(500);
    await page.screenshot('21-site-desktop');
    await page.screenshot('22-site-desktop-full', { fullPage: true });

    /* ---------- 手机尺寸 ---------- */
    await page.setViewport(390, 844, true);
    await page.goto(`${SITE_URL}/`);
    await page.waitFor(`document.querySelector('.hero h1')`);
    await page.waitFor(`/MB/.test(document.querySelector('[data-size="windows"]')?.textContent || '')`, {
      timeout: 15000,
      label: '手机端下载清单回填',
    });
    await warmUpPage(page);
    const mobile = await page.evaluate(`({ doc: document.documentElement.scrollWidth, inner: window.innerWidth })`);
    assert.ok(mobile.doc <= mobile.inner + 1, `手机官网存在横向溢出：${mobile.doc} > ${mobile.inner}`);
    await page.evaluate('window.scrollTo(0, 0)');
    await sleep(400);
    await page.screenshot('23-site-mobile');

    const navResult = await page.evaluate(`(() => {
      const toggle = document.querySelector('[data-nav-toggle]');
      if (!toggle) return { found: false };
      toggle.click();
      const header = document.querySelector('.site-header');
      const link = document.querySelector('#site-nav a');
      return {
        found: true,
        open: header.classList.contains('is-nav-open'),
        expanded: toggle.getAttribute('aria-expanded'),
        linkVisible: link ? getComputedStyle(link).display !== 'none' : false,
      };
    })()`);
    assert.ok(navResult.found, '手机端应有导航开关');
    await page.waitFor(`document.querySelector('.site-header.is-nav-open')`, { timeout: 5000, label: '手机导航展开' });
    await sleep(350);
    await page.screenshot('24-site-mobile-nav');
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await page.waitFor(`!document.querySelector('.site-header.is-nav-open')`, { timeout: 5000, label: 'Escape 收起手机导航' });
    console.log('  [ok] 桌面端与手机端页面正常：图片全部加载、内容浮现、移动导航可开合、无横向溢出');

    const unexpectedHttp = page.cdp.httpErrors.filter((entry) => !/favicon\.ico$/.test(entry.url));
    assert.deepEqual(page.cdp.runtimeErrors, [], '存在未捕获的运行时错误');
    assert.deepEqual(page.cdp.consoleErrors, [], '存在未预期的 console.error');
    assert.deepEqual(unexpectedHttp, [], '存在未预期的 HTTP 4xx/5xx');
    console.log(`  [ok] 全过程无脚本错误、console.error 或失败请求`);

    console.log(`\n官网 smoke 通过；截图位于 ${path.relative(ROOT, SHOTS_DIR)}`);
  } catch (error) {
    if (page) await page.screenshot('_failure').catch(() => {});
    throw error;
  } finally {
    if (target) await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/close/${target.id}`).catch(() => {});
    chrome.kill();
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
