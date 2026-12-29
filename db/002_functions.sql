-- 權限輔助函式與交易。點數、庫存、兌換只能透過這裡的函式變更。
set search_path = shop, pg_temp;

create function fail(p_code text, p_message text) returns void language plpgsql as $$
begin
  raise exception '%', p_message using errcode = 'SH001', detail = p_code;
end $$;

create function taipei_day(t timestamptz) returns date language sql stable as
$$ select (t at time zone 'Asia/Taipei')::date $$;

---------------------------------------------------------------- 目前使用者
create function app_uid() returns uuid language sql stable as
$$ select nullif(current_setting('app.uid', true), '')::uuid $$;

create function app_role() returns text language sql stable security definer set search_path = shop, pg_temp as
$$ select role from users where id = app_uid() and active $$;

create function can_shop() returns boolean language sql stable security definer set search_path = shop, pg_temp as
$$ select exists (select 1 from users where id = app_uid() and active
                    and (role = 'admin' or (role = 'teacher' and can_manage_shop))) $$;

create function managed_class_ids() returns setof int language sql stable security definer set search_path = shop, pg_temp as
$$ select id from classes where app_role() = 'admin'
   union
   select class_id from teacher_classes where teacher_id = app_uid() and app_role() = 'teacher' $$;

create function managed_group_ids() returns setof uuid language sql stable security definer set search_path = shop, pg_temp as
$$ select id from groups where app_role() = 'admin' or class_id in (select managed_class_ids()) $$;

create function managed_account_ids() returns setof uuid language sql stable security definer set search_path = shop, pg_temp as
$$ select a.id from accounts a join users u on u.id = a.user_id where u.class_id in (select managed_class_ids())
   union all
   select id from accounts where group_id in (select managed_group_ids()) $$;

create function own_group_ids() returns setof uuid language sql stable security definer set search_path = shop, pg_temp as
$$ select g.id from group_members m join groups g on g.id = m.group_id
    where m.student_id = app_uid() and g.active and app_role() = 'student' $$;

create function own_account_ids() returns setof uuid language sql stable security definer set search_path = shop, pg_temp as
$$ select id from accounts where user_id = app_uid() and app_role() = 'student'
   union all
   select id from accounts where group_id in (select own_group_ids()) $$;

create function own_class_id() returns int language sql stable security definer set search_path = shop, pg_temp as
$$ select class_id from users where id = app_uid() $$;

create function class_grade(p_class int) returns smallint language sql stable security definer set search_path = shop, pg_temp as
$$ select grade from classes where id = p_class $$;

---------------------------------------------------------------- 登入
-- 只有事先建檔的帳號可以登入；第一次登入時綁定 Google 帳號識別碼。
create function login_google(p_email text, p_sub text, p_token_hash bytea) returns uuid
language plpgsql security definer set search_path = shop, pg_temp as $$
declare u users;
begin
  select * into u from users where google_sub = p_sub for no key update;
  if not found then
    select * into u from users where email = lower(p_email) and google_sub is null for no key update;
    if found then
      update users set google_sub = p_sub where id = u.id;
    end if;
  end if;
  if u.id is null or not u.active then
    perform fail('NOT_REGISTERED', '這個帳號尚未開通，請找老師協助。');
  end if;
  delete from sessions where last_seen < now() - interval '1 day' or created_at < now() - interval '12 hours';
  insert into sessions (token_hash, user_id) values (p_token_hash, u.id);
  return u.id;
end $$;

-- 閒置期限：學生 15 分鐘、教職員 2 小時；最長 12 小時。背景更新不延長期限。
create function session_user_info(p_token_hash bytea, p_touch boolean) returns jsonb
language plpgsql security definer set search_path = shop, pg_temp as $$
declare u users; s sessions;
begin
  select * into s from sessions where token_hash = p_token_hash;
  if not found then return null; end if;
  select * into u from users where id = s.user_id;
  if not u.active or s.created_at < now() - interval '12 hours'
     or s.last_seen < now() - (case when u.role = 'student' then interval '15 minutes' else interval '2 hours' end) then
    delete from sessions where token_hash = p_token_hash;
    return null;
  end if;
  if p_touch then
    update sessions set last_seen = now() where token_hash = p_token_hash and last_seen < now() - interval '20 seconds';
  end if;
  return jsonb_build_object('id', u.id, 'role', u.role, 'label', u.label,
    'canShop', u.role = 'admin' or (u.role = 'teacher' and u.can_manage_shop));
end $$;

create function session_end(p_token_hash bytea) returns void
language sql security definer set search_path = shop, pg_temp as
$$ delete from sessions where token_hash = p_token_hash $$;

