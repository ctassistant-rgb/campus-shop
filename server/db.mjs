import pg from 'pg';

pg.types.setTypeParser(20, Number); // bigint：流水號與計數都在安全整數範圍內

export function createDb(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 20 });
  pool.on('error', (e) => console.error('資料庫閒置連線錯誤', e.message));

  return {
    pool,
    query: (sql, params) => pool.query(sql, params),
    one: async (sql, params) => (await pool.query(sql, params)).rows[0],
    /** 以指定使用者身分執行一筆交易；資料列權限依 app.uid 判斷。 */
    async asUser(uid, fn) {
      const c = await pool.connect();
      let broken;
      try {
        await c.query('begin');
        await c.query("select set_config('app.uid', $1, true)", [uid]);
        const result = await fn({
          rows: async (sql, params) => (await c.query(sql, params)).rows,
          one: async (sql, params) => (await c.query(sql, params)).rows[0],
        });
        await c.query('commit');
        return result;
      } catch (e) {
        await c.query('rollback').catch((err) => { broken = err; });
        throw e;
      } finally {
        c.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
