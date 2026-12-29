// 多個分頁共用同一個資料庫：由其中一個分頁的 worker 開啟，其他分頁轉送查詢。
import { PGlite } from './pglite/index.js';
import { worker } from './pglite/worker/index.js';
import { packError } from './pg-error.mjs';

worker({
  init(options) {
    // relaxedDurability：合併寫入瀏覽器儲存空間，不必每句 SQL 都等待，啟動才不會過慢。
    const db = new PGlite(options.dataDir, { relaxedDurability: true });
    for (const name of ['execProtocol', 'execProtocolStream']) {
      const original = db[name].bind(db);
      db[name] = async (...args) => {
        try { return await original(...args); } catch (e) { throw packError(e); }
      };
    }
    return db;
  },
});
