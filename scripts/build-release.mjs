#!/usr/bin/env node
/**
 * 构建可下载的发布包：
 *   website/downloads/mozhou-<version>-source.zip
 *   website/downloads/mozhou-<version>-windows-x64.zip
 *   website/downloads/manifest.json
 *   website/downloads/SHA256SUMS.txt
 *
 * Windows 包含内置 Node.js 运行时和一份现场初始化的演示数据库。
 * 运行时首次构建需要联网；之后会复用 dist/.cache 下的缓存。
 *
 * 用法：npm run package:release
 * 可选环境变量：MOZHOU_NODE_VERSION（默认 v22.24.0）、MOZHOU_KEEP_STAGE=1
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync } from 'fflate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await fsp.readFile(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const NODE_VERSION = process.env.MOZHOU_NODE_VERSION || 'v22.24.0';
const NODE_ZIP_NAME = `node-${NODE_VERSION}-win-x64.zip`;
const NODE_BASE_URL = `https://nodejs.org/dist/${NODE_VERSION}`;

const DIST_DIR = path.join(ROOT, 'dist');
const CACHE_DIR = path.join(DIST_DIR, '.cache');
const DOWNLOADS_DIR = path.join(ROOT, 'website', 'downloads');
const STAGE_DIR = path.join(DIST_DIR, `mozhou-${VERSION}-windows-x64`);
const STAGE_PREFIX = `mozhou-${VERSION}-windows-x64`;
const SOURCE_NAME = `mozhou-${VERSION}-source.zip`;
const WINDOWS_NAME = `mozhou-${VERSION}-windows-x64.zip`;

const SOURCE_EXCLUDE_DIRS = new Set([
  'node_modules',
  '.npm-cache',
  '.git',
  'storage',
  'dist',
  'website/downloads',
]);

function log(message) {
  process.stdout.write(`${message}\n`);
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function exists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function fetchBuffer(url, timeoutMs = 180000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function ensureNodeZip() {
  await fsp.mkdir(CACHE_DIR, { recursive: true });
  const zipPath = path.join(CACHE_DIR, NODE_ZIP_NAME);
  const verifiedPath = path.join(CACHE_DIR, `${NODE_ZIP_NAME}.sha256`);
  let expected = null;

  try {
    const sums = (await fetchBuffer(`${NODE_BASE_URL}/SHASUMS256.txt`, 30000)).toString('utf8');
    const line = sums.split(/\r?\n/).find((row) => row.trim().endsWith(` ${NODE_ZIP_NAME}`) || row.trim().endsWith(`*${NODE_ZIP_NAME}`));
    if (!line) throw new Error('SHASUMS256.txt 中没有这个运行时文件');
    expected = line.trim().split(/\s+/)[0].toLowerCase();
  } catch (error) {
    log(`  ! 无法获取 Node.js 校验清单（${error.message}），尝试使用本地缓存记录`);
    if (await exists(verifiedPath)) expected = (await fsp.readFile(verifiedPath, 'utf8')).trim().toLowerCase();
  }

  if (!expected) throw new Error('缺少 Node.js 运行时校验清单，无法安全下载。请检查网络后重试。');

  if (await exists(zipPath)) {
    const cached = await fsp.readFile(zipPath);
    if (sha256(cached) === expected) {
      log(`  ✓ 复用已校验的 Node.js 运行时缓存：${NODE_ZIP_NAME}`);
      return { zipPath, expected };
    }
    log('  ! 缓存的 Node.js 运行时校验不一致，重新下载');
  }

  log(`  ↓ 下载 Node.js ${NODE_VERSION} Windows x64 运行时（约 35 MB）...`);
  const downloaded = await fetchBuffer(`${NODE_BASE_URL}/${NODE_ZIP_NAME}`);
  const actual = sha256(downloaded);
  if (actual !== expected) throw new Error('下载的 Node.js 运行时 SHA-256 校验失败');
  await fsp.writeFile(zipPath, downloaded);
  await fsp.writeFile(verifiedPath, `${expected}\n`);
  log(`  ✓ Node.js 运行时下载并校验完成（${formatBytes(downloaded.length)}）`);
  return { zipPath, expected };
}

async function collectFiles(rootDir, relative = '', out = {}) {
  const entries = await fsp.readdir(path.join(rootDir, relative), { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (SOURCE_EXCLUDE_DIRS.has(entry.name) || SOURCE_EXCLUDE_DIRS.has(childRelative)) continue;
      await collectFiles(rootDir, childRelative, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db' || entry.name.endsWith('.log')) continue;
    if (childRelative === 'tests/screenshots/_failure.png') continue;
    out[childRelative] = await fsp.readFile(path.join(rootDir, childRelative));
  }
  return out;
}

async function collectDirectory(dir, prefix = '', out = {}) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const childPath = path.join(dir, entry.name);
    const childKey = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await collectDirectory(childPath, childKey, out);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.log')) continue;
      out[childKey] = await fsp.readFile(childPath);
    }
  }
  return out;
}

async function writeZip(filePath, entries, level) {
  const buffer = Buffer.from(zipSync(entries, { level, mem: 6 }));
  await fsp.writeFile(filePath, buffer);
  return { size: buffer.length, sha256: sha256(buffer), buffer };
}

function extractNodeRuntime(zipBuffer) {
  const files = unzipSync(new Uint8Array(zipBuffer));
  const names = Object.keys(files);
  const nodeExeKey = names.find((name) => /(^|\/)node\.exe$/i.test(name));
  const licenseKey = names.find((name) => /(^|\/)LICENSE$/i.test(name));
  if (!nodeExeKey) throw new Error('Node.js 运行时压缩包中找不到 node.exe');
  if (!licenseKey) throw new Error('Node.js 运行时压缩包中找不到 LICENSE');
  return { nodeExe: files[nodeExeKey], license: files[licenseKey] };
}

async function normalizeLineEndings(src, dest) {
  const text = await fsp.readFile(src, 'utf8');
  await fsp.writeFile(dest, text.replace(/\r?\n/g, '\r\n'), 'utf8');
}

async function buildSourceZip() {
  log('\n[1/3] 构建源码包');
  const files = await collectFiles(ROOT);
  const target = path.join(DOWNLOADS_DIR, SOURCE_NAME);
  const result = await writeZip(target, files, 6);
  log(`  ✓ ${SOURCE_NAME} · ${formatBytes(result.size)} · ${Object.keys(files).length} 个文件`);
  return { size: result.size, sha256: result.sha256 };
}

async function buildWindowsZip(nodeZipPath) {
  log('\n[2/3] 构建 Windows 本地版');
  await fsp.rm(STAGE_DIR, { recursive: true, force: true });
  await fsp.mkdir(STAGE_DIR, { recursive: true });

  for (const file of ['server.mjs', 'README.md', 'package.json', 'package-lock.json']) {
    await fsp.copyFile(path.join(ROOT, file), path.join(STAGE_DIR, file));
  }
  for (const dir of ['src', 'public', 'data', 'node_modules']) {
    await fsp.cp(path.join(ROOT, dir), path.join(STAGE_DIR, dir), { recursive: true });
  }
  await fsp.mkdir(path.join(STAGE_DIR, 'scripts'), { recursive: true });
  await fsp.copyFile(path.join(ROOT, 'scripts', 'seed.mjs'), path.join(STAGE_DIR, 'scripts', 'seed.mjs'));

  const nodeZip = await fsp.readFile(nodeZipPath);
  const runtime = extractNodeRuntime(nodeZip);
  const runtimeDir = path.join(STAGE_DIR, 'runtime');
  await fsp.mkdir(runtimeDir, { recursive: true });
  await fsp.writeFile(path.join(runtimeDir, 'node.exe'), runtime.nodeExe);
  await fsp.writeFile(path.join(runtimeDir, 'LICENSE'), runtime.license);
  await fsp.writeFile(
    path.join(runtimeDir, 'VERSION.txt'),
    `Node.js ${NODE_VERSION} (win-x64)\nSource: ${NODE_BASE_URL}/${NODE_ZIP_NAME}\n`,
  );
  log(`  ✓ 内置 Node.js 运行时 ${NODE_VERSION}`);

  await normalizeLineEndings(path.join(ROOT, 'packaging', 'windows', 'start.cmd'), path.join(STAGE_DIR, 'start.cmd'));
  await normalizeLineEndings(path.join(ROOT, 'packaging', 'windows', '使用说明.txt'), path.join(STAGE_DIR, '使用说明.txt'));

  log('  … 用内置 Node.js 现场初始化演示数据（会访问公开书源，约 5–15 秒）');
  const env = {
    ...process.env,
    MOZHOU_STORAGE: path.join(STAGE_DIR, 'storage'),
    MOZHOU_DB: path.join(STAGE_DIR, 'storage', 'mozhou.db'),
    HOST: '127.0.0.1',
  };
  const seed = spawnSync(
    path.join(runtimeDir, 'node.exe'),
    [path.join(STAGE_DIR, 'scripts', 'seed.mjs')],
    { cwd: STAGE_DIR, env, encoding: 'utf8', timeout: 240000, windowsHide: true },
  );
  if (seed.status !== 0) {
    throw new Error(`初始化演示数据失败：\n${seed.stdout || ''}\n${seed.stderr || ''}`);
  }
  if (!(await exists(path.join(STAGE_DIR, 'storage', 'mozhou.db')))) {
    throw new Error('初始化演示数据后未找到 storage/mozhou.db');
  }
  log('  ✓ 演示数据库初始化完成');

  const files = await collectDirectory(STAGE_DIR, STAGE_PREFIX);
  const target = path.join(DOWNLOADS_DIR, WINDOWS_NAME);
  const result = await writeZip(target, files, 1);
  log(`  ✓ ${WINDOWS_NAME} · ${formatBytes(result.size)} · ${Object.keys(files).length} 个文件`);

  const includes = [
    `${STAGE_PREFIX}/start.cmd`,
    `${STAGE_PREFIX}/使用说明.txt`,
    `${STAGE_PREFIX}/runtime/node.exe`,
    `${STAGE_PREFIX}/storage/mozhou.db`,
  ];
  for (const key of includes) {
    if (!files[key]) throw new Error(`Windows 包缺少必要文件：${key}`);
  }

  if (process.env.MOZHOU_KEEP_STAGE !== '1') await fsp.rm(STAGE_DIR, { recursive: true, force: true });
  return { size: result.size, sha256: result.sha256 };
}

async function writeManifest(windows, source) {
  log('\n[3/3] 写入下载清单与校验和');
  const generatedAt = new Date().toISOString();
  const manifest = {
    name: '墨舟 Mozhou',
    version: VERSION,
    generatedAt,
    nodeRuntime: NODE_VERSION,
    downloads: [
      {
        id: 'windows',
        label: 'Windows 本地版',
        file: WINDOWS_NAME,
        href: `downloads/${WINDOWS_NAME}`,
        size: windows.size,
        sha256: windows.sha256,
        platform: 'Windows 10 / 11 x64',
      },
      {
        id: 'source',
        label: '源代码包',
        file: SOURCE_NAME,
        href: `downloads/${SOURCE_NAME}`,
        size: source.size,
        sha256: source.sha256,
        platform: 'Node.js 22.13+',
      },
    ],
  };
  await fsp.writeFile(path.join(DOWNLOADS_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await fsp.writeFile(
    path.join(DOWNLOADS_DIR, 'SHA256SUMS.txt'),
    `${windows.sha256}  ${WINDOWS_NAME}\n${source.sha256}  ${SOURCE_NAME}\n`,
    'utf8',
  );
  log(`  ✓ manifest.json`);
  log(`  ✓ SHA256SUMS.txt`);
  log(`       ${WINDOWS_NAME}  ${windows.sha256}`);
  log(`       ${SOURCE_NAME}  ${source.sha256}`);
}

async function main() {
  log(`墨舟发布包构建 · v${VERSION}`);
  await fsp.mkdir(DOWNLOADS_DIR, { recursive: true });
  const { zipPath } = await ensureNodeZip();
  const source = await buildSourceZip();
  const windows = await buildWindowsZip(zipPath);
  await writeManifest(windows, source);
  log(`\n全部完成：${DOWNLOADS_DIR}`);
}

main().catch((error) => {
  console.error(`\n构建失败：${error.message}`);
  if (error.stderr) console.error(String(error.stderr).trim());
  process.exit(1);
});
