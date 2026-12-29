-- 資料表。由資料庫擁有者執行；應用程式以權限受限的 shop_app 連線。
create schema shop;
set search_path = shop, pg_temp;

create table classes (
  id     int generated always as identity primary key,
  grade  smallint not null check (grade between 1 and 12),
  name   text not null check (length(btrim(name)) between 1 and 30),
  active boolean not null default true,
  unique (grade, name)
);

-- label：學生為匿名代碼，教師為後台顯示名稱。
create table users (
  id              uuid primary key default gen_random_uuid(),
  role            text not null check (role in ('student', 'teacher', 'admin')),
  label           text not null check (length(btrim(label)) between 1 and 40),
  email           text check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+$'),
  google_sub      text unique,
  class_id        int references classes,
  can_manage_shop boolean not null default false,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  check ((role = 'student') = (class_id is not null)),
  check (email is not null or not active)
);
create unique index users_email_key on users (email);
create unique index users_student_code_key on users (lower(label)) where role = 'student';
create index users_class_idx on users (class_id);

create table teacher_classes (
  teacher_id uuid not null references users on delete cascade,
  class_id   int not null references classes on delete cascade,
  primary key (teacher_id, class_id)
);

create table sessions (
  token_hash bytea primary key,
  user_id    uuid not null references users on delete cascade,
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);

-- 班級內分組填 class_id；全年級分組填 grade。
create table groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(btrim(name)) between 1 and 40),
  class_id   int references classes,
  grade      smallint check (grade between 1 and 12),
  can_redeem boolean not null default true,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  check ((class_id is null) <> (grade is null))
);

create table group_members (
  group_id   uuid not null references groups on delete cascade,
  student_id uuid not null references users on delete cascade,
  primary key (group_id, student_id)
);
create index group_members_student_idx on group_members (student_id);

create table accounts (
  id       uuid primary key default gen_random_uuid(),
  user_id  uuid unique references users,
  group_id uuid unique references groups,
  balance  int not null default 0 check (balance >= 0),
  check ((user_id is null) <> (group_id is null))
);

-- class_id 與 grade 都空白代表全校。
create table tasks (
  id           int generated always as identity primary key,
  name         text not null check (length(btrim(name)) between 1 and 80),
  description  text not null default '' check (length(description) <= 1000),
  type         text not null check (type in ('quiz', 'challenge', 'reading', 'service', 'competition')),
  award_to     text not null default 'student' check (award_to in ('student', 'group')),
  award_method text not null default 'manual' check (award_method in ('manual', 'csv')),
  points       int not null check (points between 1 and 10000),
  class_id     int references classes,
  grade        smallint check (grade between 1 and 12),
  starts_at    timestamptz,
  ends_at      timestamptz,
  status       text not null default 'open' check (status in ('open', 'closed')),
  created_by   uuid not null references users,
  created_at   timestamptz not null default now(),
  check (class_id is null or grade is null),
  check (ends_at > starts_at),
  check (award_method = 'manual' or award_to = 'student')
);

create table products (
  id              int generated always as identity primary key,
  qr_code         text not null unique check (qr_code ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
  name            text not null check (length(btrim(name)) between 1 and 60),
  description     text not null default '' check (length(description) <= 500),
  cost            int not null check (cost between 1 and 100000),
  stock           int not null default 0 check (stock >= 0),
  listed          boolean not null default false,
  show_stock      boolean not null default true,
  per_day_limit   int check (per_day_limit > 0),
  total_limit     int check (total_limit > 0),
  available_from  timestamptz,
  available_until timestamptz,
  has_image       boolean not null default false,
  created_at      timestamptz not null default now(),
  check (available_until > available_from)
);

create table product_images (
  product_id int primary key references products on delete cascade,
  mime       text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  bytes      bytea not null check (length(bytes) <= 600000)
);

create sequence redemption_seq;

create table redemptions (
  id            bigint generated always as identity primary key,
  code          text not null unique,
  student_id    uuid not null references users,
  account_id    uuid not null references accounts,
  product_id    int not null references products,
  product_name  text not null,
  cost          int not null,
  status        text not null default 'pending'
                check (status in ('pending', 'completed', 'rejected', 'cancelled', 'refunded')),
  request_key   uuid not null,
  created_at    timestamptz not null default now(),
  decided_at    timestamptz,
  decided_by    uuid references users,
  decision_note text not null default '',
  unique (student_id, request_key)
);
create index redemptions_status_idx on redemptions (status, created_at desc);
create index redemptions_student_idx on redemptions (student_id, created_at desc);
create index redemptions_account_idx on redemptions (account_id, created_at desc);

create table point_ledger (
  id            bigint generated always as identity primary key,
  account_id    uuid not null references accounts,
  delta         int not null check (delta <> 0),
  balance_after int not null check (balance_after >= 0),
  kind          text not null check (kind in ('task', 'manual', 'adjust', 'redeem', 'return')),
  reason        text not null check (length(btrim(reason)) between 1 and 200),
  task_id       int references tasks,
  redemption_id bigint references redemptions,
  actor_id      uuid not null references users,
  request_key   uuid,
  created_at    timestamptz not null default now(),
  unique (request_key, account_id)
);
create index point_ledger_account_idx on point_ledger (account_id, id desc);
-- 同一任務對同一帳戶只核發一次；一筆兌換只扣一次、只退一次。
create unique index point_ledger_task_once on point_ledger (task_id, account_id) where kind = 'task';
create unique index point_ledger_redemption_once on point_ledger (redemption_id, kind) where redemption_id is not null;

create table stock_ledger (
  id            bigint generated always as identity primary key,
  product_id    int not null references products,
  delta         int not null check (delta <> 0),
  stock_after   int not null check (stock_after >= 0),
  kind          text not null check (kind in ('initial', 'restock', 'adjust', 'redeem', 'return')),
  reason        text not null check (length(btrim(reason)) between 1 and 200),
  redemption_id bigint references redemptions,
  actor_id      uuid not null references users,
  created_at    timestamptz not null default now()
);
create index stock_ledger_product_idx on stock_ledger (product_id, id desc);
create unique index stock_ledger_redemption_once on stock_ledger (redemption_id, kind) where redemption_id is not null;

create table settings (
  id                 boolean primary key default true check (id),
  daily_redeem_limit int default 2 check (daily_redeem_limit > 0)
);
insert into settings default values;

-- 帳本只能新增，連資料庫擁有者也不能直接改寫。
create function forbid_change() returns trigger language plpgsql as $$
begin
  raise exception '帳本紀錄不可修改或刪除' using errcode = 'SH001', detail = 'LEDGER_IMMUTABLE';
end $$;
create trigger point_ledger_immutable before update or delete on point_ledger
  for each row execute function forbid_change();
create trigger stock_ledger_immutable before update or delete on stock_ledger
  for each row execute function forbid_change();
create trigger point_ledger_no_truncate before truncate on point_ledger execute function forbid_change();
create trigger stock_ledger_no_truncate before truncate on stock_ledger execute function forbid_change();
