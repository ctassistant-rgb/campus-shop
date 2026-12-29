// 建立測試資料：全部是虛構的帳號與商品。本機試用與公開體驗版共用。
// query(sql, params) 需以資料庫擁有者身分、在同一筆交易內執行，並回傳 { rows }。
export async function seed(query) {
  const one = async (sql, p) => (await query(sql, p)).rows[0];
  const as = (id) => query("select set_config('app.uid', $1, true)", [id]);
  await query("select set_config('search_path', 'shop, pg_temp', true)");

  // 測試登入頁的帳號清單，只存在於測試資料庫。
  await query(`create function dev_users() returns table (role text, label text, email text) language sql stable
    security definer set search_path = shop, pg_temp as
    $$ select role, label, email from users where active order by role = 'student', role, label $$`);
  await query('revoke all on function dev_users() from public');
  await query('grant execute on function dev_users() to shop_app');

  const cls = {};
  for (const [grade, name] of [[5, '1班'], [5, '2班']]) cls[name] = (await one('insert into classes (grade, name) values ($1, $2) returning id', [grade, name])).id;
  const user = async (role, label, email, extra = {}) => (await one(
    'insert into users (role, label, email, class_id, can_manage_shop) values ($1, $2, $3, $4, $5) returning id',
    [role, label, email, extra.class ?? null, extra.shop ?? false])).id;
  const admin = await user('admin', '測試管理員', 'admin@example.test');
  const t1 = await user('teacher', '五年一班導師', 'teacher1@example.test', { shop: true });
  const t2 = await user('teacher', '五年二班導師', 'teacher2@example.test');
  await query('insert into teacher_classes values ($1, $2), ($3, $4)', [t1, cls['1班'], t2, cls['2班']]);
  const students = [];
  for (let i = 1; i <= 8; i++) students.push(await user('student', `501-0${i}`, `s5010${i}@example.test`, { class: cls['1班'] }));
  for (let i = 1; i <= 4; i++) await user('student', `502-0${i}`, `s5020${i}@example.test`, { class: cls['2班'] });

  const group = (await one("insert into groups (name, class_id) values ('海豚隊', $1) returning id", [cls['1班']])).id;
  for (const s of students.slice(0, 4)) await query('insert into group_members (group_id, student_id) values ($1, $2)', [group, s]);
  const account = async (col, id) => (await one(`select id from accounts where ${col} = $1`, [id])).id;
  const accounts = [];
  for (const s of students) accounts.push(await account('user_id', s));

  await as(t1);
  await query(`insert into tasks (name, description, type, award_method, points, class_id, created_by)
    values ('分數單元小測驗', '完成 Google 表單測驗，依分數得到點數。', 'quiz', 'csv', 10, $1, $2)`, [cls['1班'], t1]);
  const read = (await one(`insert into tasks (name, description, type, points, class_id, created_by)
    values ('閱讀一本科普書', '讀完後跟老師分享一個新發現。', 'reading', 15, $1, $2) returning id`, [cls['1班'], t1])).id;
  await query(`insert into tasks (name, description, type, award_to, points, class_id, created_by)
    values ('小組解題競賽', '全組合作完成三道題目。', 'competition', 'group', 30, $1, $2)`, [cls['1班'], t1]);
  const award = (task, list, reason) => query('select award_points($1, $2, $3, gen_random_uuid())', [task, JSON.stringify(list), reason]);
  await award(read, accounts.slice(0, 5).map((a) => ({ account: a, points: 15 })), '');
  await award(null, accounts.map((a, i) => ({ account: a, points: 20 + i * 5 })), '開學累積點數');
  await award(null, [{ account: await account('group_id', group), points: 60 }], '小組合作表現');

  await as(admin);
  for (const [code, name, desc, cost, stock] of [
    ['TESTAAA1', '自動鉛筆', '0.5 mm，附橡皮擦。', 20, 12], ['TESTAAA2', '造型橡皮擦', '款式隨機。', 10, 30],
    ['TESTAAA3', '方格筆記本', 'A5，共 40 頁。', 30, 1], ['TESTAAA4', '選座位券', '可選一天的座位。', 50, 5],
    ['TESTAAA5', '貼紙組', '', 15, 0], ['TESTAAA6', '午餐音樂點播券', '點播一首歌。', 25, 8],
  ]) {
    const { id } = await one('insert into products (qr_code, name, description, cost, listed) values ($1, $2, $3, $4, $5) returning id',
      [code, name, desc, cost, code !== 'TESTAAA6']);
    if (stock) await query("select change_stock($1, $2, 'initial', '初始庫存')", [id, stock]);
  }
}
