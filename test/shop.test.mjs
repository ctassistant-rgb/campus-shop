// 以真實 PostgreSQL 與 HTTP 請求驗證驗收條件。每次執行都重建 shop_test 資料庫。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';
import { prepareDb, startDevDb } from '../scripts/dev-db.mjs';
import { createApp } from '../server/app.mjs';
import { checkClaims, safeNext } from '../server/auth.mjs';
import { loadConfig } from '../server/config.mjs';
import { createDb } from '../server/db.mjs';

let owner, db, server, base, claims;
const S = {}; // 測試資料的識別碼
const google = { clientId: 'cid', clientSecret: 'sec', domains: ['school.test'] };

before(async () => {
  startDevDb();
  const urls = await prepareDb('shop_test', { fresh: true });
  owner = new pg.Client({ connectionString: urls.adminUrl });
  await owner.connect();
  await owner.query('set search_path = shop');
  db = createDb(urls.appUrl);

  server = http.createServer((q, r) => S.app(q, r));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}`;
  const fetchImpl = async () => new Response(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x` }));
  S.app = createApp({ publicUrl: base, secure: false, google, devLogin: false }, db, { fetchImpl });

  const one = async (sql, p) => (await owner.query(sql, p)).rows[0].id;
  S.c1 = await one("insert into classes (grade, name) values (5, '1班') returning id");
  S.c2 = await one("insert into classes (grade, name) values (5, '2班') returning id");
  const user = (role, label, cls = null) => one('insert into users (role, label, email, class_id) values ($1, $2, $3, $4) returning id',
    [role, label, `${label.toLowerCase()}@school.test`, cls]);
  S.adminId = await user('admin', 'Admin');
  S.t1Id = await user('teacher', 'T1');
  S.t2Id = await user('teacher', 'T2');
  await owner.query('insert into teacher_classes values ($1, $2), ($3, $4)', [S.t1Id, S.c1, S.t2Id, S.c2]);
  for (let i = 1; i <= 12; i++) S[`s${i}Id`] = await user('student', `S${i}`, S.c1);
  S.xId = await user('student', 'X1', S.c2);
  for (const [k, label] of [['admin', 'admin'], ['t1', 't1'], ['t2', 't2'], ['x', 'x1'], ...Array.from({ length: 12 }, (_, i) => [`s${i + 1}`, `s${i + 1}`])]) {
    S[k] = await login(`${label}@school.test`);
  }
  S.acc = Object.fromEntries((await owner.query('select user_id, id from accounts where user_id is not null')).rows.map((r) => [r.user_id, r.id]));
});
after(async () => { server.close(); await db.close(); await owner.end(); });
beforeEach(() => owner.query('update settings set daily_redeem_limit = null'));

