// Node.js 伺服器的請求讀取、回應與靜態檔案。
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './core.mjs';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8',
};
const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
};

export async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'TOO_LARGE', '傳送的資料太大。');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export function send(res, status, body, headers = {}) {
  const isJson = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    ...SECURITY,
    'Cache-Control': 'no-store',
    ...(isJson ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

export async function sendStatic(res, pathname) {
  let rel = pathname;
  if (pathname === '/' || /^\/r\/\w+$/.test(pathname)) rel = '/index.html';
  if (pathname === '/admin') rel = '/admin.html';
  const file = path.join(PUBLIC, path.normalize(rel));
  const type = MIME[path.extname(file)];
  if (!file.startsWith(PUBLIC) || !type) return false;
  try {
    const data = await readFile(file);
    send(res, 200, data, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    return true;
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') return false;
    throw e;
  }
}