---------------------------------------------------------------- 資料一致性
create function create_account() returns trigger language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  if tg_table_name = 'groups' then
    insert into accounts (group_id) values (new.id);
  elsif new.role = 'student' then
    insert into accounts (user_id) values (new.id);
  end if;
  return null;
end $$;
create trigger users_account after insert on users for each row execute function create_account();
create trigger groups_account after insert on groups for each row execute function create_account();

create function guard_user() returns trigger language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  if (new.role = 'student') <> (old.role = 'student') then
    perform fail('ROLE_CHANGE', '學生與教職員身分不能互換，請另外建立帳號。');
  end if;
  if old.role = 'admin' and old.active and (new.role <> 'admin' or not new.active) then
    perform pg_advisory_xact_lock(hashtext('shop.admins'));
    if not exists (select 1 from users where role = 'admin' and active and id <> old.id) then
      perform fail('LAST_ADMIN', '至少要保留一位啟用中的管理員。');
    end if;
  end if;
  if new.email is distinct from old.email then
    new.google_sub := null;
  end if;
  if new.email is distinct from old.email or not new.active then
    delete from sessions where user_id = old.id;
  end if;
  return new;
end $$;
create trigger users_guard before update on users for each row execute function guard_user();

-- 轉班後，離開原班級的小組。
create function leave_class_groups() returns trigger language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  delete from group_members m using groups g
   where m.student_id = new.id and g.id = m.group_id
     and (g.class_id <> new.class_id or g.grade <> class_grade(new.class_id));
  return null;
end $$;
create trigger users_leave_groups after update of class_id on users
  for each row when (old.class_id is distinct from new.class_id) execute function leave_class_groups();

create function guard_member() returns trigger language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  if not exists (
    select 1 from users u join classes c on c.id = u.class_id join groups g on g.id = new.group_id
     where u.id = new.student_id and u.role = 'student' and (g.class_id = c.id or g.grade = c.grade)) then
    perform fail('MEMBER_SCOPE', '只能加入符合小組班級或年級的學生。');
  end if;
  return new;
end $$;
create trigger group_members_guard before insert on group_members for each row execute function guard_member();

create function mark_image() returns trigger language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  update products set has_image = true where id = new.product_id;
  return null;
end $$;
create trigger product_images_mark after insert on product_images for each row execute function mark_image();

---------------------------------------------------------------- 帳本（內部使用，不授權給應用程式）
create function post_points(p_account uuid, p_delta int, p_kind text, p_reason text,
                            p_task int, p_redemption bigint, p_key uuid) returns int
language plpgsql set search_path = shop, pg_temp as $$
declare v int;
begin
  select balance into v from accounts where id = p_account for no key update;
  if not found then perform fail('NO_ACCOUNT', '找不到點數帳戶。'); end if;
  if v + p_delta < 0 then
    perform fail('INSUFFICIENT_POINTS', format('點數不足，目前有 %s 點。', v));
  end if;
  update accounts set balance = balance + p_delta where id = p_account returning balance into v;
  insert into point_ledger (account_id, delta, balance_after, kind, reason, task_id, redemption_id, actor_id, request_key)
  values (p_account, p_delta, v, p_kind, btrim(p_reason), p_task, p_redemption, app_uid(), p_key);
  return v;
end $$;

create function post_stock(p_product int, p_delta int, p_kind text, p_reason text, p_redemption bigint) returns int
language plpgsql set search_path = shop, pg_temp as $$
declare v int;
begin
  select stock into v from products where id = p_product for no key update;
  if not found then perform fail('NO_PRODUCT', '找不到這項商品。'); end if;
  if v + p_delta < 0 then
    perform fail('OUT_OF_STOCK', format('庫存不足，目前剩 %s 件。', v));
  end if;
  update products set stock = stock + p_delta where id = p_product returning stock into v;
  insert into stock_ledger (product_id, delta, stock_after, kind, reason, redemption_id, actor_id)
  values (p_product, p_delta, v, p_kind, btrim(p_reason), p_redemption, app_uid());
  return v;
end $$;