async function googleLogin(over = {}, next = '/') {
  const a = await fetch(`${base}/auth/google?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
  const q = new URL(a.headers.get('location')).searchParams;
  claims = { iss: 'https://accounts.google.com', aud: 'cid', exp: Date.now() / 1000 + 600, nonce: q.get('nonce'), email_verified: true, hd: 'school.test', ...over };
  return fetch(`${base}/auth/callback?code=abc&state=${over.state ?? q.get('state')}`, {
    redirect: 'manual', headers: { cookie: a.headers.get('set-cookie').split(';')[0] },
  });
}
async function login(email) {
  const r = await googleLogin({ email, sub: `sub-${email}` });
  return r.headers.getSetCookie().find((c) => c.startsWith('shop_session=')).split(';')[0];
}
async function call(who, method, path, body, headers = {}) {
  const r = await fetch(`${base}/api${path}`, {
    method, headers: { cookie: S[who] ?? '', 'x-app': '1', 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json() };
}
const ok = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const fails = async (code, ...a) => { const r = await call(...a); assert.equal(r.body.code, code, JSON.stringify(r)); assert.ok(r.status >= 400); return r.body; };

const give = (s, points) => ok('t1', 'POST', '/staff/award', { items: [{ account: S.acc[S[`${s}Id`]], points }], reason: '測試', key: randomUUID() });
const balance = async (s) => (await owner.query('select balance from accounts where user_id = $1', [S[`${s}Id`]])).rows[0].balance;
const stock = async (p) => (await owner.query('select stock from products where id = $1', [p.id])).rows[0].stock;
async function product(over = {}) {
  const { stock: st = 5, listed = true, ...rest } = over;
  const { id } = await ok('admin', 'POST', '/staff/products', {
    name: '鉛筆', description: '', cost: 10, show_stock: true, stock: st, ...rest });
  if (listed) await ok('admin', 'PATCH', `/staff/products/${id}`, { listed: true });
  const { rows } = await owner.query('select qr_code from products where id = $1', [id]);
  return { id, code: rows[0].qr_code, cost: rest.cost ?? 10 };
}
const order = (s, p, over = {}) => ({ code: p.code, account: S.acc[S[`${s}Id`]], cost: p.cost, key: randomUUID(), ...over });
const redeem = (s, p, over) => ok(s, 'POST', '/student/redemptions', order(s, p, over));

test('兌換：送出即保留點數與庫存，核准後完成', async () => {
  const p = await product();
  await give('s1', 30);
  const b0 = await balance('s1');
  const r = await redeem('s1', p);
  assert.equal(r.status, 'pending');
  assert.match(r.code, /^R\d{6}-\d{5,}$/);
  assert.equal(await balance('s1'), b0 - 10);
  assert.equal(await stock(p), 4);
  await ok('t1', 'POST', `/staff/redemptions/${r.id}/approve`, {});
  assert.equal(await balance('s1'), b0 - 10);
  await fails('WRONG_STATUS', 't1', 'POST', `/staff/redemptions/${r.id}/reject`, { note: '太晚' });
  await fails('WRONG_STATUS', 's1', 'POST', `/student/redemptions/${r.id}/cancel`, {});
});

test('駁回與取消會退回點數與庫存；重複駁回只退一次', async () => {
  const p = await product();
  await give('s2', 20);
  const b0 = await balance('s2');
  const r = await redeem('s2', p);
  await fails('REASON_REQUIRED', 't1', 'POST', `/staff/redemptions/${r.id}/reject`, {});
  await Promise.all(Array.from({ length: 5 }, () => call('t1', 'POST', `/staff/redemptions/${r.id}/reject`, { note: '測試' })));
  assert.equal(await balance('s2'), b0);
  assert.equal(await stock(p), 5);
  const r2 = await redeem('s2', p);
  await fails('NO_REDEMPTION', 's1', 'POST', `/student/redemptions/${r2.id}/cancel`, {});
  await ok('s2', 'POST', `/student/redemptions/${r2.id}/cancel`, {});
  assert.equal(await balance('s2'), b0);
  assert.equal(await stock(p), 5);
});

test('核准與駁回同時送出時只有一個生效', async () => {
  const p = await product();
  await give('s2', 20);
  const b0 = await balance('s2');
  const r = await redeem('s2', p);
  const out = await Promise.all([
    call('t1', 'POST', `/staff/redemptions/${r.id}/approve`, {}),
    call('admin', 'POST', `/staff/redemptions/${r.id}/reject`, { note: '測試' })]);
  assert.equal(out.filter((x) => x.status === 200).length, 1);
  const { status } = (await owner.query('select status from redemptions where id = $1', [r.id])).rows[0];
  assert.equal(await balance('s2'), status === 'completed' ? b0 - 10 : b0);
  assert.equal(await stock(p), status === 'completed' ? 4 : 5);
});

test('退款：退點，並可選擇是否回補庫存', async () => {
  const p = await product();
  await give('s3', 40);
  const b0 = await balance('s3');
  for (const [restock, left] of [[false, 4], [true, 4]]) {
    const r = await redeem('s3', p);
    await fails('WRONG_STATUS', 't1', 'POST', `/staff/redemptions/${r.id}/refund`, { note: 'x' });
    await ok('t1', 'POST', `/staff/redemptions/${r.id}/approve`, {});
    await ok('t1', 'POST', `/staff/redemptions/${r.id}/refund`, { note: '商品損壞', restock });
    assert.equal(await stock(p), left);
  }
  assert.equal(await balance('s3'), b0);
});

test('同一請求重送 10 次只扣一次', async () => {
  const p = await product();
  await give('s4', 100);
  const b0 = await balance('s4');
  const body = order('s4', p);
  const out = await Promise.all(Array.from({ length: 10 }, () => ok('s4', 'POST', '/student/redemptions', body)));
  assert.equal(new Set(out.map((r) => r.id)).size, 1);
  assert.equal(await balance('s4'), b0 - 10);
  assert.equal(await stock(p), 4);
});

test('12 人同時兌換最後一件，只有一人成功', async () => {
  const p = await product({ stock: 1 });
  const all = Array.from({ length: 12 }, (_, i) => `s${i + 1}`);
  for (const s of all) await give(s, 10);
  const b0 = await Promise.all(all.map(balance));
  const out = await Promise.all(all.map((s) => call(s, 'POST', '/student/redemptions', order(s, p))));
  assert.equal(out.filter((r) => r.status === 200).length, 1);
  assert.equal(out.filter((r) => r.body.code === 'OUT_OF_STOCK').length, 11);
  assert.equal(await stock(p), 0);
  const b1 = await Promise.all(all.map(balance));
  assert.equal(b0.reduce((a, b) => a + b) - b1.reduce((a, b) => a + b), 10);
});

test('同一學生同時送出不同兌換，點數不會變負數', async () => {
  const p = await product({ stock: 50 });
  const b = await balance('s5');
  if (b < 25) await give('s5', 25 - b);
  const max = Math.floor((await balance('s5')) / 10);
  const out = await Promise.all(Array.from({ length: max + 6 }, () => call('s5', 'POST', '/student/redemptions', order('s5', p))));
  assert.equal(out.filter((r) => r.status === 200).length, max);
  assert.ok(out.filter((r) => r.status !== 200).every((r) => r.body.code === 'INSUFFICIENT_POINTS'));
  assert.ok((await balance('s5')) >= 0);
});

test('不符合條件時說明原因，且不扣點、不扣庫存', async () => {
  await give('s6', 50);
  const b0 = await balance('s6');
  const past = new Date(Date.now() - 864e5).toISOString();
  const future = new Date(Date.now() + 864e5).toISOString();
  for (const [code, over] of [
    ['NOT_LISTED', { listed: false }], ['OUT_OF_STOCK', { stock: 0 }], ['INSUFFICIENT_POINTS', { cost: 9999 }],
    ['NOT_STARTED', { available_from: future }], ['ENDED', { available_until: past }],
  ]) {
    const p = await product(over);
    const before = await stock(p);
    await fails(code, 's6', 'POST', '/student/redemptions', order('s6', p));
    const seen = await ok('s6', 'GET', `/student/lookup/${p.code}`);
    assert.equal(seen.accounts[0].problem.code, code);
    assert.equal(await stock(p), before);
  }
  const p = await product();
  await fails('PRICE_CHANGED', 's6', 'POST', '/student/redemptions', order('s6', p, { cost: 1 }));
  await fails('NO_PRODUCT', 's6', 'GET', '/student/lookup/ZZZZZZZZ');
  assert.equal(await balance('s6'), b0);
});

test('每日與單品限制；取消後不計入次數', async () => {
  await give('s7', 200);
  await ok('admin', 'PATCH', '/admin/settings', { daily_redeem_limit: 2 });
  const a = await product(); const b = await product();
  const r1 = await redeem('s7', a);
  await redeem('s7', b);
  await fails('DAILY_LIMIT', 's7', 'POST', '/student/redemptions', order('s7', a));
  await ok('s7', 'POST', `/student/redemptions/${r1.id}/cancel`, {});
  await redeem('s7', a);
  await ok('admin', 'PATCH', '/admin/settings', { daily_redeem_limit: null });
  const d = await product({ per_day_limit: 1 });
  await redeem('s7', d);
  await fails('PRODUCT_DAILY_LIMIT', 's7', 'POST', '/student/redemptions', order('s7', d));
  const t = await product({ total_limit: 1 });
  await redeem('s7', t);
  await owner.query("update redemptions set created_at = now() - interval '3 days' where product_id = $1", [t.id]);
  await fails('PRODUCT_TOTAL_LIMIT', 's7', 'POST', '/student/redemptions', order('s7', t));
});

test('任務：同一任務只核發一次，範圍外的學生不能核發', async () => {
  const { id } = await ok('t1', 'POST', '/staff/tasks', { name: '閱讀', description: '', type: 'reading', points: 5, award_to: 'student', award_method: 'manual', class_id: S.c1 });
  const items = ['s8', 's9'].map((s) => ({ account: S.acc[S[`${s}Id`]], points: 5 }));
  const b0 = await balance('s8');
  assert.deepEqual(await ok('t1', 'POST', '/staff/award', { task: id, items, key: randomUUID() }), { awarded: 2, skipped: 0 });
  assert.deepEqual(await ok('t1', 'POST', '/staff/award', { task: id, items, key: randomUUID() }), { awarded: 0, skipped: 2 });
  assert.equal(await balance('s8'), b0 + 5);
  await fails('TASK_SCOPE', 'admin', 'POST', '/staff/award', { task: id, items: [{ account: S.acc[S.xId], points: 5 }], key: randomUUID() });
  await ok('t1', 'PATCH', `/staff/tasks/${id}`, { status: 'closed' });
  await fails('TASK_CLOSED', 't1', 'POST', '/staff/award', { task: id, items, key: randomUUID() });
});

test('手動調整：需要原因、可扣點、不可扣成負數、重送不重複', async () => {
  const account = S.acc[S.s10Id];
  await fails('REASON_REQUIRED', 't1', 'POST', '/staff/award', { items: [{ account, points: 5 }], reason: ' ', key: randomUUID() });
  await fails('INSUFFICIENT_POINTS', 't1', 'POST', '/staff/award', { items: [{ account, points: -9999 }], reason: '更正', key: randomUUID() });
  const body = { items: [{ account, points: 7 }], reason: '幫忙整理', key: randomUUID() };
  const b0 = await balance('s10');
  await Promise.all([ok('t1', 'POST', '/staff/award', body), ok('t1', 'POST', '/staff/award', body)]);
  assert.equal(await balance('s10'), b0 + 7);
});

test('匯入成績：預覽不入帳，確認後只發給符合的學生', async () => {
  const { id } = await ok('t1', 'POST', '/staff/tasks', { name: '測驗', description: '', type: 'quiz', points: 10, award_to: 'student', award_method: 'csv', class_id: S.c1 });
  const rows = [{ who: 'S8@school.test', points: 10 }, { who: 's9', points: 0 }, { who: 'x1@school.test', points: 10 }, { who: 'S8', points: 8 }];
  const b0 = await balance('s8');
  const pre = await ok('t1', 'POST', '/staff/import', { task: id, rows, key: randomUUID(), commit: false });
  assert.deepEqual(pre.rows.map((r) => r.status), ['ok', 'zero', 'unknown', 'duplicate']);
  assert.equal(await balance('s8'), b0);
  const done = await ok('t1', 'POST', '/staff/import', { task: id, rows, key: randomUUID(), commit: true });
  assert.deepEqual(done.result, { awarded: 1, skipped: 0 });
  assert.equal(await balance('s8'), b0 + 10);
});

test('小組：組員可用小組點數兌換，非組員不行，停用後不能兌換', async () => {
  const { id } = await ok('t1', 'POST', '/staff/groups', { name: '海豚隊', class_id: S.c1, can_redeem: true });
  await ok('t1', 'PUT', `/staff/groups/${id}/members`, { students: [S.s1Id, S.s2Id] });
  await fails('MEMBER_SCOPE', 'admin', 'PUT', `/staff/groups/${id}/members`, { students: [S.s1Id, S.xId] });
  const g = (await ok('t1', 'GET', '/staff/groups')).find((x) => x.id === id);
  assert.equal(g.members.length, 2);
  await ok('t1', 'POST', '/staff/award', { items: [{ account: g.account_id, points: 20 }], reason: '競賽', key: randomUUID() });
  const p = await product();
  const own = await balance('s1');
  const r = await redeem('s1', p, { account: g.account_id });
  assert.equal(await balance('s1'), own);
  const home = await ok('s2', 'GET', '/student/home');
  assert.equal(home.accounts.find((a) => a.id === g.account_id).balance, 10);
  assert.ok(home.redemptions.some((x) => x.id === r.id && !x.mine));
  await fails('FORBIDDEN', 's3', 'POST', '/student/redemptions', order('s3', p, { account: g.account_id }));
  await ok('t1', 'PATCH', `/staff/groups/${id}`, { can_redeem: false });
  await fails('GROUP_DISABLED', 's1', 'POST', '/student/redemptions', order('s1', p, { account: g.account_id }));
});

test('學生看不到也改不了別人的資料', async () => {
  const p = await product();
  await give('s1', 10);
  await fails('FORBIDDEN', 's2', 'POST', '/student/redemptions', order('s2', p, { account: S.acc[S.s1Id] }));
  for (const path of ['/staff/students', '/staff/ledger', '/staff/redemptions', '/admin/staff']) await fails('FORBIDDEN', 's1', 'GET', path);
  await fails('FORBIDDEN', 's1', 'POST', '/staff/award', { items: [{ account: S.acc[S.s1Id], points: 100 }], reason: 'x', key: randomUUID() });
  const seen = await db.asUser(S.s11Id, async (tx) => ({
    users: await tx.rows('select id from users'),
    accounts: await tx.rows('select user_id from accounts'),
    ledger: await tx.rows('select distinct account_id from point_ledger'),
  }));
  assert.deepEqual(seen.users.map((u) => u.id), [S.s11Id]);
  assert.deepEqual(seen.accounts.map((a) => a.user_id), [S.s11Id]);
  assert.ok(seen.ledger.every((l) => l.account_id === S.acc[S.s11Id]));
});

test('教師只能管理被授權的班級，不能管理商品或提升權限', async () => {
  assert.ok((await ok('t2', 'GET', '/staff/students')).every((s) => s.class_id === S.c2));
  assert.ok((await ok('t2', 'GET', '/staff/ledger')).every((l) => l.student === 'X1'));
  await fails('FORBIDDEN', 't2', 'POST', '/staff/award', { items: [{ account: S.acc[S.s1Id], points: 5 }], reason: 'x', key: randomUUID() });
  await fails('NOT_FOUND', 't2', 'PATCH', `/staff/students/${S.s1Id}`, { active: false });
  await fails('FORBIDDEN', 't2', 'POST', '/staff/students', { class_id: S.c1, rows: [{ label: 'Z1', email: 'z1@school.test' }] });
  await fails('FORBIDDEN', 't2', 'POST', '/staff/products', { name: 'x', description: '', cost: 1, show_stock: true });
  await fails('FORBIDDEN', 't2', 'POST', '/admin/staff', { label: 'x', email: 'q@school.test', role: 'admin', can_manage_shop: true });
  await assert.rejects(db.asUser(S.t2Id, (tx) => tx.one("update users set role = 'admin' where id = $1 returning id", [S.xId])), { code: 'SH001' });
  const p = await product();
  await give('s1', 10);
  const r = await redeem('s1', p);
  await fails('NO_REDEMPTION', 't2', 'POST', `/staff/redemptions/${r.id}/approve`, {});
});

test('應用程式帳號不能繞過函式改餘額、庫存或帳本', async () => {
  for (const sql of ['update accounts set balance = 999', 'update products set stock = 999', "update redemptions set status = 'completed'",
    'delete from point_ledger', 'select * from sessions', "select post_points(null, 1, 'manual', 'x', null, null, null)"]) {
    await assert.rejects(db.asUser(S.adminId, (tx) => tx.rows(sql)), { code: '42501' }, sql);
  }
  await assert.rejects(owner.query('update point_ledger set delta = 1'), /不可修改/);
  await assert.rejects(owner.query('truncate point_ledger'), /不可修改/);
});

test('登入：只接受學校網域、已建檔、已驗證且 state 相符的帳號', async () => {
  const err = (r) => new URL(r.headers.get('location'), base).searchParams.get('loginError');
  assert.match(err(await googleLogin({ email: 's1@school.test', sub: 'z', hd: 'other.test' })), /學校的 Google/);
  assert.match(err(await googleLogin({ email: 'nobody@school.test', sub: 'z' })), /尚未開通/);
  assert.match(err(await googleLogin({ email: 's1@school.test', sub: 'someone-else' })), /尚未開通/);
  assert.match(err(await googleLogin({ email: 's1@school.test', sub: 'sub-s1@school.test', state: 'bad' })), /再試一次/);
  assert.match(err(await googleLogin({ email: 's1@school.test', sub: 'sub-s1@school.test', nonce: 'bad' })), /驗證失敗/);
  const good = await googleLogin({ email: 's1@school.test', sub: 'sub-s1@school.test' }, '/r/ABCD2345');
  assert.equal(good.headers.get('location'), '/r/ABCD2345');
  assert.equal(safeNext('//evil.test'), '/');
  assert.throws(() => checkClaims({ iss: 'https://accounts.google.com', aud: 'other', exp: 9e9, nonce: 'n', sub: 's', email: 'a@school.test' }, google, 'n'));
  assert.throws(() => loadConfig({ PUBLIC_URL: 'https://shop.school.test', DATABASE_URL: 'x', DEV_LOGIN: '1' }), /DEV_LOGIN/);
  assert.throws(() => loadConfig({ PUBLIC_URL: 'http://shop.school.test', DATABASE_URL: 'x' }), /https/);
});

test('工作階段：閒置逾時、停用帳號立即失效、拒絕跨站請求', async () => {
  S.tmp = await login('s12@school.test');
  await ok('tmp', 'GET', '/me');
  await owner.query("update sessions set last_seen = now() - interval '16 minutes' where user_id = $1", [S.s12Id]);
  await fails('LOGIN_REQUIRED', 'tmp', 'GET', '/me');
  S.tmp = await login('s12@school.test');
  await ok('t1', 'PATCH', `/staff/students/${S.s12Id}`, { active: false });
  await fails('LOGIN_REQUIRED', 'tmp', 'GET', '/me');
  await fails('BAD_ORIGIN', 't1', 'POST', '/staff/award', {}, { origin: 'https://evil.test' });
  await fails('BAD_ORIGIN', 't1', 'POST', '/staff/award', {}, { 'x-app': '' });
});

test('圖片、下架查詢、去識別化與最後一位管理員', async () => {
  const p = await product();
  await fails('INVALID', 'admin', 'PUT', `/staff/products/${p.id}/image`, Buffer.from('<svg onload=alert(1)>xxxxxxxx'), { 'content-type': 'image/png' });
  await ok('admin', 'PUT', `/staff/products/${p.id}/image`, Buffer.from('89504e470d0a1a0a0000000000', 'hex'), { 'content-type': 'image/png' });
  assert.ok((await ok('s1', 'GET', '/student/products')).find((x) => x.id === p.id).has_image);
  await ok('admin', 'PATCH', `/staff/products/${p.id}`, { listed: false });
  assert.ok(!(await ok('s1', 'GET', '/student/products')).some((x) => x.id === p.id));
  await fails('LAST_ADMIN', 'admin', 'PATCH', `/admin/staff/${S.adminId}`, { active: false });
  await ok('admin', 'POST', `/staff/students/${S.s11Id}/anonymize`, {});
  const u = (await owner.query('select label, email, google_sub, active from users where id = $1', [S.s11Id])).rows[0];
  assert.deepEqual([u.email, u.google_sub, u.active, /^已移除-/.test(u.label)], [null, null, false, true]);
});

test('對帳：所有餘額與庫存都等於帳本加總', async () => {
  const { rows } = await owner.query(`
    select 'point' from accounts a where balance <> (select coalesce(sum(delta), 0) from point_ledger where account_id = a.id)
    union all select 'stock' from products p where stock <> (select coalesce(sum(delta), 0) from stock_ledger where product_id = p.id)`);
  assert.equal(rows.length, 0);
});
