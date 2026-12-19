import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = path.join(ROOT, 'data');
export const STORAGE_DIR = process.env.MOZHOU_STORAGE
  ? path.resolve(process.env.MOZHOU_STORAGE)
  : path.join(ROOT, 'storage');
export const UPLOADS_DIR = path.join(STORAGE_DIR, 'uploads');
export const COVER_CACHE_DIR = path.join(STORAGE_DIR, 'covers');
export const DB_PATH = process.env.MOZHOU_DB
  ? path.resolve(process.env.MOZHOU_DB)
  : path.join(STORAGE_DIR, 'mozhou.db');

export const HOST = process.env.HOST || '127.0.0.1';
export const PORT = Number(process.env.PORT) || 4399;
export const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');

export const SESSION_COOKIE = 'mz_session';
export const READER_COOKIE = 'mz_reader';
export const SESSION_DAYS = 30;
export const MAX_JSON_BYTES = 512 * 1024;
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export const IMAGE_HOST_ALLOWLIST = [
  'byteimg.com',
  'bytecdn.cn',
  'fanqiesdkpic.com',
  'yuewen.com',
  'qpic.cn',
  'qidian.com',
  'zongheng.com',
  'jjwxc.net',
  'jjwxc.com',
];

export const VERSION = '0.2.0';