---------------------------------------------------------------- 核發與調整
-- p_items：[{"account": uuid, "points": int}]。整批成功或整批失敗。
-- 任務核發時，已領過此任務點數的帳戶會略過；相同 p_key 重送不會重複入帳。
create function award_points(p_task int, p_items jsonb, p_reason text, p_key uuid) returns jsonb
language plpgsql security definer set search_path = shop, pg_temp as $$
declare t tasks; i record; n_done int := 0; n_skip int := 0; ok boolean;
begin
  if coalesce(app_role(), '') not in ('teacher', 'admin') then perform fail('FORBIDDEN', '沒有核發點數的權限。'); end if;
  if p_key is null then perform fail('BAD_REQUEST', '缺少請求編號。'); end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 1000 then
    perform fail('BAD_REQUEST', '請至少選擇一個對象，一次最多 1000 筆。');
  end if;
  if p_task is null and length(btrim(coalesce(p_reason, ''))) = 0 then
    perform fail('REASON_REQUIRED', '請填寫原因。');
  end if;
  if p_task is not null then
    select * into t from tasks where id = p_task for share;
    if not found then perform fail('NO_TASK', '找不到這項任務。'); end if;
    if t.status <> 'open' then perform fail('TASK_CLOSED', '這項任務已結束，不能再核發。'); end if;
  end if;

  -- 依帳戶排序鎖定，避免兩批核發互相等待。
  for i in
    select (x->>'account')::uuid as account, (x->>'points')::int as points
      from jsonb_array_elements(p_items) x order by 1
  loop
    if i.account is null or i.account not in (select managed_account_ids()) then
      perform fail('FORBIDDEN', '名單中有不屬於您管理範圍的對象。');
    end if;
    if i.points is null or i.points = 0 or abs(i.points) > 10000 then
      perform fail('BAD_POINTS', '點數必須是 1 到 10000 的整數。');
    end if;
    perform 1 from accounts where id = i.account for no key update;
    if exists (select 1 from point_ledger where request_key = p_key and account_id = i.account) then
      n_skip := n_skip + 1; continue;
    end if;
    if p_task is null then
      perform post_points(i.account, i.points, case when i.points > 0 then 'manual' else 'adjust' end, p_reason, null, null, p_key);
    else
      if i.points < 0 then perform fail('BAD_POINTS', '任務點數必須大於 0。'); end if;
      select exists (
        select 1 from accounts a
          left join users u on u.id = a.user_id left join classes c on c.id = u.class_id
          left join groups g on g.id = a.group_id left join classes gc on gc.id = g.class_id
         where a.id = i.account
           and (a.user_id is not null) = (t.award_to = 'student')
           and (t.class_id is null or t.class_id = coalesce(u.class_id, g.class_id))
           and (t.grade is null or t.grade = coalesce(c.grade, gc.grade, g.grade))) into ok;
      if not ok then perform fail('TASK_SCOPE', '名單中有不符合這項任務適用範圍的對象。'); end if;
      if exists (select 1 from point_ledger where task_id = p_task and account_id = i.account and kind = 'task') then
        n_skip := n_skip + 1; continue;
      end if;
      perform post_points(i.account, i.points, 'task', coalesce(nullif(btrim(p_reason), ''), t.name), p_task, null, p_key);
    end if;
    n_done := n_done + 1;
  end loop;
  return jsonb_build_object('awarded', n_done, 'skipped', n_skip);
end $$;

---------------------------------------------------------------- 庫存
create function change_stock(p_product int, p_delta int, p_kind text, p_reason text) returns int
language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  if not can_shop() then perform fail('FORBIDDEN', '沒有管理商品的權限。'); end if;
  if p_kind is null or p_kind not in ('initial', 'restock', 'adjust') then perform fail('BAD_REQUEST', '庫存異動類型不正確。'); end if;
  if p_delta is null or p_delta = 0 or abs(p_delta) > 100000 or (p_kind <> 'adjust' and p_delta < 0) then
    perform fail('BAD_STOCK', '請輸入正確的數量。');
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then perform fail('REASON_REQUIRED', '請填寫原因。'); end if;
  return post_stock(p_product, p_delta, p_kind, p_reason, null);
end $$;

