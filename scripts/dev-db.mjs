// 開發與測試專用的本機 PostgreSQL（127.0.0.1:5433）。不要用於正式環境。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { migrate } from './migrate.mjs';

// 依序尋找：PG_BIN 指定的位置、專案旁 _tools 的可攜版、PostgreSQL 17 的預設安裝位置。
const PROJECT = fileURLToPath(new URL('..', import.meta.url));
const TOOLS = path.join(PROJECT, '..', '_tools');
const BIN = [process.env.PG_BIN, path.join(TOOLS, 'pgsql17', 'bin'), 'C:\\Program Files\\PostgreSQL\\17\\bin']
  .find((dir) => dir && existsSync(path.join(dir, 'initdb.exe')));
if (!BIN) throw new Error('找不到 PostgreSQL 17。請先安裝，或以環境變數 PG_BIN 指定 bin 資料夾。');
const HOME = existsSync(path.join(TOOLS, 'pgdata-dev')) ? TOOLS : path.join(PROJECT, '.devdb');
const DATA = path.join(HOME, 'pgdata-dev');
const PORT = Number(process.env.DEV_DB_PORT ?? 5433);
const adminUrl = (name) => `postgres://postgres@127.0.0.1:${PORT}/${name}`;
export const appUrl = (name) => `postgres://shop_app@127.0.0.1:${PORT}/${name}`;

function run(exe, args) {
  const r = spawnSync(path.join(BIN, exe), args, { stdio: 'ignore', windowsHide: true });
  if (r.status !== 0) throw new Error(`${exe} 執行失敗（${r.error?.message ?? r.status}）`);
}

export function startDevDb() {
  if (!existsSync(path.join(DATA, 'PG_VERSION'))) {
    run('initdb.exe', ['-D', DATA, '-U', 'postgres', '-E', 'UTF8', '--locale=C', '-A', 'trust']);
  }
  const status = spawnSync(path.join(BIN, 'pg_ctl.exe'), ['-D', DATA, 'status'], { stdio: 'ignore', windowsHide: true });
  if (status.status !== 0) {
    run('pg_ctl.exe', ['-D', DATA, '-w', '-l', path.join(HOME, 'pg-dev.log'), '-o', `-p ${PORT} -h 127.0.0.1`, 'start']);
  }
}
export const stopDevDb = () => run('pg_ctl.exe', ['-D', DATA, '-m', 'fast', '-w', 'stop']);

/** 建立資料庫；fresh 為 true 時先刪除同名的測試資料庫。 */
export async function prepareDb(name, { fresh = false } = {}) {
  const c = new pg.Client({ connectionString: adminUrl('postgres') });
  await c.connect();
  if (fresh) await c.query(`drop database if exists ${c.escapeIdentifier(name)} with (force)`);
  const exists = (await c.query('select 1 from pg_database where datname = $1', [name])).rowCount > 0;
  if (!exists) await c.query(`create database ${c.escapeIdentifier(name)}`);
  await c.end();
  await migrate(adminUrl(name), 'dev-only');
  return { created: !exists, adminUrl: adminUrl(name), appUrl: appUrl(name) };
}

if (import.meta.main && process.argv[2] === 'stop') stopDevDb();
