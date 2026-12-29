// 公開體驗版的後端：在瀏覽器內以 PGlite（PostgreSQL 的 WebAssembly 版）執行。
// 資料表、權限政策、交易函式與 API 都直接使用正式版的檔案，只有登入改為選擇測試身分。
import { registerApi } from '../server/api.mjs';
import { createRouter, runApi, toHttpError } from '../server/core.mjs';
import { seed } from '../scripts/seed.mjs';
import { unpackError } from './pg-error.mjs';

/** db：PGlite；migrations：依序執行的 SQL 文字。 */
export function createLocalApi(db, migrations) {
  const router = createRouter();
  registerApi(router);

  // 與正式版相同，以權限受限的 shop_app 執行，並以 app.uid 套用資料列權限。
  const asApp = (uid, fn) => db.transaction(async (tx) => {
    await tx.query('set local role shop_app');
    await tx.query("select set_config('search_path', 'shop, pg_temp', true), set_config('app.uid', $1, true)", [uid]);
    const rows = async (sql, params) => (await tx.query(sql, params)).rows;
    return fn({ rows, one: async (sql, params) => (await rows(sql, params))[0] });
  });
  const hash = async (token) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));

  return {
    async setup({ reset = false } = {}) {
      const exists = async (sql) => (await db.query(sql)).rows.length > 0;
      if (reset) await db.exec('drop schema if exists shop cascade');
      if (await exists("select 1 from pg_namespace where nspname = 'shop'")) return;
      if (!(await exists("select 1 from pg_roles where rolname = 'shop_app'"))) await db.exec('create role shop_app');
      await db.transaction(async (tx) => {
        for (const sql of migrations) await tx.exec(sql);
        await seed((sql, params) => tx.query(sql, params));
      });
    },

    async login(email) {
      const token = crypto.randomUUID();
      const bytes = await hash(token);
      await asApp('', (tx) => tx.one('select login_google($1, $2, $3)', [email, `dev:${email}`, bytes]));
      return token;
    },

    /** 回傳 { status, data }，格式與正式伺服器相同；圖片以 { raw, type } 回傳。 */
    async send(token, method, path, body, background) {
      try {
        if (path === '/auth/config') {
          return ok({ google: false, devLogin: true, lead: '選一個測試身分，試試看學生怎麼兌換、老師怎麼核准。', devTitle: '選擇測試身分' });
        }
        if (path === '/auth/dev/users') return ok(await asApp('', (tx) => tx.rows('select * from dev_users()')));
        if (path === '/auth/logout') {
          if (token) { const h = await hash(token); await asApp('', (tx) => tx.one('select session_end($1)', [h])); }
          return ok({ ok: true });
        }
        const url = new URL(`/api${path}`, 'http://local');
        const result = await runApi(router, { asUser: asApp }, {
          method, url,
          getUser: async () => {
            if (!token) return null;
            const h = await hash(token);
            return (await asApp('', (tx) => tx.one('select session_user_info($1, $2) as u', [h, !background]))).u;
          },
          readBytes: async () => (body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : new TextEncoder().encode(JSON.stringify(body ?? {}))),
        });
        return ok(result);
      } catch (err) {
        const e = unpackError(err);
        const known = toHttpError(e);
        if (!known) console.error(method, path, e);
        return { status: known?.status ?? 500, data: { code: known?.code, message: known?.message ?? '系統發生問題，請重新整理頁面。' } };
      }
    },
  };
}
// 經過 JSON 轉換，讓日期等型別與正式版一致。
const ok = (data) => ({ status: 200, data: data?.raw ? data : JSON.parse(JSON.stringify(data)) });