---------------------------------------------------------------- 兌換
-- 回傳無法兌換的原因；可以兌換時回傳 null。查詢與正式兌換共用同一套規則。
create function redeem_problem(p_student uuid, p_product products, p_account accounts) returns jsonb
language plpgsql stable set search_path = shop, pg_temp as $$
declare lim int; n int; g groups;
begin
  if not p_product.listed then
    return jsonb_build_object('code', 'NOT_LISTED', 'message', '這項商品目前沒有上架。');
  end if;
  if p_product.available_from > now() then
    return jsonb_build_object('code', 'NOT_STARTED', 'message',
      '還沒開放兌換，開始時間是 ' || to_char(p_product.available_from at time zone 'Asia/Taipei', 'MM/DD HH24:MI') || '。');
  end if;
  if p_product.available_until <= now() then
    return jsonb_build_object('code', 'ENDED', 'message', '這項商品的兌換期間已結束。');
  end if;
  if p_product.stock < 1 then
    return jsonb_build_object('code', 'OUT_OF_STOCK', 'message', '這項商品已經換完了。');
  end if;
  if p_account.group_id is not null then
    select * into g from groups where id = p_account.group_id;
    if not g.active or not g.can_redeem then
      return jsonb_build_object('code', 'GROUP_DISABLED', 'message', '這個小組目前不能用點數兌換。');
    end if;
  end if;

  select daily_redeem_limit into lim from settings;
  if lim is not null then
    select count(*) into n from redemptions where student_id = p_student
       and status in ('pending', 'completed') and taipei_day(created_at) = taipei_day(now());
    if n >= lim then
      return jsonb_build_object('code', 'DAILY_LIMIT', 'message', format('今天已兌換 %s 次，每天最多 %s 次。', n, lim));
    end if;
  end if;
  if p_product.per_day_limit is not null then
    select count(*) into n from redemptions where student_id = p_student and product_id = p_product.id
       and status in ('pending', 'completed') and taipei_day(created_at) = taipei_day(now());
    if n >= p_product.per_day_limit then
      return jsonb_build_object('code', 'PRODUCT_DAILY_LIMIT', 'message',
        format('這項商品每人每天最多換 %s 件，你今天已經換了 %s 件。', p_product.per_day_limit, n));
    end if;
  end if;
  if p_product.total_limit is not null then
    select count(*) into n from redemptions where student_id = p_student and product_id = p_product.id
       and status in ('pending', 'completed')
       and (p_product.available_from is null or created_at >= p_product.available_from);
    if n >= p_product.total_limit then
      return jsonb_build_object('code', 'PRODUCT_TOTAL_LIMIT', 'message',
        format('這項商品每人最多換 %s 件，你已經換了 %s 件。', p_product.total_limit, n));
    end if;
  end if;
  if p_account.balance < p_product.cost then
    return jsonb_build_object('code', 'INSUFFICIENT_POINTS', 'message',
      format('點數不足，還差 %s 點。', p_product.cost - p_account.balance));
  end if;
  return null;
end $$;

-- 掃描後的商品資料，以及每個可用帳戶能否兌換。
create function lookup_product(p_code text) returns jsonb
language plpgsql stable security definer set search_path = shop, pg_temp as $$
declare p products; acc jsonb;
begin
  if app_role() is distinct from 'student' then perform fail('FORBIDDEN', '只有學生可以兌換。'); end if;
  select * into p from products where qr_code = upper(p_code);
  if not found then perform fail('NO_PRODUCT', '找不到這項商品，請確認 QR Code。'); end if;
  select jsonb_agg(jsonb_build_object('id', a.id, 'name', g.name, 'balance', a.balance,
                   'problem', redeem_problem(app_uid(), p, a)) order by a.group_id is not null, g.name)
    into acc
    from accounts a left join groups g on g.id = a.group_id where a.id in (select own_account_ids());
  return jsonb_build_object('id', p.id, 'code', p.qr_code, 'name', p.name, 'description', p.description,
    'cost', p.cost, 'stock', case when p.show_stock then p.stock end, 'hasImage', p.has_image, 'accounts', acc);
end $$;

-- 送出兌換：在同一筆交易檢查資格、扣點、扣庫存並建立紀錄。
-- 鎖定順序固定為 學生 → 商品 → 帳戶，最後一件商品只會有一人成功。
create function request_redemption(p_code text, p_account uuid, p_expected_cost int, p_key uuid) returns jsonb
language plpgsql security definer set search_path = shop, pg_temp as $$
declare p products; a accounts; r redemptions; problem jsonb;
begin
  if app_role() is distinct from 'student' then perform fail('FORBIDDEN', '只有學生可以兌換。'); end if;
  if p_key is null or p_account is null then perform fail('BAD_REQUEST', '兌換資料不完整，請重新掃描。'); end if;
  perform 1 from users where id = app_uid() for no key update;

  select * into r from redemptions where student_id = app_uid() and request_key = p_key;
  if found then
    return jsonb_build_object('id', r.id, 'code', r.code, 'status', r.status, 'repeated', true);
  end if;

  select * into p from products where qr_code = upper(p_code) for no key update;
  if not found then perform fail('NO_PRODUCT', '找不到這項商品，請確認 QR Code。'); end if;
  if p_account not in (select own_account_ids()) then perform fail('FORBIDDEN', '不能使用這個點數帳戶。'); end if;
  select * into a from accounts where id = p_account for no key update;

  problem := redeem_problem(app_uid(), p, a);
  if problem is not null then perform fail(problem->>'code', problem->>'message'); end if;
  if p.cost is distinct from p_expected_cost then
    perform fail('PRICE_CHANGED', format('商品點數已改為 %s 點，請重新確認。', p.cost));
  end if;

  insert into redemptions (code, student_id, account_id, product_id, product_name, cost, request_key)
  values ('R' || to_char(now() at time zone 'Asia/Taipei', 'YYMMDD') || '-' || lpad(nextval('redemption_seq')::text, 5, '0'),
          app_uid(), a.id, p.id, p.name, p.cost, p_key)
  returning * into r;
  perform post_points(a.id, -p.cost, 'redeem', '兌換 ' || p.name, null, r.id, null);
  perform post_stock(p.id, -1, 'redeem', '兌換 ' || r.code, r.id);
  return jsonb_build_object('id', r.id, 'code', r.code, 'status', r.status, 'repeated', false);
