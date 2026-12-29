// 組合路由並產生請求處理函式；測試也直接使用這個檔案。
import { registerApi } from './api.mjs';
import { createAuth } from './auth.mjs';
import { HttpError, createRouter, runApi, toHttpError } from './core.mjs';
import { readBody, send, sendStatic } from './http.mjs';

export function createApp(config, db, { fetchImpl } = {}) {
  const auth = createAuth(config, db, fetchImpl);
  const router = createRouter();
  registerApi(router);

  async function handle(req, res) {
    const url = new URL(req.url, config.publicUrl);
    const { pathname } = url;
    const isRead = req.method === 'GET' || req.method === 'HEAD';

    // 防止其他網站冒用登入狀態：寫入請求必須來自本站，且帶有自訂標頭。
    if (!isRead && (req.headers['x-app'] !== '1' || (req.headers.origin && req.headers.origin !== config.publicUrl))) {
      throw new HttpError(403, 'BAD_ORIGIN', '請求來源不正確，請重新整理頁面。');
    }

    if (pathname === '/auth/config' && isRead) return send(res, 200, { google: !!config.google, devLogin: config.devLogin });
    if (pathname === '/auth/google' && isRead) return auth.begin(req, res, url);
    if (pathname === '/auth/callback' && isRead) return auth.callback(req, res, url);
    if (pathname === '/auth/logout' && req.method === 'POST') return auth.logout(req, res);
    if (config.devLogin && pathname === '/auth/dev/users' && isRead) return auth.devUsers(res);
    if (config.devLogin && pathname === '/auth/dev/login' && isRead) return auth.devLogin(res, url);

    if (pathname.startsWith('/api/')) {
      const result = await runApi(router, db, {
        method: req.method, url, getUser: () => auth.user(req), readBytes: (limit) => readBody(req, limit),
      });
      if (result?.raw) return send(res, 200, result.raw, { 'Content-Type': result.type, 'Cache-Control': 'private, max-age=300' });
      return send(res, 200, result);
    }

    if (isRead && (await sendStatic(res, pathname))) return;
    throw new HttpError(404, 'NOT_FOUND', '找不到頁面。');
  }

  return async (req, res) => {
    try {
      await handle(req, res);
    } catch (e) {
      const known = toHttpError(e);
      if (!known) console.error(`${req.method} ${req.url.split('?')[0]}`, e);
      if (res.headersSent) return res.destroy();
      const err = known ?? new HttpError(500, 'SERVER_ERROR', '系統發生問題，請稍後再試。');
      send(res, err.status, { code: err.code, message: err.message });
    }
  };
}
