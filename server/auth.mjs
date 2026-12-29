// Google OpenID Connect（授權碼流程＋PKCE）與伺服器端工作階段。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpError } from './core.mjs';
import { send } from './http.mjs';

const rand = () => randomBytes(32).toString('base64url');
const sha256 = (s) => createHash('sha256').update(s).digest();
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqual(sha256(a), sha256(b));

export const safeNext = (v) => (/^\/(admin|r\/[0-9A-Za-z]{8})?$/.test(v ?? '') ? v : '/');

/**
 * 檢查 ID token 內容。token 由伺服器經 TLS 直接向 Google 取得，
 * 依 OpenID Connect Core 3.1.3.7 可用 TLS 驗證發行者，不必另驗簽章。
 */
export function checkClaims(c, { clientId, domains }, nonce, now = Date.now()) {
  const ok = ['https://accounts.google.com', 'accounts.google.com'].includes(c.iss)
    && c.aud === clientId
    && typeof c.exp === 'number' && c.exp * 1000 > now
    && same(c.nonce, nonce)
    && typeof c.sub === 'string' && c.sub !== '' && typeof c.email === 'string';
  if (!ok) throw new HttpError(401, 'LOGIN_FAILED', 'Google 登入驗證失敗，請再試一次。');
  if (c.email_verified !== true || !domains.includes(String(c.hd ?? '').toLowerCase())) {
    throw new HttpError(403, 'WRONG_DOMAIN', '請使用學校的 Google 帳號登入。');
  }
  return { email: c.email.toLowerCase(), sub: c.sub };
}

export function createAuth(config, db, fetchImpl = fetch) {
  const prefix = config.secure ? '__Host-' : '';
  const SESSION = `${prefix}shop_session`;
  const FLOW = `${prefix}shop_login`;
  const redirectUri = `${config.publicUrl}/auth/callback`;

  const cookie = (name, value, maxAge) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${config.secure ? '; Secure' : ''}${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`;
  const readCookie = (req, name) => {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const i = part.indexOf('=');
      if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return null;
  };
  const redirect = (res, location, cookies) => send(res, 302, null, { Location: location, 'Set-Cookie': cookies });

  async function startSession(res, email, sub, next) {
    const token = rand();
    await db.query('select login_google($1, $2, $3)', [email, sub, sha256(token)]);
    redirect(res, next, [cookie(SESSION, token), cookie(FLOW, '', 0)]);
  }

  return {
    /** 回傳登入中的使用者；背景更新（X-Background）不延長閒置期限。 */
    async user(req) {
      const token = readCookie(req, SESSION);
      if (!token) return null;
      const row = await db.one('select session_user_info($1, $2) as u', [sha256(token), !req.headers['x-background']]);
      return row.u;
    },

    async logout(req, res) {
      const token = readCookie(req, SESSION);
      if (token) await db.query('select session_end($1)', [sha256(token)]);
      send(res, 200, { ok: true }, { 'Set-Cookie': cookie(SESSION, '', 0) });
    },

    begin(req, res, url) {
      if (!config.google) throw new HttpError(503, 'NO_GOOGLE', '尚未設定 Google 登入。');
      const flow = { state: rand(), nonce: rand(), verifier: rand(), next: safeNext(url.searchParams.get('next')) };
      const q = new URLSearchParams({
        client_id: config.google.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email',
        state: flow.state, nonce: flow.nonce, prompt: 'select_account',
        hd: config.google.domains.length === 1 ? config.google.domains[0] : '*',
        code_challenge: sha256(flow.verifier).toString('base64url'), code_challenge_method: 'S256',
      });
      redirect(res, `https://accounts.google.com/o/oauth2/v2/auth?${q}`,
        cookie(FLOW, Buffer.from(JSON.stringify(flow)).toString('base64url'), 600));
    },

    async callback(req, res, url) {
      try {
        let flow;
        try { flow = JSON.parse(Buffer.from(readCookie(req, FLOW) ?? '', 'base64url').toString()); } catch { flow = {}; }
        const code = url.searchParams.get('code');
        if (!code || !same(url.searchParams.get('state'), flow.state)) {
          throw new HttpError(400, 'LOGIN_FAILED', '登入已取消或逾時，請再試一次。');
        }
        const r = await fetchImpl('https://oauth2.googleapis.com/token', {
          method: 'POST',
          signal: AbortSignal.timeout(15000),
          body: new URLSearchParams({
            code, client_id: config.google.clientId, client_secret: config.google.clientSecret,
            redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: flow.verifier,
          }),
        });
        if (!r.ok) throw new HttpError(502, 'LOGIN_FAILED', 'Google 登入沒有完成，請再試一次。');
        const { id_token } = await r.json();
        const claims = JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString());
        const { email, sub } = checkClaims(claims, config.google, flow.nonce);
        await startSession(res, email, sub, safeNext(flow.next));
      } catch (e) {
        const known = e instanceof HttpError || e.code === 'SH001';
        if (!known) console.error('Google 登入失敗', e.message);
        const message = known ? e.message : '登入時發生問題，請再試一次。';
        redirect(res, `/?${new URLSearchParams({ loginError: message })}`, cookie(FLOW, '', 0));
      }
    },

    /** 測試登入：config 已保證只在 localhost 啟用。 */
    async devUsers(res) {
      const { rows } = await db.query('select * from dev_users()');
      send(res, 200, rows);
    },
    async devLogin(res, url) {
      const email = url.searchParams.get('email') ?? '';
      await startSession(res, email, `dev:${email}`, safeNext(url.searchParams.get('next')));
    },
  };
}