end $$;

-- approve：核准完成；reject：駁回；cancel：學生自行取消；refund：完成後退款。
-- 後三者退回點數；reject、cancel 一定回補庫存，refund 依 p_restock 決定。
create function decide_redemption(p_id bigint, p_action text, p_note text, p_restock boolean) returns jsonb
language plpgsql security definer set search_path = shop, pg_temp as $$
declare r redemptions; staff boolean; new_status text; note text := btrim(coalesce(p_note, ''));
begin
  new_status := case p_action when 'approve' then 'completed' when 'reject' then 'rejected'
                              when 'cancel' then 'cancelled' when 'refund' then 'refunded' end;
  if new_status is null then perform fail('BAD_REQUEST', '不支援的操作。'); end if;

  select * into r from redemptions where id = p_id for no key update;
  if not found then perform fail('NO_REDEMPTION', '找不到這筆兌換。'); end if;
  staff := coalesce(app_role(), '') in ('teacher', 'admin') and (
      r.account_id in (select managed_account_ids())
      or exists (select 1 from users where id = r.student_id and class_id in (select managed_class_ids())));
  if p_action = 'cancel' then
    if app_role() is distinct from 'student' or r.student_id <> app_uid() then perform fail('NO_REDEMPTION', '找不到這筆兌換。'); end if;
  elsif not staff then
    perform fail('NO_REDEMPTION', '找不到這筆兌換。');
  end if;

  if r.status = new_status then
    return jsonb_build_object('id', r.id, 'code', r.code, 'status', r.status, 'repeated', true);
  end if;
  if r.status <> (case p_action when 'refund' then 'completed' else 'pending' end) then
    perform fail('WRONG_STATUS', '這筆兌換已經處理過，請重新整理。');
  end if;
  if p_action in ('reject', 'refund') and note = '' then perform fail('REASON_REQUIRED', '請填寫原因。'); end if;

  update redemptions set status = new_status, decided_at = now(), decided_by = app_uid(), decision_note = left(note, 150)
   where id = r.id;
  if p_action <> 'approve' then
    if p_action <> 'refund' or coalesce(p_restock, false) then
      perform post_stock(r.product_id, 1, 'return', left((case p_action when 'cancel' then '學生取消 ' when 'reject' then '駁回 ' else '退款 ' end) || r.code, 200), r.id);
    end if;
    perform post_points(r.account_id, r.cost, 'return',
      left((case p_action when 'cancel' then '取消兌換 ' when 'reject' then '兌換未核准 ' else '兌換退款 ' end)
           || r.product_name || case when note <> '' then '：' || note else '' end, 200), null, r.id, null);
  end if;
  return jsonb_build_object('id', r.id, 'code', r.code, 'status', new_status, 'repeated', false);
end $$;

---------------------------------------------------------------- 去識別化
-- 帳本必須保留，因此移除可辨識的資料而不刪除紀錄。無法復原。
create function anonymize_student(p_id uuid) returns void
language plpgsql security definer set search_path = shop, pg_temp as $$
begin
  if app_role() is distinct from 'admin' then perform fail('FORBIDDEN', '只有管理員可以執行。'); end if;
  if exists (select 1 from redemptions where student_id = p_id and status = 'pending') then
    perform fail('HAS_PENDING', '這位學生還有待核准的兌換，請先處理。');
  end if;
  delete from group_members where student_id = p_id;
  update users set active = false, email = null, label = '已移除-' || left(p_id::text, 8) where id = p_id and role = 'student';
  if not found then perform fail('NO_STUDENT', '找不到這位學生。'); end if;
end $$;
