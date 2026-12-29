// 建立或更新資料庫結構。需要資料庫擁有者的連線，平常執行系統時不需要。
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const DIR = fileURLToPath(new URL('../db/', import.meta.url));

export async function migrate(adminUrl, appPassword) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    const { rows } = await c.query("select 1 from pg_roles where rolname = 'shop_app'");
    if (!rows.length) {
      if (!appPassword) throw new Error('第一次建立資料庫時需要 APP_DB_PASSWORD。');
      await c.query(`create role shop_app login password ${c.escapeLiteral(appPassword)}`);
    }
    await c.query('create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await c.query('select name from public.schema_migrations')).rows.map((r) => r.name));
    const applied = [];
    for (const name of (await readdir(DIR)).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await c.query('begin');
      try {
        await c.query(await readFile(DIR + name, 'utf8'));
        await c.query('insert into public.schema_migrations (name) values ($1)', [name]);
        await c.query('commit');
      } catch (e) {
        await c.query('rollback');
        throw new Error(`${name} 執行失敗：${e.message}`, { cause: e });
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await c.end();
  }
}

if (import.meta.main) {
  if (!process.env.ADMIN_DATABASE_URL) throw new Error('缺少環境變數 ADMIN_DATABASE_URL，請參考 README。');
  const applied = await migrate(process.env.ADMIN_DATABASE_URL, process.env.APP_DB_PASSWORD);
  console.log(applied.length ? `已套用：${applied.join('、')}` : '資料庫已是最新版本。');
}
