import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createApp } from './app.mjs';
import { loadConfig } from './config.mjs';
import { createDb } from './db.mjs';

const config = loadConfig();
const db = createDb(config.databaseUrl);
await db.query('select 1 from settings limit 0'); // 啟動時就確認資料庫可用

const app = createApp(config, db);
const server = config.tls
  ? https.createServer({ cert: readFileSync(config.tls.cert), key: readFileSync(config.tls.key) }, app)
  : http.createServer(app);

server.listen(config.port, config.host, () => {
  console.log(`校園無人商店已啟動：${config.publicUrl}（監聽 ${config.host}:${config.port}）`);
  if (config.devLogin) console.log('測試登入已開啟，僅限本機使用。');
});

const stop = () => server.close(() => db.close().then(() => process.exit(0)));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
