/* 墨舟 · 演示数据
 * 创建演示账号、三本可读好书、两本资料型书目，以及读者数、书架、进度、标签和投票。
 * 可重复运行：不会重复创建账号/书籍/标签，投票按脚本设定覆盖。
 */

import { db, get, run, nowIso } from '../src/db.mjs';
import { hashPassword, normalizeDisplayName } from '../src/auth.mjs';
import { ensureCatalogBook, bookKey, recordBookOpen } from '../src/services/catalog.mjs';
import { addBookTag, voteBookTag } from '../src/services/tags.mjs';
import { addShelfItem, saveProgress } from '../src/services/library.mjs';
import { DB_PATH } from '../src/config.mjs';

const DEMO_PASSWORD = 'Mozhou@2026';
const DEMO_USERS = [
  { email: 'demo1@mozhou.local', name: '阿舟' },
  { email: 'demo2@mozhou.local', name: '晚灯' },
  { email: 'demo3@mozhou.local', name: '听雨' },
  { email: 'demo4@mozhou.local', name: '山月' },
  { email: 'demo5@mozhou.local', name: '松风' },
];

const BOOKS = {
  fanren: { source: 'qidian', id: '107580', label: '凡人修仙传' },
  rishi: { source: 'fanqie', id: '7143038691944959011', label: '十日终焉' },
  fanrenTongren: { source: 'qidian', id: '1046092380', label: '凡人修仙传：我在凡人穿越诸天' },
  yumo: { source: 'zongheng', id: '883256', label: '雨墨修仙传' },
  jjFanren: { source: 'jinjiang', id: '6429033', label: '凡人修仙传（晋江）' },
};

// [creatorIndex, [[userIndex, vote], ...]]
const TAG_PLAN = [
  { book: 'fanren', name: '凡人流', creator: 0, votes: [[0, 1], [1, 1], [2, 1], [3, -1]] },
  { book: 'fanren', name: '经典', creator: 1, votes: [[1, 1], [2, 1], [3, 1]] },
  { book: 'fanren', name: '成长流', creator: 2, votes: [[2, 1], [3, 1], [4, 1]] },
  { book: 'rishi', name: '无限流', creator: 0, votes: [[0, 1], [1, 1], [2, 1], [3, 1], [4, -1]] },
  { book: 'rishi', name: '智斗', creator: 1, votes: [[1, 1], [2, 1], [3, 1], [0, -1]] },
  { book: 'rishi', name: '群像', creator: 2, votes: [[2, 1], [3, 1], [4, 1]] },
  { book: 'fanrenTongren', name: '同人', creator: 0, votes: [[0, 1], [1, 1], [2, 1]] },
  { book: 'fanrenTongren', name: '穿越', creator: 1, votes: [[1, 1], [2, 1], [3, 1]] },
  { book: 'fanrenTongren', name: '凡人流', creator: 2, votes: [[2, 1], [3, 1], [0, -1]] },
  { book: 'yumo', name: '凡人流', creator: 3, votes: [[3, 1], [4, 1]] },
  { book: 'yumo', name: '草根崛起', creator: 4, votes: [[4, 1], [2, 1], [3, 1]] },
  { book: 'jjFanren', name: '古典仙侠', creator: 0, votes: [[0, 1], [1, 1], [2, 1]] },
];

const READER_PLAN = {
  fanren: ['u:0', 'u:1', 'u:2', 'u:3', 'g:seed-guest-1', 'g:seed-guest-2', 'u:0'],
  rishi: ['u:1', 'u:2', 'g:seed-guest-1', 'g:seed-guest-3', 'u:1'],
  fanrenTongren: ['u:0', 'g:seed-guest-2'],
};

function accountFor(index, email, name) {
  const normalizedEmail = email.toLowerCase();
  const displayName = normalizeDisplayName(name, '读者');
  let row = get('SELECT * FROM users WHERE email = ?', normalizedEmail);
  const passwordHash = globalThis.__mozhouSeedHash;
  if (!row) {
    const result = run(
      'INSERT INTO users (email, name, password_hash, settings_json, created_at) VALUES (?, ?, ?, NULL, ?)',
      normalizedEmail,
      displayName,
      passwordHash,
      nowIso(),
    );
    row = get('SELECT * FROM users WHERE id = ?', Number(result.lastInsertRowid));
  } else {
    run('UPDATE users SET name = ?, password_hash = ? WHERE id = ?', displayName, passwordHash, row.id);
    row = get('SELECT * FROM users WHERE id = ?', row.id);
  }
  return { id: Number(row.id), email: row.email, name: row.name, seedIndex: index };
}

