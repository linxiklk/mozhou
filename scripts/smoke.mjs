#!/usr/bin/env node
/**
 * 墨舟 API 冒烟测试。
 * 默认会启动一个使用临时数据库的独立服务，跑完后自动关闭并清理，不会碰正式数据。
 * 运行：npm test
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'SmokeTest!2026';
const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }

  async call(method, pathname, { json, body, headers = {}, binary = false } = {}) {
    const finalHeaders = { ...headers };
    if (this.cookies.size) {
      finalHeaders.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    }
    let payload;
    if (json !== undefined) {
      payload = JSON.stringify(json);
      finalHeaders['content-type'] = 'application/json';
    } else if (body !== undefined) {
      payload = body;
      if (!finalHeaders['content-type']) finalHeaders['content-type'] = 'application/octet-stream';
    }
    let response;
    try {
      response = await fetch(this.base + pathname, { method, headers: finalHeaders, body: payload });
    } catch (error) {
      throw new Error(`${method} ${pathname} 请求失败：${error.message}`);
    }
    for (const line of response.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      if (index < 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (!value || /;\s*Max-Age=0\b/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    if (binary) {
      return {
        status: response.status,
        data: Buffer.from(await response.arrayBuffer()),
        headers: response.headers,
      };
    }
    const text = await response.text();
    const type = response.headers.get('content-type') || '';
    let data = text;
    if (text && type.includes('application/json')) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    return { status: response.status, data, headers: response.headers };
  }

  get(pathname, opts = {}) {
    return this.call('GET', pathname, opts);
  }

  post(pathname, json, opts = {}) {
    return this.call('POST', pathname, { ...opts, ...(json !== undefined ? { json } : {}) });
  }

  put(pathname, json) {
    return this.call('PUT', pathname, { json });
  }

  del(pathname) {
    return this.call('DELETE', pathname);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function eq(actual, expected, label = '值') {
  if (actual !== expected) {
    throw new Error(`${label} 不符合预期：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function waitFor(url, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = async () => {
      try {
        const response = await fetch(url);
        if (response.ok) {
          resolve();
          return;
        }
      } catch {
        // 服务还没起来
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`服务在 ${timeoutMs}ms 内没有就绪：${url}`));
        return;
      }
      setTimeout(tick, 250);
    };
    tick();
  });
}

function buildEpub() {
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>风起时</dc:title>
    <dc:creator>测试作者</dc:creator>
    <dc:description>一本只用于冒烟测试的 EPUB 小书。</dc:description>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>`;
  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 起点</title></head>
<body><h1>第一章 起点</h1><p>这是第一章的第一段。</p><p>这是第一章的第二段。</p></body></html>`;
  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章 归途</title></head>
<body><h1>第二章 归途</h1><p>这是第二章的第一段。</p><p>这是第二章的第二段。</p></body></html>`;
  return Buffer.from(
    zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(container),
      'OEBPS/content.opf': strToU8(opf),
      'OEBPS/ch1.xhtml': strToU8(ch1),
      'OEBPS/ch2.xhtml': strToU8(ch2),
    }),
  );
}

const passed = [];
const failed = [];

async function test(name, fn) {
  const started = Date.now();
  try {
    await fn();
    passed.push(name);
    console.log(`  ✓ ${name} (${Date.now() - started}ms)`);
  } catch (error) {
    failed.push({ name, error });
    console.log(`  ✗ ${name} (${Date.now() - started}ms)`);
    console.log(`      ${String(error?.message || error).slice(0, 600)}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

async function main() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhou-smoke-'));
  const logs = [];
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      MOZHOU_STORAGE: path.join(tempDir, 'storage'),
      MOZHOU_DB: path.join(tempDir, 'smoke.db'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => logs.push(String(chunk)));
  child.stderr.on('data', (chunk) => logs.push(String(chunk)));

  let exitInfo = null;
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => {
      exitInfo = { code, signal };
      resolve();
    });
  });

  const guest = new Client(base);
  const readerA = new Client(base);
  const readerB = new Client(base);
  const readerC = new Client(base);
  const stampTag = `凡人流${stamp.slice(-3)}`;
  const emailA = `reader-a-${stamp}@example.com`;
  const emailB = `reader-b-${stamp}@example.com`;
  const emailC = `reader-c-${stamp}@example.com`;

  let userIdA = null;
  let fanqieDetail = null;
  let qidianDetail = null;
  let fanqieChapter = null;
  let qidianChapter = null;
  let qidianPaidChapterId = '912648503';
  let tagFanOnBook1 = null;
  let tagClassicOnBook1 = null;
  let tagFanOnBook2 = null;
  let txtBook = null;
  let epubBook = null;

  try {
    await waitFor(`${base}/api/health`);

    section('书源与发现');

    await test('健康检查返回四个书源，其中番茄与起点可读', async () => {
      const r = await guest.get('/api/health');
      eq(r.status, 200, '状态码');
      eq(r.data.ok, true, 'ok');
      eq(r.data.sources.length, 4, '书源数');
      assert(r.data.readableSources.includes('fanqie') && r.data.readableSources.includes('qidian'), '可读书源应包含番茄与起点');
      const names = r.data.sources.map((item) => item.id).sort();
      eq(names.join(','), 'fanqie,jinjiang,qidian,zongheng', '书源 id');
    });

    await test('首页返回主推位、多个书榜与轮播', async () => {
      const r = await guest.get('/api/home');
      eq(r.status, 200, '状态码');
      assert(Array.isArray(r.data.featured) && r.data.featured.length === 3, '应有 3 个首页主推位');
      assert(r.data.shelves.length >= 5, '应至少有 5 个书榜');
      assert(r.data.sources.every((item) => item.status === 'ok'), '首页书源应正常');
      assert(r.data.shelves.every((shelf) => shelf.books.length > 0 && shelf.books.every((book) => book.title && book.bookId)), '书榜数据不完整');
      const shelfIds = r.data.shelves.map((shelf) => shelf.id);
      eq(new Set(shelfIds).size, shelfIds.length, '书榜 id 唯一性');
      const heroKeys = r.data.featured.map((book) => `${book.source}:${book.bookId}`);
      eq(new Set(heroKeys).size, 3, '主推书不重复');
    });

    await test('跨站搜索同时聚合四个书源并按相关度排序', async () => {
      const r = await guest.get(`/api/search?q=${encodeURIComponent('凡人修仙传')}`);
      eq(r.status, 200, '状态码');
      for (const id of ['fanqie', 'qidian', 'zongheng', 'jinjiang']) {
        const source = r.data.sources.find((item) => item.id === id);
        assert(source && source.status === 'ok', `${id} 搜索应成功`);
        assert(r.data.counts[id] === source.count, `${id} count 对齐`);
      }
      eq(r.data.counts.all, r.data.books.length, '合计数量');
      eq(r.data.counts.all, r.data.sources.reduce((sum, item) => sum + item.count, 0), '各源数量之和');
      assert(r.data.total === r.data.books.length, 'total 对齐');
      const qidianBook = r.data.books.find((book) => book.source === 'qidian' && book.bookId === '107580');
      assert(qidianBook && qidianBook.title === '凡人修仙传', '应能找到起点《凡人修仙传》');
      assert(r.data.books.some((book) => book.source === 'jinjiang' && book.bookId === '6429033'), '应能找到晋江《凡人修仙传》');
      assert(r.data.books.some((book) => book.source === 'zongheng' && book.bookId === '883256'), '应能找到纵横《雨墨修仙传》');
      const topThree = r.data.books.slice(0, 3).map((book) => `${book.sourceName}/${book.title}`);
      assert(topThree.includes('起点中文网/凡人修仙传') || topThree.includes('晋江文学城/凡人修仙传'), `相关书名次应靠前，实际：${topThree.join(' | ')}`);
      for (const book of r.data.books.slice(0, 10)) {
        assert(book.cover === null || String(book.cover).startsWith('/api/image?url='), '封面必须走本地图片代理');
      }
    });

    await test('按单一书源筛选搜索，并校验查询参数', async () => {
      const r = await guest.get(`/api/search?q=${encodeURIComponent('凡人修仙传')}&source=fanqie`);
      eq(r.status, 200, '状态码');
      assert(r.data.books.length > 0 && r.data.books.every((book) => book.source === 'fanqie'), '只返回番茄结果');
      eq(r.data.sources.length, 1, '只查询一个书源');
      const q = await guest.get(`/api/search?q=${encodeURIComponent('凡人修仙传')}&source=qidian`);
      eq(q.status, 200, '起点筛选状态码');
      assert(q.data.books.length > 0 && q.data.books.slice(0, 3).some((book) => book.bookId === '107580'), '起点结果应含目标书');
      const empty = await guest.get('/api/search?q=%20%20');
      eq(empty.status, 400, '空查询状态码');
      eq(empty.data.code, 'EMPTY_QUERY', '空查询错误码');
      const bad = await guest.get('/api/search?q=test&source=unknown');
      eq(bad.status, 400, '非法书源状态码');
      eq(bad.data.code, 'BAD_SOURCE', '非法书源错误码');
    });

    await test('番茄与起点详情：只统计并展示免费章节', async () => {
      const f = await guest.get('/api/book/fanqie/7143038691944959011');
      eq(f.status, 200, '番茄状态码');
      fanqieDetail = f.data;
      assert(fanqieDetail.title === '十日终焉', '番茄书名');
      assert(fanqieDetail.freeCount >= 1, '番茄免费章节数应大于 0');
      eq(fanqieDetail.paidCount, fanqieDetail.totalChapters - fanqieDetail.freeCount, '番茄付费章节数');
      assert(fanqieDetail.totalChapters > fanqieDetail.freeCount, '番茄应包含付费章节');
      assert(Array.isArray(fanqieDetail.catalog) && fanqieDetail.catalog.length > 0, '番茄应有免费目录');
      assert(fanqieDetail.catalog.every((volume) => volume.chapters.every((chapter) => chapter.id && chapter.title)), '目录章节应完整');
      assert(fanqieDetail.firstChapterId, '番茄首章 id');
      assert(!('freeChapters' in fanqieDetail), '详情不应泄露 freeChapters 内部字段');

      const q = await guest.get('/api/book/qidian/107580');
      eq(q.status, 200, '起点状态码');
      qidianDetail = q.data;
      assert(qidianDetail.title === '凡人修仙传', '起点书名');
      assert(qidianDetail.freeCount >= 200 && qidianDetail.totalChapters >= 2600, '起点免费/总章节数');
      eq(qidianDetail.paidCount, qidianDetail.totalChapters - qidianDetail.freeCount, '起点付费章节数');
      assert(qidianDetail.catalog.length >= 4, '起点目录应包含多个分卷');
      assert(qidianDetail.firstChapterId, '起点首章 id');
      assert(qidianDetail.firstChapterId !== '912648503', '起点首章不应是付费章');
    });

    await test('元数据书源（纵横、晋江）详情可用且标明不可读', async () => {
      const z = await guest.get('/api/book/zongheng/883256');
      eq(z.status, 200, '纵横状态码');
      eq(z.data.title, '雨墨修仙传', '纵横书名不应带多余空格');
      eq(z.data.readable, false, '纵横不应可直接阅读');
      assert(!('catalog' in z.data), '元数据书源不应返回目录');
      assert(z.data.officialUrl.includes('zongheng.com'), '纵横官方链接');

      const j = await guest.get('/api/book/jinjiang/6429033');
      eq(j.status, 200, '晋江状态码');
      eq(j.data.title, '凡人修仙传', '晋江书名');
      eq(j.data.author, '冷无忧', '晋江作者');
      eq(j.data.readable, false, '晋江不应可直接阅读');
      assert(j.data.officialUrl.includes('jjwxc.net'), '晋江官方链接');
    });

    await test('封面代理只放行白名单并返回真实图片', async () => {
      assert(fanqieDetail?.cover?.startsWith('/api/image?url='), '番茄详情应提供代理封面');
      const r = await guest.get(fanqieDetail.cover, { binary: true });
      eq(r.status, 200, '封面代理状态码');
      const type = r.headers.get('content-type') || '';
      assert(type.startsWith('image/'), `封面类型应为图片，实际 ${type}`);
      assert(r.data.length > 2000, '封面字节数太小');
      const blocked = await guest.get(`/api/image?url=${encodeURIComponent(`${base}/api/health`)}`);
      eq(blocked.status, 400, '内网图片地址应被拒绝');
    });

    await test('免费章节正文可读，付费章节被后端拦截', async () => {
      const f = await guest.get(`/api/chapter/fanqie/${fanqieDetail.bookId}/${fanqieDetail.firstChapterId}`);
      eq(f.status, 200, '番茄章节状态码');
      fanqieChapter = f.data;
      assert(fanqieChapter.chapter.paragraphs.length > 10, '番茄正文段落太少');
      assert(fanqieChapter.chapter.paragraphs.every((item) => typeof item === 'string' && item.length > 0), '番茄段落格式');
      assert(fanqieChapter.freeTotal >= 1 && fanqieChapter.paidRemaining >= 1, '番茄免费/付费信息');
      eq(fanqieChapter.nav.position, 1, '番茄首章位置');
      assert(fanqieChapter.nav.next && fanqieChapter.nav.next.id, '番茄下一章');

      const q = await guest.get(`/api/chapter/qidian/107580/${qidianDetail.firstChapterId}`);
      eq(q.status, 200, '起点章节状态码');
      qidianChapter = q.data;
      assert(qidianChapter.chapter.paragraphs.length > 20, '起点正文段落太少');
      assert(qidianChapter.chapter.title.includes('山边小村') || qidianChapter.chapter.wordCount > 1500, '起点首章内容异常');
      assert(qidianChapter.book.title === '凡人修仙传', '起点章节所属书');
      assert(qidianChapter.nav.position > 1, '起点从正文首章开始，应跳过前面的作品相关');

      const paid = await guest.get(`/api/chapter/qidian/107580/${qidianPaidChapterId}`);
      eq(paid.status, 403, '付费章节状态码');
      eq(paid.data.code, 'PAID_CHAPTER', '付费章节错误码');
      assert(paid.data.officialUrl, '付费提示应带官方链接');
      assert(!paid.data.chapter, '付费响应不得包含正文');

      const meta = await guest.get('/api/chapter/zongheng/883256/1');
      eq(meta.status, 400, '元数据书源章节状态码');
      eq(meta.data.code, 'NOT_READABLE', '元数据书源错误码');
    });

    section('账户与云端');

    await test('未登录访问云端接口返回 401', async () => {
      const r = await guest.get('/api/me/sync');
      eq(r.status, 401, '状态码');
      eq(r.data.code, 'AUTH_REQUIRED', '错误码');
    });

    await test('注册参数校验、成功注册与会话 cookie', async () => {
      const invalidEmail = await readerA.post('/api/auth/register', { email: 'not-an-email', password: PASSWORD });
      eq(invalidEmail.status, 400, '非法邮箱状态码');
      eq(invalidEmail.data.code, 'INVALID_EMAIL', '非法邮箱错误码');
      const weak = await readerA.post('/api/auth/register', { email: emailA, password: '123' });
      eq(weak.status, 400, '弱密码状态码');
      eq(weak.data.code, 'WEAK_PASSWORD', '弱密码错误码');
      const ok = await readerA.post('/api/auth/register', { email: emailA, password: PASSWORD, name: '读者甲' });
      eq(ok.status, 201, '注册状态码');
      userIdA = ok.data.user.id;
      eq(ok.data.user.email, emailA, '注册邮箱');
      eq(ok.data.user.name, '读者甲', '注册昵称');
      assert(readerA.cookies.has('mz_session'), '注册后应收到会话 cookie');
      const me = await readerA.get('/api/auth/me');
      eq(me.status, 200, 'me 状态码');
      eq(me.data.user.id, userIdA, 'me 用户 id');
      const duplicate = new Client(base);
      const dup = await duplicate.post('/api/auth/register', { email: emailA, password: PASSWORD });
      eq(dup.status, 409, '重复注册状态码');
      eq(dup.data.code, 'EMAIL_TAKEN', '重复注册错误码');
    });

    await test('退出登录、错误密码与重新登录', async () => {
      const out = await readerA.post('/api/auth/logout');
      eq(out.status, 200, '退出状态码');
      eq((await readerA.get('/api/auth/me')).data.user, null, '退出后应无登录态');
      const wrong = await readerA.post('/api/auth/login', { email: emailA, password: 'WrongPass!2026' });
      eq(wrong.status, 401, '错误密码状态码');
      eq(wrong.data.code, 'INVALID_CREDENTIALS', '错误密码错误码');
      const ok = await readerA.post('/api/auth/login', { email: emailA, password: PASSWORD });
      eq(ok.status, 200, '重新登录状态码');
      eq(ok.data.user.id, userIdA, '重新登录用户 id');
      const me = await readerA.get('/api/auth/me');
      eq(me.data.user.id, userIdA, '登录后的会话');
    });

    await test('注册第二、第三个读者账号', async () => {
      const b = await readerB.post('/api/auth/register', { email: emailB, password: PASSWORD, name: '读者乙' });
      eq(b.status, 201, '读者乙注册');
      const c = await readerC.post('/api/auth/register', { email: emailC, password: PASSWORD, name: '读者丙' });
      eq(c.status, 201, '读者丙注册');
      assert(b.data.user.id !== c.data.user.id && b.data.user.id !== userIdA, '用户 id 应互不相同');
      const syncB = await readerB.get('/api/me/sync');
      eq(syncB.data.stats.shelfCount, 0, '新账号书架应为空');
      eq(syncB.data.stats.progressCount, 0, '新账号进度应为空');
    });

    await test('云端书架、阅读进度与阅读设置可保存并同步', async () => {
      const add = await readerA.post('/api/me/shelf', { source: 'qidian', bookId: '107580' });
      eq(add.status, 201, '加入书架状态码');
      assert(add.data.item && add.data.item.title === '凡人修仙传', '书架项书名');
      await readerA.post('/api/me/shelf', { source: 'qidian', bookId: '107580' });
      const chapterId = qidianDetail.firstChapterId;
      const progress = await readerA.put('/api/me/progress', {
        source: 'qidian',
        bookId: '107580',
        chapterId,
        chapterTitle: qidianChapter.chapter.title,
        chapterIndex: qidianChapter.nav.position,
        position: qidianChapter.nav.position,
        totalChapters: qidianDetail.freeCount,
      });
      eq(progress.status, 200, '保存进度状态码');
      eq(progress.data.progress.chapterId, chapterId, '保存的章节 id');

      const settings = {
        theme: 'sepia',
        fontSize: 22,
        lineHeight: 'loose',
        fontFamily: 'sans',
        width: 'wide',
      };
      const put = await readerA.put('/api/me/settings', { settings });
      eq(put.status, 200, '保存设置状态码');
      for (const [key, value] of Object.entries(settings)) eq(put.data.settings[key], value, `设置 ${key}`);
      const clamped = await readerA.put('/api/me/settings', { settings: { theme: 'unknown', fontSize: 99 } });
      eq(clamped.data.settings.theme, 'sepia', '非法主题不应覆盖旧值');
      eq(clamped.data.settings.fontSize, 32, '字号应被限制在 32');
      await readerA.put('/api/me/settings', { settings });

      const sync = await readerA.get('/api/me/sync');
      eq(sync.status, 200, '同步状态码');
      eq(sync.data.stats.shelfCount, 1, '重复加入书架不应重复计数');
      eq(sync.data.stats.progressCount, 1, '进度数量');
      eq(sync.data.shelf[0].progress.chapterId, chapterId, '书架项带进度');
      eq(sync.data.settings.theme, 'sepia', '同步返回阅读主题');
      const items = await readerA.get('/api/me/shelf');
      eq(items.data.items.length, 1, '书架接口数量');
      const progressItems = await readerA.get('/api/me/progress');
      eq(progressItems.data.items.length, 1, '进度接口数量');
      eq(progressItems.data.items[0].progress.chapterId, chapterId, '进度接口章节');

      const syncB = await readerB.get('/api/me/sync');
      eq(syncB.data.stats.shelfCount, 0, '另一个账号看不到甲的书架');
      eq(syncB.data.user.id !== sync.data.user.id, true, '同步返回各自用户');
    });

    section('本地书籍导入与私人书架');

    await test('导入 TXT：自动分章、自动入架并可阅读', async () => {
      const txt = [
        '第一章 初见',
        '山风从窗缝里钻进来。',
        '他把书合上。',
        '',
        '第二章 远行',
        '天色还没亮。',
        '脚步声已经远了。',
        '',
        '第三章 归来',
        '三年后他回到小镇。',
        '一切都变了。',
      ].join('\n');
      const filename = '《冒烟测试》作者：测试作者.txt';
      const r = await readerA.call('POST', `/api/me/import?filename=${encodeURIComponent(filename)}`, {
        body: Buffer.from(txt, 'utf8'),
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
      eq(r.status, 201, 'TXT 导入状态码');
      txtBook = r.data.book;
      assert(txtBook.source === 'local' && txtBook.isLocal === true, '导入书应为本地书');
      eq(txtBook.title, '冒烟测试', '文件名解析书名');
      eq(txtBook.author, '测试作者', '文件名解析作者');
      eq(txtBook.totalChapters, 3, 'TXT 章节数');
      eq(txtBook.freeCount, 3, 'TXT 全部章节免费');
      eq(txtBook.catalog.length, 1, 'TXT 目录分卷');
      eq(txtBook.catalog[0].chapters.length, 3, 'TXT 目录章节数');
      eq(txtBook.catalog[0].chapters[0].title, '第一章 初见', 'TXT 首章标题');

      const detail = await readerA.get(`/api/book/local/${txtBook.bookId}`);
      eq(detail.status, 200, '本地详情状态码');
      eq(detail.data.title, '冒烟测试', '本地详情书名');
      const chapter = await readerA.get(`/api/chapter/local/${txtBook.bookId}/c1`);
      eq(chapter.status, 200, '本地章节状态码');
      eq(chapter.data.chapter.paragraphs.length, 2, '本地首章段落数');
      eq(chapter.data.chapter.paragraphs[0], '山风从窗缝里钻进来。', '本地正文首段');
      eq(chapter.data.nav.next.id, 'c2', '本地下一章');
      eq(chapter.data.freeTotal, 3, '本地免费章节');

      const guestBook = await guest.get(`/api/book/local/${txtBook.bookId}`);
      eq(guestBook.status, 401, '游客读取本地书状态码');
      const guestChapter = await guest.get(`/api/chapter/local/${txtBook.bookId}/c1`);
      eq(guestChapter.status, 401, '游客读取本地章节状态码');
      const other = await readerB.get(`/api/book/local/${txtBook.bookId}`);
      eq(other.status, 404, '他人读取本地书应为 404');
      const otherChapter = await readerB.get(`/api/chapter/local/${txtBook.bookId}/c1`);
      eq(otherChapter.status, 404, '他人读取本地章节应为 404');
    });

    await test('本地书自动进入书架，私人内容不参与公开标签', async () => {
      const sync = await readerA.get('/api/me/sync');
      assert(sync.data.shelf.some((item) => item.source === 'local' && item.bookId === txtBook.bookId), '导入书应自动入架');
      eq(sync.data.stats.shelfCount, 2, '书架应含起点书与导入书');
      const tag = await readerA.post(`/api/books/local/${txtBook.bookId}/tags`, { name: '测试标签' });
      eq(tag.status, 400, '本地书打标签状态码');
      eq(tag.data.code, 'LOCAL_NOT_TAGGABLE', '本地书打标签错误码');
      const imports = await readerA.get('/api/me/imports');
      eq(imports.status, 200, '导入列表状态码');
      assert(imports.data.items.some((item) => item.bookId === txtBook.bookId && item.importInfo.format === 'txt'), '导入列表应含 TXT');
    });

    await test('导入 EPUB：读取 OPF 元数据与顺序章节', async () => {
      const r = await readerA.call('POST', `/api/me/import?filename=${encodeURIComponent('风起时.epub')}`, {
        body: buildEpub(),
        headers: { 'content-type': 'application/epub+zip' },
      });
      eq(r.status, 201, 'EPUB 导入状态码');
      epubBook = r.data.book;
      eq(epubBook.source, 'local', 'EPUB 来源');
      eq(epubBook.title, '风起时', 'EPUB 书名');
      eq(epubBook.author, '测试作者', 'EPUB 作者');
      eq(epubBook.totalChapters, 2, 'EPUB 章节数');
      eq(epubBook.catalog[0].chapters[0].title, '第一章 起点', 'EPUB 首章标题');
      eq(epubBook.catalog[0].chapters[1].title, '第二章 归途', 'EPUB 次章标题');
      const chapter = await readerA.get(`/api/chapter/local/${epubBook.bookId}/c2`);
      eq(chapter.status, 200, 'EPUB 章节状态码');
      eq(chapter.data.chapter.paragraphs[0], '这是第二章的第一段。', 'EPUB 正文首段');
      eq(chapter.data.nav.prev.id, 'c1', 'EPUB 上一章');
      eq(chapter.data.nav.next, null, 'EPUB 最后一章');
    });

    await test('非法导入请求被拒绝', async () => {
      const pdf = await readerA.call('POST', `/api/me/import?filename=${encodeURIComponent('bad.pdf')}`, {
        body: Buffer.from('%PDF-1.4'),
        headers: { 'content-type': 'application/pdf' },
      });
      eq(pdf.status, 400, 'PDF 状态码');
      eq(pdf.data.code, 'UNSUPPORTED_FORMAT', 'PDF 错误码');
      const empty = await readerA.call('POST', `/api/me/import?filename=${encodeURIComponent('空.txt')}`, {
        body: Buffer.alloc(0),
        headers: { 'content-type': 'text/plain' },
      });
      eq(empty.status, 400, '空文件状态码');
      eq(empty.data.code, 'EMPTY_FILE', '空文件错误码');
      const noName = await readerA.call('POST', '/api/me/import', {
        body: Buffer.from('第一章 测试\n正文'),
        headers: { 'content-type': 'text/plain' },
      });
      eq(noName.status, 400, '缺文件名状态码');
      eq(noName.data.code, 'MISSING_FILENAME', '缺文件名错误码');
      const guestImport = await guest.call('POST', `/api/me/import?filename=${encodeURIComponent('不给.txt')}`, {
        body: Buffer.from('正文'),
        headers: { 'content-type': 'text/plain' },
      });
      eq(guestImport.status, 401, '游客导入状态码');
    });

    await test('删除导入书籍后书架和阅读入口同步移除', async () => {
      const before = await readerA.get('/api/me/sync');
      eq(before.data.stats.shelfCount, 3, '删除前书架数量');
      const del = await readerA.del(`/api/me/imports/${txtBook.bookId}`);
      eq(del.status, 200, '删除导入状态码');
      eq(del.data.removed, true, '删除结果');
      const after = await readerA.get('/api/me/sync');
      eq(after.data.stats.shelfCount, 2, '删除后书架数量');
      assert(!after.data.shelf.some((item) => item.bookId === txtBook.bookId), '书架不应再含已删书');
      const gone = await readerA.get(`/api/book/local/${txtBook.bookId}`);
      eq(gone.status, 404, '已删书详情状态码');
      const otherDelete = await readerB.del(`/api/me/imports/${epubBook.bookId}`);
      eq(otherDelete.status, 404, '删除他人书籍状态码');
      const imports = await readerA.get('/api/me/imports');
      eq(imports.data.items.length, 1, '剩余导入数量');
      eq(imports.data.items[0].bookId, epubBook.bookId, '剩余导入为 EPUB');
    });

    section('公开标签、投票与标签查书');

    await test('给书添加标签：创建者自动获得一张同意票', async () => {
      const empty = await readerA.get('/api/books/qidian/107580/tags');
      eq(empty.status, 200, '标签列表状态码');
      eq(empty.data.tags.length, 0, '初始标签为空');
      const added = await readerA.post('/api/books/qidian/107580/tags', { name: '凡人流' });
      eq(added.status, 201, '添加标签状态码');
      tagFanOnBook1 = added.data.tags.find((tag) => tag.name === '凡人流');
      assert(tagFanOnBook1, '返回应包含新标签');
      eq(tagFanOnBook1.agreeCount, 1, '创建者自动同意');
      eq(tagFanOnBook1.disagreeCount, 0, '初始反对票');
      eq(tagFanOnBook1.myVote, 1, '创建者 myVote');
      const dup = await readerA.post('/api/books/qidian/107580/tags', { name: '  #凡人流  ' });
      eq(dup.status, 409, '重复标签状态码');
      eq(dup.data.code, 'TAG_EXISTS', '重复标签错误码');
      eq(dup.data.bookTagId, tagFanOnBook1.bookTagId, '重复标签返回已有 id');
    });

    await test('标签投票：同意、反对、取消会改变排序与个人投票状态', async () => {
      const added = await readerB.post('/api/books/qidian/107580/tags', { name: '古典仙侠' });
      eq(added.status, 201, '第二个标签状态码');
      tagClassicOnBook1 = added.data.tags.find((tag) => tag.name === '古典仙侠');
      assert(tagClassicOnBook1, '应返回古典仙侠标签');
      eq((await readerB.post('/api/books/qidian/107580/tags', { name: '凡人流' })).data.code, 'TAG_EXISTS', '同书重复添加应冲突');

      const up = await readerA.put(`/api/books/qidian/107580/tags/${tagClassicOnBook1.bookTagId}/vote`, { vote: 1 });
      eq(up.status, 200, '同意票状态码');
      eq(up.data.tags[0].name, '古典仙侠', '2 票标签应排第一');
      eq(up.data.tags[0].agreeCount, 2, '同意票数');
      eq(up.data.tags[0].myVote, 1, '同意后的 myVote');

      const down = await readerA.put(`/api/books/qidian/107580/tags/${tagClassicOnBook1.bookTagId}/vote`, { vote: -1 });
      eq(down.status, 200, '反对票状态码');
      eq(down.data.tags[0].name, '凡人流', '同为 1 票时 0 反对应排前');
      const classicAfterDown = down.data.tags.find((tag) => tag.name === '古典仙侠');
      eq(classicAfterDown.agreeCount, 1, '改投反对后的同意票');
      eq(classicAfterDown.disagreeCount, 1, '改投反对后的反对票');
      eq(classicAfterDown.myVote, -1, '改投反对后的 myVote');

      const clear = await readerA.put(`/api/books/qidian/107580/tags/${tagClassicOnBook1.bookTagId}/vote`, { vote: 0 });
      eq(clear.status, 200, '取消投票状态码');
      const classicAfterClear = clear.data.tags.find((tag) => tag.name === '古典仙侠');
      eq(classicAfterClear.agreeCount, 1, '取消后的同意票');
      eq(classicAfterClear.disagreeCount, 0, '取消后的反对票');
      eq(classicAfterClear.myVote, 0, '取消后的 myVote');
      eq(clear.data.tags[0].name, '凡人流', '同票同反对时按创建时间排序');
    });

    await test('非法标签与非法投票被拒绝', async () => {
      const bad = await readerA.post('/api/books/qidian/107580/tags', { name: '!!!' });
      eq(bad.status, 400, '非法标签状态码');
      eq(bad.data.code, 'INVALID_TAG', '非法标签错误码');
      const long = await readerA.post('/api/books/qidian/107580/tags', { name: '这是一个超过二十个字符的超级无敌长标签名呀' });
      eq(long.status, 400, '超长标签状态码');
      eq(long.data.code, 'TAG_TOO_LONG', '超长标签错误码');
      const vote = await readerA.put(`/api/books/qidian/107580/tags/${tagFanOnBook1.bookTagId}/vote`, { vote: 2 });
      eq(vote.status, 400, '非法投票状态码');
      eq(vote.data.code, 'INVALID_VOTE', '非法投票错误码');
    });

    await test('热门标签按同意票聚合排序，标签搜索按票数排列书籍', async () => {
      const book2 = { source: 'qidian', bookId: '1046092380' };
      const added = await readerB.post(`/api/books/${book2.source}/${book2.bookId}/tags`, { name: '凡人流' });
      eq(added.status, 201, '第二本书添加同名标签');
      tagFanOnBook2 = added.data.tags.find((tag) => tag.name === '凡人流');
      const voted = await readerC.put(`/api/books/${book2.source}/${book2.bookId}/tags/${tagFanOnBook2.bookTagId}/vote`, { vote: 1 });
      eq(voted.status, 200, '第三位读者投票状态码');
      eq(voted.data.tags.find((tag) => tag.name === '凡人流').agreeCount, 2, '第二本书同意票');

      const popular = await readerA.get(`/api/tags?q=${encodeURIComponent('凡人')}`);
      eq(popular.status, 200, '热门标签状态码');
      const stat = popular.data.tags.find((tag) => tag.name === '凡人流');
      assert(stat, '热门标签应含凡人流');
      eq(stat.bookCount, 2, '标签覆盖书籍数');
      eq(stat.agreeCount, 3, '标签总同意票');
      eq(stat.disagreeCount, 0, '标签总反对票');

      const search = await readerA.get(`/api/tags/search?tags=${encodeURIComponent('凡人流')}`);
      eq(search.status, 200, '标签查书状态码');
      eq(search.data.total, 2, '标签查书结果数');
      eq(search.data.books[0].bookId, '1046092380', '同标签下 2 票的书应排第一');
      eq(search.data.books[0].agreeCount, undefined, 'agreeCount 应在 matchedTags 内');
      eq(search.data.books[0].matchedTags[0].agreeCount, 2, '第一本书的匹配标签票数');
      eq(search.data.books[1].bookId, '107580', '1 票的书排第二');
      eq(search.data.books[1].matchedTags[0].agreeCount, 1, '第二本书的匹配标签票数');
      assert(search.data.books.every((book) => book.topTags && Array.isArray(book.matchedTags)), '标签查书应带标签信息');

      const any = await readerA.get(`/api/tags/search?tags=${encodeURIComponent('凡人流,古典仙侠')}&mode=any`);
      eq(any.status, 200, '多标签 any 状态码');
      eq(any.data.total, 2, 'any 模式不重复返回书');
      const first = any.data.books.find((book) => book.bookId === '107580');
      eq(first.matchedTags.length, 2, '第一本书应匹配两个标签');
      eq(any.data.books.find((book) => book.bookId === '1046092380').matchedTags.length, 1, '第二本书匹配一个标签');

      const all = await readerA.get(`/api/tags/search?tags=${encodeURIComponent('凡人流,古典仙侠')}&mode=all`);
      eq(all.status, 200, '多标签 all 状态码');
      eq(all.data.total, 1, 'all 模式要求同时匹配');
      eq(all.data.books[0].bookId, '107580', '同时匹配两标签的书');
      const missing = await readerA.get(`/api/tags/search?tags=${encodeURIComponent('凡人流,完全不会存在的标签')}`);
      eq(missing.status, 200, '含不存在标签状态码');
      eq(missing.data.missing.length, 1, '应报告缺失标签');
      const empty = await readerA.get('/api/tags/search?tags=');
      eq(empty.status, 400, '空标签查询状态码');
      eq(empty.data.code, 'EMPTY_TAGS', '空标签错误码');
    });

    section('排行榜算法');

    await test('阅读人数按去重读者统计，重复打开不重复计人', async () => {
      const firstQidian = await readerA.get(`/api/chapter/qidian/107580/${qidianDetail.firstChapterId}`);
      eq(firstQidian.status, 200, '读者甲第一次阅读');
      await readerA.get(`/api/chapter/qidian/107580/${qidianDetail.firstChapterId}`);
      const firstForB = await readerB.get(`/api/chapter/qidian/107580/${qidianDetail.firstChapterId}`);
      eq(firstForB.status, 200, '读者乙阅读');

      const total = await guest.get('/api/rankings/total');
      eq(total.status, 200, '总榜状态码');
      eq(total.data.type, 'total', '总榜类型');
      assert(total.data.algorithm && total.data.algorithm.metric.includes('阅读人数'), '总榜算法应说明阅读人数');
      assert(total.data.items.length >= 2, '总榜至少有两条记录');
      const top = total.data.items[0];
      eq(top.source, 'qidian', '总榜第一来源');
      eq(top.bookId, '107580', '总榜第一书名');
      eq(top.title, '凡人修仙传', '总榜第一书名');
      eq(top.readers, 3, '去重读者数：游客、读者甲、读者乙');
      eq(top.weekReaders, 3, '近 7 日活跃读者');
      eq(top.opens, 4, '打开次数：游客 1 + 读者甲 2 + 读者乙 1');
      eq(top.rank, 1, '总榜名次');
      assert(total.data.items.every((item, index) => item.rank === index + 1 && item.source !== 'local' && item.readable === true), '总榜只含可读外部书');
      const fanqieRow = total.data.items.find((item) => item.source === 'fanqie' && item.bookId === '7143038691944959011');
      assert(fanqieRow && fanqieRow.readers === 1, '番茄书应有 1 位读者');
      assert(total.data.items.every((item, index, list) => index === 0 || list[index - 1].readers >= item.readers), '总榜按读者数降序');
    });

    await test('标签榜按对应标签的同意票排序并说明算法', async () => {
      const ranking = await guest.get(`/api/rankings/tag?tag=${encodeURIComponent('凡人流')}`);
      eq(ranking.status, 200, '标签榜状态码');
      eq(ranking.data.type, 'tag', '标签榜类型');
      assert(ranking.data.algorithm && ranking.data.algorithm.metric.includes('同意'), '标签榜算法应说明同意票');
      eq(ranking.data.items.length, 2, '标签榜条目数');
      eq(ranking.data.items[0].bookId, '1046092380', '标签榜第一');
      eq(ranking.data.items[0].agreeCount, 2, '标签榜第一同意票');
      eq(ranking.data.items[0].rank, 1, '第一名的 rank');
      eq(ranking.data.items[1].bookId, '107580', '标签榜第二');
      eq(ranking.data.items[1].agreeCount, 1, '标签榜第二同意票');
      eq(ranking.data.items[1].readers, 3, '标签榜附带阅读人数');
      eq(ranking.data.items[1].rank, 2, '第二名的 rank');
      const missing = await guest.get(`/api/rankings/tag?tag=${encodeURIComponent('完全没有的标签')}`);
      eq(missing.status, 200, '标签不存在状态码');
      eq(missing.data.tag, null, '不存在标签应为 null');
      eq(missing.data.items.length, 0, '不存在标签榜单为空');
      const noTag = await guest.get('/api/rankings/tag');
      eq(noTag.status, 400, '缺少标签状态码');
      eq(noTag.data.code, 'BAD_TAG', '缺少标签错误码');
    });

    section('流媒体预留与接口边界');

    await test('流媒体接口返回视频/音频/直播预留位，内容流为空', async () => {
      const r = await guest.get('/api/media');
      eq(r.status, 200, '状态码');
      assert(Array.isArray(r.data.slots) && r.data.slots.length >= 4, '应有 4 个预留位');
      for (const slot of r.data.slots) {
        assert(slot.id && slot.title && slot.kind, '预留位字段不完整');
        eq(slot.status, 'reserved', '预留位状态');
      }
      assert(r.data.slots.some((slot) => slot.kind === 'video'), '应预留视频位');
      assert(r.data.slots.some((slot) => slot.kind === 'audio'), '应预留音频位');
      assert(r.data.slots.some((slot) => slot.kind === 'live'), '应预留直播位');
      eq(Array.isArray(r.data.items) && r.data.items.length, 0, '当前内容流应为空');
    });

    await test('未知接口、方法不支持与非法 JSON 返回结构化错误', async () => {
      const missing = await guest.get('/api/not-exist');
      eq(missing.status, 404, '未知接口状态码');
      eq(missing.data.code, 'API_NOT_FOUND', '未知接口错误码');
      const method = await guest.call('DELETE', '/api/health');
      eq(method.status, 405, '方法不支持状态码');
      eq(method.data.code, 'METHOD_NOT_ALLOWED', '方法不支持错误码');
      const malformed = await guest.call('POST', '/api/auth/login', {
        body: '{"email":',
        headers: { 'content-type': 'application/json' },
      });
      eq(malformed.status, 400, '非法 JSON 状态码');
      eq(malformed.data.code, 'INVALID_JSON', '非法 JSON 错误码');
      const status = await guest.get('/api/status');
      eq(status.status, 404, '非 API 路径的未知接口');
    });
  } finally {
    if (child && !exitInfo) {
      child.kill();
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))]);
      if (!exitInfo) child.kill('SIGKILL');
    }
    child?.stdout?.destroy();
    child?.stderr?.destroy();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
  }

  const elapsed = ((Date.now() - globalThis.__smokeStartedAt) / 1000).toFixed(1);
  console.log(`\n结果：通过 ${passed.length} 项，失败 ${failed.length} 项，用时 ${elapsed}s`);
  if (failed.length) {
    console.log('\n失败详情：');
    for (const item of failed) console.log(`- ${item.name}\n  ${item.error?.stack || item.error}`);
    if (logs.length) {
      console.log('\n服务端日志（最近 60 行）：');
      console.log(logs.join('').split(/\r?\n/).slice(-60).join('\n'));
    }
    process.exitCode = 1;
  }
}

globalThis.__smokeStartedAt = Date.now();
main().catch((error) => {
  console.error('测试启动失败：', error);
  process.exitCode = 1;
});
