// 體驗版使用 PGlite 執行同一套資料庫規則；確認主要流程與權限和正式版一致。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createLocalApi } from '../demo/local-api.mjs';

test('體驗版：兌換、核准、匯入、圖片、權限與重設', async () => {
  const sql = await Promise.all(['001_schema', '002_functions', '003_permissions'].map((f) => readFile(new URL(`../db/${f}.sql`, import.meta.url), 'utf8')));
  const db = new PGlite();
  const api = createLocalApi(db, sql);
  await api.setup();
  await api.setup(); // 重複開啟不會重建

  const users = (await api.send(null, 'GET', '/auth/dev/users')).data;
  assert.equal(users.length, 15);
  const student = await api.login('s50101@example.test');
  const teacher = await api.login('teacher1@example.test');
  const other = await api.login('teacher2@example.test');
  const ok = async (...a) => { const r = await api.send(...a); assert.equal(r.status, 200, JSON.stringify(r)); return r.data; };
  const fails = async (code, ...a) => assert.equal((await api.send(...a)).data.code, code);

  await fails('LOGIN_REQUIRED', null, 'GET', '/me');
  const p = await ok(student, 'GET', '/student/lookup/TESTAAA3');
  const body = { code: p.code, account: p.accounts[0].id, cost: p.cost, key: crypto.randomUUID() };
  const [a, b] = await Promise.all([ok(student, 'POST', '/student/redemptions', body), ok(student, 'POST', '/student/redemptions', body)]);
  assert.equal(a.id, b.id);
  const s2 = await api.login('s50108@example.test');
  const p2 = await ok(s2, 'GET', '/student/lookup/TESTAAA3');
  assert.equal(p2.accounts[0].problem.code, 'OUT_OF_STOCK');
  await fails('FORBIDDEN', student, 'GET', '/staff/students');
  await fails('NO_REDEMPTION', other, 'POST', `/staff/redemptions/${a.id}/approve`, {});
  await ok(teacher, 'POST', `/staff/redemptions/${a.id}/approve`, {});
  const home = await ok(student, 'GET', '/student/home');
  assert.equal(home.accounts[0].balance, 5);
  assert.equal(home.redemptions[0].status, 'completed');
  assert.equal(typeof home.redemptions[0].created_at, 'string');

  const quiz = (await ok(teacher, 'GET', '/staff/tasks')).find((t) => t.award_method === 'csv');
  const imported = await ok(teacher, 'POST', '/staff/import', { task: quiz.id, key: crypto.randomUUID(), commit: true, rows: [{ who: 's50101@example.test', points: 10 }] });
  assert.equal(imported.result.awarded, 1);

  const { id } = await ok(teacher, 'POST', '/staff/products', { name: '貼紙', description: '', cost: 3, stock: 2, show_stock: true, available_until: '2030-01-01T00:00:00Z' });
  const png = new Blob([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0, 0])], { type: 'image/png' });
  await ok(teacher, 'PUT', `/staff/products/${id}/image`, png);
  const img = await ok(student, 'GET', `/products/${id}/image`);
  assert.equal(img.raw.length, 13);
  const groups = await ok(teacher, 'GET', '/staff/groups');
  await ok(teacher, 'PUT', `/staff/groups/${groups[0].id}/members`, { students: groups[0].members.slice(0, 2).map((m) => m.id) });
  const admin = await api.login('admin@example.test');
  const staff = (await ok(admin, 'GET', '/admin/staff')).find((u) => u.label === '五年二班導師');
  await ok(admin, 'PATCH', `/admin/staff/${staff.id}`, { classes: [1, 2], can_manage_shop: true });

  await api.setup({ reset: true });
  await fails('LOGIN_REQUIRED', student, 'GET', '/me');
  assert.equal((await ok(await api.login('s50101@example.test'), 'GET', '/student/home')).accounts[0].balance, 35);
  await db.close();
});
