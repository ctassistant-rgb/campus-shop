// 建立第一位全校管理員：npm run create-admin -- 學校帳號電子郵件 顯示名稱
import pg from 'pg';

const [email, label] = process.argv.slice(2);
if (!email || !label) {
  console.error('用法：npm run create-admin -- 學校帳號電子郵件 顯示名稱');
  process.exit(1);
}
const c = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
await c.connect();
await c.query("insert into shop.users (role, label, email) values ('admin', $1, $2)", [label, email.toLowerCase()]);
await c.end();
console.log('已建立管理員，現在可以用這個 Google 帳號登入 /admin。');
