// 本機試用：啟動開發資料庫、建立測試資料，並以測試登入啟動系統。
//   npm run dev            保留上次的資料
//   npm run dev -- --reset 重建測試資料
import pg from 'pg';
import { prepareDb, startDevDb } from './dev-db.mjs';
import { seed } from './seed.mjs';

startDevDb();
const { created, adminUrl, appUrl } = await prepareDb('shop_dev', { fresh: process.argv.includes('--reset') });
if (created) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  await c.query('begin');
  await seed((sql, params) => c.query(sql, params));
  await c.query('commit');
  await c.end();
}

Object.assign(process.env, { DATABASE_URL: appUrl, PUBLIC_URL: 'http://localhost:3000', PORT: '3000', DEV_LOGIN: '1' });
await import('../server/index.mjs');
