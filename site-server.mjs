#!/usr/bin/env node
/**
 * 墨舟官网的本地静态预览服务器。
 * 只把 website/ 目录作为静态站点提供，不参与主应用、不接触数据库和账号。
 *
 * 用法：
 *   node site-server.mjs            → http://127.0.0.1:4400/
 *   SITE_PORT=4500 node site-server.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.resolve(ROOT, 'website');
const HOST = process.env.SITE_HOST || '127.0.0.1';
const PORT = Math.max(0, Number(process.env.SITE_PORT) || 4400);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
};

function securityHeaders(contentType) {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  };
}

function sendText(res, status, text) {
  const body = Buffer.from(`${text}\n`, 'utf8');
  res.writeHead(status, {
    ...securityHeaders('text/plain; charset=utf-8'),
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function resolveSitePath(requestUrl) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(requestUrl, 'http://localhost').pathname);
  } catch {
    return null;
  }

  const relative = pathname.replace(/^\/+/, '');
  const candidate = path.resolve(SITE_DIR, relative || 'index.html');
  const inside = candidate === SITE_DIR || candidate.startsWith(`${SITE_DIR}${path.sep}`);
  if (!inside) return null;

  let target = candidate;
  try {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) target = path.join(target, 'index.html');
  } catch {
    return target;
  }
  return target;
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendText(res, 405, '405 Method Not Allowed');
      return;
    }

    const method = req.method;
    const requestUrl = req.url || '/';
    let target = resolveSitePath(requestUrl);
    if (!target) {
      sendText(res, 400, '400 Bad Request');
      return;
    }

    let stat;
    try {
      stat = await fsp.stat(target);
    } catch {
      sendText(res, 404, '404 Not Found');
      return;
    }
    if (!stat.isFile()) {
      sendText(res, 404, '404 Not Found');
      return;
    }

    const ext = path.extname(target).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = {
      ...securityHeaders(contentType),
      'Content-Length': stat.size,
      'Last-Modified': stat.mtime.toUTCString(),
      'Cache-Control': /\.(html|css|js|json)$/.test(ext) ? 'no-cache' : 'public, max-age=300',
    };
    const pathname = new URL(requestUrl, 'http://localhost').pathname;
    if (pathname.startsWith('/downloads/') && ext === '.zip') {
      headers['Content-Disposition'] = `attachment; filename="${path.basename(target)}"`;
    }

    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(target);
    stream.on('error', () => {
      if (!res.headersSent) sendText(res, 500, '500 Internal Server Error');
      else res.destroy();
    });
    stream.pipe(res);
  } catch (error) {
    console.error(`[site] ${req.method} ${req.url} → ${error.message}`);
    if (!res.headersSent) sendText(res, 500, '500 Internal Server Error');
    else res.destroy();
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用。请关闭占用它的程序，或换一个端口：SITE_PORT=4500 node site-server.mjs`);
  } else {
    console.error(`官网预览服务器启动失败：${error.message}`);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`墨舟官网预览：http://${HOST}:${PORT}/`);
  console.log(`静态目录：${SITE_DIR}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
