-- 應用程式角色的權限與資料列政策（RLS）。
-- 每個請求在交易開始時設定 app.uid，以下政策據此限制可見與可改的資料。
set search_path = shop, pg_temp;

revoke all on all functions in schema shop from public;
grant usage on schema shop to shop_app;
alter role shop_app set search_path = shop, pg_temp;

grant execute on function
  app_uid(), app_role(), can_shop(), managed_class_ids(), managed_group_ids(), managed_account_ids(),
  own_group_ids(), own_account_ids(), own_class_id(), class_grade(int), taipei_day(timestamptz),
  login_google(text, text, bytea), session_user_info(bytea, boolean), session_end(bytea),
  award_points(int, jsonb, text, uuid), change_stock(int, int, text, text),
  lookup_product(text), request_redemption(text, uuid, int, uuid),
  decide_redemption(bigint, text, text, boolean), anonymize_student(uuid)
to shop_app;

-- 餘額、庫存、帳本、兌換只給讀取權；工作階段完全不開放。
grant select on classes, users, teacher_classes, groups, group_members, accounts, tasks, products,
  product_images, redemptions, point_ledger, stock_ledger, settings to shop_app;
grant insert (grade, name), update (grade, name, active) on classes to shop_app;
grant insert (role, label, email, class_id, can_manage_shop),
      update (role, label, email, class_id, can_manage_shop, active) on users to shop_app;
grant insert, delete on teacher_classes to shop_app;
grant insert (name, class_id, grade, can_redeem), update (name, can_redeem, active) on groups to shop_app;
grant insert, delete on group_members to shop_app;
grant insert (name, description, type, award_to, award_method, points, class_id, grade, starts_at, ends_at, created_by),
      update (name, description, type, points, starts_at, ends_at, status) on tasks to shop_app;
grant insert (qr_code, name, description, cost, show_stock, per_day_limit, total_limit, available_from, available_until),
      update (name, description, cost, show_stock, per_day_limit, total_limit, available_from, available_until, listed)
  on products to shop_app;
grant insert, update on product_images to shop_app;
grant update (daily_redeem_limit) on settings to shop_app;

do $$
declare t text;
begin
  foreach t in array array['classes','users','teacher_classes','sessions','groups','group_members','accounts','tasks',
                           'products','product_images','redemptions','point_ledger','stock_ledger','settings'] loop
    execute format('alter table shop.%I enable row level security', t);
  end loop;
end $$;

-- 班級
create policy classes_read on classes for select using (
  id in (select managed_class_ids()) or id = (select own_class_id()));
create policy classes_add on classes for insert with check ((select app_role()) = 'admin');
create policy classes_edit on classes for update using ((select app_role()) = 'admin');

-- 使用者：學生只看得到自己；教師看得到自己班的學生與教職員名單。
create policy users_read on users for select using (
  id = app_uid()
  or (role = 'student' and class_id in (select managed_class_ids()))
  or (role <> 'student' and (select app_role()) in ('teacher', 'admin')));
create policy users_add on users for insert with check (
  (select app_role()) = 'admin'
  or (role = 'student' and not can_manage_shop and class_id in (select managed_class_ids())));
create policy users_edit on users for update using (
  (select app_role()) = 'admin' or (role = 'student' and class_id in (select managed_class_ids())))
  with check (
  (select app_role()) = 'admin'
  or (role = 'student' and not can_manage_shop and class_id in (select managed_class_ids())));

create policy teacher_classes_read on teacher_classes for select using (
  teacher_id = app_uid() or (select app_role()) = 'admin');
create policy teacher_classes_add on teacher_classes for insert with check ((select app_role()) = 'admin');
create policy teacher_classes_del on teacher_classes for delete using ((select app_role()) = 'admin');

-- 小組
create policy groups_read on groups for select using (
  id in (select own_group_ids()) or (select app_role()) = 'admin' or class_id in (select managed_class_ids()));
create policy groups_add on groups for insert with check (
  (select app_role()) = 'admin' or class_id in (select managed_class_ids()));
create policy groups_edit on groups for update using (
  (select app_role()) = 'admin' or class_id in (select managed_class_ids()));
create policy members_read on group_members for select using (
  student_id = app_uid() or group_id in (select managed_group_ids()));
create policy members_add on group_members for insert with check (group_id in (select managed_group_ids()));
create policy members_del on group_members for delete using (group_id in (select managed_group_ids()));

-- 帳戶、點數、兌換
create policy accounts_read on accounts for select using (
  id in (select own_account_ids()) or id in (select managed_account_ids()));
create policy points_read on point_ledger for select using (
  account_id in (select own_account_ids()) or account_id in (select managed_account_ids()));
create policy redemptions_read on redemptions for select using (
  student_id = app_uid()
  or account_id in (select own_account_ids())
  or account_id in (select managed_account_ids())
  or student_id in (select id from users where class_id in (select managed_class_ids())));

-- 任務：教師可使用涵蓋自己班級的年級與全校任務，但只能編輯自己班級的任務。
create policy tasks_read on tasks for select using (
  (select app_role()) = 'admin'
  or ((select app_role()) = 'teacher' and (
        class_id in (select managed_class_ids())
        or (class_id is null and (grade is null or grade in (select class_grade(c) from managed_class_ids() c)))))
  or ((select app_role()) = 'student' and (
        class_id = (select own_class_id())
        or (class_id is null and (grade is null or grade = (select class_grade(own_class_id())))))));
create policy tasks_add on tasks for insert with check (
  created_by = app_uid() and ((select app_role()) = 'admin' or class_id in (select managed_class_ids())));
create policy tasks_edit on tasks for update using (
  (select app_role()) = 'admin' or class_id in (select managed_class_ids()));

-- 商品：學生只看得到上架商品。
create policy products_read on products for select using (
  listed or (select app_role()) in ('teacher', 'admin'));
create policy products_add on products for insert with check ((select can_shop()));
create policy products_edit on products for update using ((select can_shop()));
create policy images_read on product_images for select using (true);
create policy images_add on product_images for insert with check ((select can_shop()));
create policy images_edit on product_images for update using ((select can_shop()));
create policy stock_read on stock_ledger for select using ((select can_shop()));

create policy settings_read on settings for select using (true);
create policy settings_edit on settings for update using ((select app_role()) = 'admin');