async function loadBook(key) {
  const plan = BOOKS[key];
  if (!plan) throw new Error(`未知书目：${key}`);
  const detail = await ensureCatalogBook(plan.source, plan.id);
  console.log(`  书源已就绪：${plan.label} [${plan.source}:${plan.id}] 免费 ${detail.freeCount} 章`);
  return detail;
}

async function main() {
  console.log('墨舟演示数据初始化...\n');
  console.log('1. 创建演示账号');
  globalThis.__mozhouSeedHash = await hashPassword(DEMO_PASSWORD);
  const users = DEMO_USERS.map((item, index) => {
    const user = accountFor(index, item.email, item.name);
    console.log(`   ${user.name} <${user.email}>`);
    return user;
  });
  delete globalThis.__mozhouSeedHash;

  console.log('\n2. 拉取并收录演示书籍（首次会访问公开书源，失败的书目会跳过）');
  const loaded = new Map();
  for (const [name, plan] of Object.entries(BOOKS)) {
    try {
      loaded.set(name, await loadBook(name));
    } catch (error) {
      if (name === 'fanren' || name === 'rishi' || name === 'fanrenTongren') {
        throw new Error(`可读演示书目《${plan.label}》载入失败：${error?.message || error}`);
      }
      console.warn(`  跳过资料型书目《${plan.label}》：${error?.message || error}`);
    }
  }

  console.log('\n3. 记录阅读人数（总榜依据：独立读者数，重复打开只增加 opens）');
  for (const [name, readers] of Object.entries(READER_PLAN)) {
    if (!loaded.has(name)) continue;
    const plan = BOOKS[name];
    for (const reader of readers) {
      recordBookOpen(bookKey(plan.source, plan.id), reader.startsWith('u:') ? `u:${users[Number(reader.slice(2))].id}` : reader);
    }
    console.log(`   《${plan.label}》 ${new Set(readers.map((r) => (r.startsWith('u:') ? `u:${users[Number(r.slice(2))].id}` : r))).size} 位读者`);
  }

  console.log('\n4. 写入读者标签与投票');
  for (const item of TAG_PLAN) {
    if (!loaded.has(item.book)) continue;
    const plan = BOOKS[item.book];
    const creator = users[item.creator];
    let bookTagId;
    try {
      const result = await addBookTag(creator, plan.source, plan.id, item.name);
      bookTagId = result.bookTagId;
    } catch (error) {
      if (error?.code === 'TAG_EXISTS' && error?.extra?.bookTagId) {
        bookTagId = error.extra.bookTagId;
      } else {
        console.warn(`   标签 #${item.name} 写入失败：${error?.message || error}`);
        continue;
      }
    }
    for (const [userIndex, vote] of item.votes) {
      try {
        voteBookTag(users[userIndex], plan.source, plan.id, bookTagId, vote);
      } catch (error) {
        console.warn(`   投票失败（#${item.name}）：${error?.message || error}`);
      }
    }
    console.log(`   《${plan.label}》 #${item.name}`);
  }

  console.log('\n5. 演示账号的云端书架与阅读进度');
  if (loaded.has('fanren')) {
    await addShelfItem(users[0], 'qidian', '107580');
    saveProgress(users[0], {
      source: 'qidian', bookId: '107580', chapterId: '4631519', chapterTitle: '第一章 山边小村',
      chapterIndex: 54, position: 54, totalChapters: 245,
    });
    await addShelfItem(users[1], 'qidian', '107580');
  }
  if (loaded.has('rishi')) {
    await addShelfItem(users[0], 'fanqie', '7143038691944959011');
    saveProgress(users[0], {
      source: 'fanqie', bookId: '7143038691944959011', chapterId: '7173216089122439711', chapterTitle: '第1章 空屋',
      chapterIndex: 1, position: 1, totalChapters: 10,
    });
    await addShelfItem(users[1], 'fanqie', '7143038691944959011');
  }
  if (loaded.has('fanrenTongren')) {
    await addShelfItem(users[2], 'qidian', '1046092380');
  }

  console.log('\n完成。');
  console.log(`   服务地址：http://127.0.0.1:4399/`);
  console.log(`   演示账号：${DEMO_USERS.map((u) => u.email).join(' / ')}`);
  console.log(`   统一密码：${DEMO_PASSWORD}`);
  console.log(`   数据库：${DB_PATH}`);
}

try {
  await main();
} catch (error) {
  console.error('\n种子数据失败：', error?.message || error);
  process.exitCode = 1;
} finally {
  db.close();
}
