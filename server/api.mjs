// API 路由。角色檢查在此做第一層，資料列權限與交易規則由資料庫把關。
import { HttpError, bool, date, email, insertSql, int, opt, pick, str, updateSql } from './core.mjs';

const CODE_CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // 排除易混淆的 I、L、O、U
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => CODE_CHARS[b % 32]).join('');

const TASK = { name: str, description: str, type: str, points: int, starts_at: opt(date), ends_at: opt(date) };
const PRODUCT = {
  name: str, description: str, cost: int, show_stock: bool, per_day_limit: opt(int), total_limit: opt(int),
  available_from: opt(date), available_until: opt(date),
};
const PAGE = 100;

function imageType(b) {
  if (b.length > 12) {
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    const text = (from, to) => String.fromCharCode(...b.subarray(from, to));
    if (b[0] === 0x89 && text(1, 4) === 'PNG') return 'image/png';
    if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
  }
  throw new HttpError(400, 'INVALID', '圖片必須是 JPG、PNG 或 WebP。');
}

export function registerApi(router) {
  // who：'student'、'staff'、'admin'、'any'。handler 在以該使用者身分開啟的交易中執行。
  const api = (who, method, path, handler) => router.on(method, `/api${path}`, Object.assign(handler, { who }));
  const found = (row) => {
    if (!row) throw new HttpError(404, 'NOT_FOUND', '找不到資料，或沒有權限修改。');
    return row;
  };
  const id = (v) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(404, 'NOT_FOUND', '找不到資料。');
    return n;
  };
  const before = (q) => (q.get('before') ? id(q.get('before')) : null);
  const patch = async (db, table, key, body, spec) => {
    const p = pick(body, spec, { partial: true });
    return found(await db.one(updateSql(table, p), [...p.vals, key]));
  };

  api('any', 'GET', '/me', async (db, { user }) => user);
  api('any', 'GET', '/products/:id/image', async (db, { params }) => {
    const r = found(await db.one('select mime, bytes from product_images where product_id = $1', [id(params.id)]));
    return { raw: r.bytes, type: r.mime };
  });

  ////////////////////////////////////////////////// 學生
  api('student', 'GET', '/student/home', async (db) => ({
    accounts: await db.rows(`
      select a.id, a.balance, g.name, g.can_redeem from accounts a left join groups g on g.id = a.group_id
       order by a.group_id is not null, g.name`),
    ledger: await db.rows(`
      select id, account_id, delta, balance_after, kind, reason, created_at from point_ledger order by id desc limit 100`),
    redemptions: await db.rows(`
      select r.id, r.code, r.account_id, r.product_name, r.cost, r.status, r.created_at, r.decided_at, r.decision_note,
             r.student_id = app_uid() as mine
        from redemptions r order by r.id desc limit 50`),
    tasks: await db.rows(`
      select t.id, t.name, t.description, t.type, t.award_to, t.points, t.starts_at, t.ends_at,
             exists (select 1 from point_ledger l where l.task_id = t.id and l.kind = 'task') as awarded
        from tasks t where t.status = 'open' and (t.starts_at is null or t.starts_at <= now())
         and (t.ends_at is null or t.ends_at > now()) order by t.ends_at nulls last, t.id desc limit 50`),
  }));
  api('student', 'GET', '/student/products', (db) => db.rows(`
    select id, name, description, cost, has_image, available_from, available_until,
           case when show_stock then stock end as stock, stock = 0 as sold_out,
           coalesce(available_from > now(), false) as upcoming
      from products where listed and (available_until is null or available_until > now())
     order by stock = 0, cost, name`));
  api('student', 'GET', '/student/lookup/:code', async (db, { params }) =>
    (await db.one('select lookup_product($1) as p', [params.code])).p);
  api('student', 'POST', '/student/redemptions', async (db, { body }) =>
    (await db.one('select request_redemption($1, $2, $3, $4) as r', [str(body.code), str(body.account), int(body.cost), str(body.key)])).r);
  api('student', 'POST', '/student/redemptions/:id/cancel', async (db, { params }) =>
    (await db.one("select decide_redemption($1, 'cancel', '', true) as r", [id(params.id)])).r);

  ////////////////////////////////////////////////// 教師：兌換
  api('staff', 'GET', '/staff/boot', async (db, { user }) => ({
    me: user,
    classes: await db.rows('select id, grade, name, active from classes order by grade, name'),
    settings: await db.one('select daily_redeem_limit from settings'),
    pending: (await db.one("select count(*) as n from redemptions where status = 'pending'")).n,
  }));
  api('staff', 'GET', '/staff/redemptions', (db, { query }) => db.rows(`
    select r.id, r.code, r.product_name, r.cost, r.status, r.created_at, r.decided_at, r.decision_note,
           s.label as student, c.grade, c.name as class_name, g.name as group_name, d.label as decided_by
      from redemptions r
      left join users s on s.id = r.student_id left join classes c on c.id = s.class_id
      left join accounts a on a.id = r.account_id left join groups g on g.id = a.group_id
      left join users d on d.id = r.decided_by and d.role <> 'student'
     where ($1::text is null or r.status = $1) and ($2::bigint is null or r.id < $2)
     order by r.id desc limit ${PAGE}`, [query.get('status') || null, before(query)]));
  api('staff', 'POST', '/staff/redemptions/:id/:action', async (db, { params, body }) => {
    if (!['approve', 'reject', 'refund'].includes(params.action)) throw new HttpError(404, 'NOT_FOUND', '找不到這項操作。');
    return (await db.one('select decide_redemption($1, $2, $3, $4) as r',
      [id(params.id), params.action, body.note ?? '', body.restock === true])).r;
  });

  ////////////////////////////////////////////////// 教師：學生與小組
  api('staff', 'GET', '/staff/students', (db, { query }) => db.rows(`
    select u.id, u.label, u.email, u.active, u.class_id, u.google_sub is not null as linked, a.id as account_id, a.balance
      from users u join accounts a on a.user_id = u.id
     where u.role = 'student' and u.email is not null and ($1::int is null or u.class_id = $1)
     order by u.class_id, u.label`, [query.get('class') ? id(query.get('class')) : null]));
  api('staff', 'POST', '/staff/students', async (db, { body }) => {
    if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 200) {
      throw new HttpError(400, 'INVALID', '請輸入 1 到 200 位學生。');
    }
    for (const r of body.rows) {
      const p = pick({ role: 'student', class_id: body.class_id, label: r.label, email: r.email },
        { role: str, class_id: int, label: str, email });
      try {
        await db.one(insertSql('users', p), p.vals);
      } catch (e) {
        if (e.code === '23505' || e.code === '23514') {
          throw new HttpError(409, 'ROW', `「${p.vals[2]}」無法建立：${e.code === '23505' ? '代碼或電子郵件已存在' : '代碼或電子郵件格式不正確'}。整批都沒有儲存。`);
        }
        throw e;
      }
    }
    return { added: body.rows.length };
  });
  api('staff', 'PATCH', '/staff/students/:id', (db, { params, body }) =>
    patch(db, 'users', params.id, body, { label: str, email, class_id: int, active: bool }));
  api('admin', 'POST', '/staff/students/:id/anonymize', async (db, { params }) => {
    await db.one('select anonymize_student($1)', [params.id]);
    return { ok: true };
  });

  api('staff', 'GET', '/staff/groups', (db) => db.rows(`
    select g.id, g.name, g.class_id, g.grade, g.can_redeem, g.active, a.id as account_id, a.balance,
           coalesce((select json_agg(json_build_object('id', u.id, 'label', u.label) order by u.label)
              from group_members m join users u on u.id = m.student_id where m.group_id = g.id), '[]') as members
      from groups g join accounts a on a.group_id = g.id order by g.active desc, g.grade, g.class_id, g.name`));
  api('staff', 'POST', '/staff/groups', async (db, { body }) => {
    const p = pick(body, { name: str, class_id: opt(int), grade: opt(int), can_redeem: bool });
    return db.one(insertSql('groups', p), p.vals);
  });
  api('staff', 'PATCH', '/staff/groups/:id', (db, { params, body }) =>
    patch(db, 'groups', params.id, body, { name: str, can_redeem: bool, active: bool }));
  api('staff', 'PUT', '/staff/groups/:id/members', async (db, { params, body }) => {
    if (!Array.isArray(body.students)) throw new HttpError(400, 'INVALID', '組員名單格式不正確。');
    await db.rows('delete from group_members where group_id = $1 and student_id <> all($2::uuid[])', [params.id, body.students]);
    await db.rows(`insert into group_members (group_id, student_id) select $1, x from unnest($2::uuid[]) x
                    where not exists (select 1 from group_members where group_id = $1 and student_id = x)`, [params.id, body.students]);
    return { ok: true };
  });

  ////////////////////////////////////////////////// 教師：任務與點數
  api('staff', 'GET', '/staff/tasks', (db) => db.rows(`
    select t.*, (select count(*) from point_ledger l where l.task_id = t.id and l.kind = 'task') as awarded
      from tasks t order by t.status desc, t.id desc limit 300`));
  api('staff', 'POST', '/staff/tasks', async (db, { body, user }) => {
    const p = pick({ ...body, created_by: user.id },
      { ...TASK, award_to: str, award_method: str, class_id: opt(int), grade: opt(int), created_by: str });
    return db.one(insertSql('tasks', p), p.vals);
  });
  api('staff', 'PATCH', '/staff/tasks/:id', (db, { params, body }) => patch(db, 'tasks', id(params.id), body, { ...TASK, status: str }));

  const award = async (db, task, items, reason, key) =>
    (await db.one('select award_points($1, $2, $3, $4) as r', [task, JSON.stringify(items), reason ?? '', str(key)])).r;
  api('staff', 'POST', '/staff/award', (db, { body }) => award(db, opt(int)(body.task), body.items ?? [], body.reason, body.key));

  // 匯入成績：commit 為 false 時只比對名單，不入帳。
  api('staff', 'POST', '/staff/import', async (db, { body }) => {
    const task = int(body.task);
    if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 1000) {
      throw new HttpError(400, 'INVALID', '檔案需有 1 到 1000 筆資料。');
    }
    const t = found(await db.one('select id, class_id, grade from tasks where id = $1', [task]));
    const people = await db.rows(`
      select u.label, u.email, u.active, a.id as account,
             ($2::int is null or u.class_id = $2) and ($3::int is null or c.grade = $3) as in_scope,
             exists (select 1 from point_ledger l where l.task_id = $1 and l.account_id = a.id and l.kind = 'task') as awarded
        from users u join accounts a on a.user_id = u.id join classes c on c.id = u.class_id
       where u.role = 'student' and u.email is not null and a.id in (select managed_account_ids())`, [t.id, t.class_id, t.grade]);
    const index = new Map();
    for (const p of people) {
      index.set(p.email, p);
      index.set(p.label.toLowerCase(), p);
    }
    const seen = new Set();
    const rows = body.rows.map((r) => {
      const who = str(r.who);
      const points = int(r.points);
      const p = index.get(who.toLowerCase());
      let status = 'ok';
      if (!p) status = 'unknown';
      else if (!p.active) status = 'inactive';
      else if (!p.in_scope) status = 'scope';
      else if (seen.has(p.account)) status = 'duplicate';
      else if (p.awarded) status = 'awarded';
      else if (points <= 0) status = 'zero';
      if (p) seen.add(p.account);
      return { who, student: p?.label ?? null, points, status, account: p?.account };
    });
    const items = rows.filter((r) => r.status === 'ok').map((r) => ({ account: r.account, points: r.points }));
    const result = body.commit === true && items.length ? await award(db, task, items, '', body.key) : null;
    return { rows: rows.map(({ account, ...r }) => r), result };
  });

  api('staff', 'GET', '/staff/ledger', (db, { query }) => db.rows(`
    select l.id, l.delta, l.balance_after, l.kind, l.reason, l.created_at, s.label as student, g.name as group_name,
           c.grade, c.name as class_name, case when u.role = 'student' then '學生' else u.label end as actor
      from point_ledger l join accounts a on a.id = l.account_id
      left join users s on s.id = a.user_id left join groups g on g.id = a.group_id
      left join classes c on c.id = coalesce(s.class_id, g.class_id) left join users u on u.id = l.actor_id
     where ($1::uuid is null or l.account_id = $1) and ($2::bigint is null or l.id < $2)
     order by l.id desc limit ${PAGE}`, [query.get('account') || null, before(query)]));

  ////////////////////////////////////////////////// 商品
  api('staff', 'GET', '/staff/products', (db) => db.rows('select * from products order by listed desc, name'));
  api('staff', 'POST', '/staff/products', async (db, { body }) => {
    const p = pick({ ...body, qr_code: newCode() }, { ...PRODUCT, qr_code: str });
    const row = await db.one(insertSql('products', p), p.vals);
    const stock = opt(int)(body.stock);
    if (stock) await db.one("select change_stock($1, $2, 'initial', '初始庫存')", [row.id, stock]);
    return row;
  });
  api('staff', 'PATCH', '/staff/products/:id', (db, { params, body }) => patch(db, 'products', id(params.id), body, { ...PRODUCT, listed: bool }));
  api('staff', 'POST', '/staff/products/:id/stock', async (db, { params, body }) => ({
    stock: (await db.one('select change_stock($1, $2, $3, $4) as s', [id(params.id), int(body.delta), str(body.kind), str(body.reason)])).s,
  }));
  api('staff', 'PUT', '/staff/products/:id/image', Object.assign(async (db, { params, raw }) => {
    await db.rows(`insert into product_images (product_id, mime, bytes) values ($1, $2, $3)
      on conflict (product_id) do update set mime = excluded.mime, bytes = excluded.bytes`, [id(params.id), imageType(raw), raw]);
    return { ok: true };
  }, { raw: true }));
  api('staff', 'GET', '/staff/stock-ledger', (db, { query }) => db.rows(`
    select l.id, l.delta, l.stock_after, l.kind, l.reason, l.created_at, p.name as product,
           coalesce(case when u.role <> 'student' then u.label end, '學生') as actor
      from stock_ledger l join products p on p.id = l.product_id left join users u on u.id = l.actor_id
     where ($1::int is null or l.product_id = $1) and ($2::bigint is null or l.id < $2)
     order by l.id desc limit ${PAGE}`, [query.get('product') ? id(query.get('product')) : null, before(query)]));

  ////////////////////////////////////////////////// 管理員
  api('admin', 'PATCH', '/admin/settings', async (db, { body }) => {
    await db.rows('update settings set daily_redeem_limit = $1', [opt(int)(body.daily_redeem_limit)]);
    return { ok: true };
  });
  api('admin', 'POST', '/admin/classes', (db, { body }) => {
    const p = pick(body, { grade: int, name: str });
    return db.one(insertSql('classes', p), p.vals);
  });
  api('admin', 'PATCH', '/admin/classes/:id', (db, { params, body }) =>
    patch(db, 'classes', id(params.id), body, { grade: int, name: str, active: bool }));

  const setClasses = async (db, teacher, classes) => {
    if (!Array.isArray(classes)) return;
    await db.rows('delete from teacher_classes where teacher_id = $1', [teacher]);
    await db.rows('insert into teacher_classes (teacher_id, class_id) select $1, x from unnest($2::int[]) x', [teacher, classes]);
  };
  const STAFF = {
    label: str, email, can_manage_shop: bool,
    role: (v) => {
      if (v !== 'teacher' && v !== 'admin') throw new HttpError(400, 'INVALID', '身分不正確。');
      return v;
    },
  };
  api('admin', 'GET', '/admin/staff', (db) => db.rows(`
    select u.id, u.role, u.label, u.email, u.can_manage_shop, u.active, u.google_sub is not null as linked,
           coalesce((select json_agg(class_id) from teacher_classes t where t.teacher_id = u.id), '[]') as classes
      from users u where role <> 'student' order by active desc, role, label`));
  api('admin', 'POST', '/admin/staff', async (db, { body }) => {
    const p = pick(body, STAFF);
    const row = await db.one(insertSql('users', p), p.vals);
    await setClasses(db, row.id, body.classes);
    return row;
  });
  api('admin', 'PATCH', '/admin/staff/:id', async (db, { params, body }) => {
    const row = await patch(db, 'users', params.id, body, { ...STAFF, active: bool });
    await setClasses(db, params.id, body.classes);
    return row;
  });
}
