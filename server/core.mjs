// 與執行環境無關的部分：錯誤、路由、欄位轉換與 API 執行流程。
// 正式伺服器與瀏覽器體驗版共用，因此不使用 Node.js 專屬功能。

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const UNIQUE = {
  users_email_key: '這個電子郵件已經建立過帳號。',
  users_student_code_key: '這個學生代碼已經有人使用。',
  classes_grade_name_key: '這個班級已經存在。',
};

/** 把資料庫錯誤轉成使用者看得懂的訊息；其他錯誤不外流細節。 */
export function toHttpError(e) {
  if (e instanceof HttpError) return e;
  if (e.code === 'SH001') {
    const status = e.detail === 'FORBIDDEN' ? 403 : /^NO_/.test(e.detail) ? 404 : 409;
    return new HttpError(status, e.detail, e.message);
  }
  if (e.code === '23505') return new HttpError(409, 'DUPLICATE', UNIQUE[e.constraint] ?? '資料重複。');
  if (e.code === '42501') return new HttpError(403, 'FORBIDDEN', '沒有權限執行這項操作。');
  if (['23514', '23502', '23503', '22P02', '22003', '22007', '22008'].includes(e.code)) {
    return new HttpError(400, 'INVALID', '有欄位的內容不正確，請檢查後再試。');
  }
  return null;
}

export function createRouter() {
  const routes = [];
  return {
    on(method, pattern, handler) {
      const re = new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
      routes.push({ method, re, handler });
    },
    find(method, pathname) {
      for (const r of routes) {
        const m = r.method === method && r.re.exec(pathname);
        if (m) return { handler: r.handler, params: { ...m.groups } };
      }
      return null;
    },
  };
}

const ALLOWED = {
  any: () => true,
  student: (u) => u.role === 'student',
  staff: (u) => u.role !== 'student',
  admin: (u) => u.role === 'admin',
};

/**
 * 執行一個 API 請求：確認登入與角色、讀取內容，再以該使用者身分開啟交易。
 * getUser 回傳目前使用者；readBytes(limit) 回傳請求內容的位元組。
 */
export async function runApi(router, db, { method, url, getUser, readBytes }) {
  const route = router.find(method, url.pathname);
  if (!route) throw new HttpError(404, 'NOT_FOUND', '找不到這個功能。');
  const user = await getUser();
  if (!user) throw new HttpError(401, 'LOGIN_REQUIRED', '請先登入。');
  const { handler, params } = route;
  if (!ALLOWED[handler.who](user)) throw new HttpError(403, 'FORBIDDEN', '沒有權限使用這個功能。');
  const ctx = { user, params, query: url.searchParams, body: {} };
  if (method !== 'GET') {
    const bytes = await readBytes(handler.raw ? 600000 : 300000);
    if (handler.raw) ctx.raw = bytes;
    else {
      try { ctx.body = JSON.parse(new TextDecoder().decode(bytes) || '{}'); } catch { ctx.body = null; }
      if (ctx.body === null || typeof ctx.body !== 'object') throw new HttpError(400, 'INVALID', '資料格式不正確。');
    }
  }
  return db.asUser(user.id, (tx) => handler(tx, ctx));
}

//////////////////////////////////////////////////// 欄位轉換
const bad = (m) => new HttpError(400, 'INVALID', m);
export const str = (v) => {
  if (typeof v !== 'string') throw bad('有必填欄位尚未填寫。');
  return v.trim();
};
export const int = (v) => {
  if (!Number.isInteger(v) || Math.abs(v) > 2147483647) throw bad('請輸入整數。');
  return v;
};
export const bool = (v) => {
  if (typeof v !== 'boolean') throw bad('欄位格式不正確。');
  return v;
};
export const email = (v) => str(v).toLowerCase();
export const date = (v) => {
  const d = new Date(str(v));
  if (Number.isNaN(d.getTime())) throw bad('日期格式不正確。');
  return d;
};
export const opt = (f) => (v) => (v === null || v === '' || v === undefined ? null : f(v));

/** 只取允許的欄位，回傳欄名與轉換後的值。 */
export function pick(body, spec, { partial = false } = {}) {
  const cols = [];
  const vals = [];
  for (const [k, f] of Object.entries(spec)) {
    if (partial && !(k in body)) continue;
    cols.push(k);
    vals.push(f(body[k]));
  }
  if (!cols.length) throw bad('沒有要更新的內容。');
  return { cols, vals };
}
export const insertSql = (table, { cols }) =>
  `insert into ${table} (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`;
export const updateSql = (table, { cols }) =>
  `update ${table} set ${cols.map((c, i) => `${c} = $${i + 1}`).join(', ')} where id = $${cols.length + 1} returning id`;
