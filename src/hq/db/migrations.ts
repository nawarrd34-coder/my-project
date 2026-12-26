/**
 * Ordered, append-only migrations. Never edit one that has shipped: add a new entry.
 *
 * Everything lives in the private `hq` schema. On Supabase that schema is not exposed through the
 * public REST API, and row level security is switched on with no policies as a second lock, so only
 * the server's own connection can read these tables. Since 006 the server gives that connection up for
 * the role `hq_company` while it works for a company, and the policies there show it that company only.
 *
 * `workspace` on every business row names the company and whether it is live or demo data (src/hq/workspace.ts).
 *
 * A new table needs: row level security on, a grant to `hq_company`, and a policy. tests/companies.test.ts fails without.
 */
export const MIGRATIONS: { id: string; sql: string }[] = [
  {
    id: '001_core',
    sql: `
create table hq.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  name text not null,
  role text not null,
  password_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table hq.sessions (
  token_hash text primary key,
  user_id uuid not null references hq.users(id) on delete cascade,
  workspace text not null default 'live' check (workspace in ('live','demo')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create table hq.settings (
  workspace text not null, key text not null, value jsonb not null,
  updated_at timestamptz not null default now(), primary key (workspace, key)
);
create table hq.employees (
  workspace text not null, id text not null, name text not null, role text not null,
  user_id uuid references hq.users(id) on delete set null,
  primary key (workspace, id)
);
create table hq.integrations (
  workspace text not null, provider text not null,
  status text not null default 'not_configured',
  credentials_enc text, tokens_enc text,
  scopes text not null default '',
  account jsonb not null default '{}', cursor jsonb not null default '{}',
  connected_at timestamptz, token_expires_at timestamptz,
  last_sync_at timestamptz, last_event_at timestamptz,
  last_error text, last_error_at timestamptz,
  primary key (workspace, provider)
);
create table hq.webhook_events (
  id uuid primary key default gen_random_uuid(),
  workspace text not null, provider text not null, dedupe_key text not null,
  type text not null, payload jsonb not null,
  status text not null default 'received', attempts int not null default 0,
  error text, received_at timestamptz not null default now(),
  processed_at timestamptz, next_attempt_at timestamptz not null default now(),
  unique (workspace, provider, dedupe_key)
);
create index on hq.webhook_events (status, next_attempt_at);
create table hq.orders (
  workspace text not null, id text not null, reference text not null,
  status_slug text not null, status_name text not null, stage text not null,
  total numeric(14,2) not null default 0, currency text not null default 'SAR',
  customer_name text, customer_phone text, city text,
  items jsonb not null default '[]', shipping_status text, payment_method text,
  created_at timestamptz not null, status_since timestamptz not null,
  synced_at timestamptz not null default now(), primary key (workspace, id)
);
create index on hq.orders (workspace, created_at desc);
create index on hq.orders (workspace, stage);
create table hq.products (
  workspace text not null, id text not null, name text not null, sku text,
  price numeric(14,2), currency text default 'SAR', quantity int, unlimited boolean not null default false,
  status text, sold int, image text, url text,
  synced_at timestamptz not null default now(), primary key (workspace, id)
);
create table hq.conversations (
  workspace text not null, id text not null, customer_name text, customer_phone text,
  status text not null default 'open' check (status in ('open','in_progress','closed')),
  escalated boolean not null default false, assigned_to text,
  last_in_at timestamptz, last_out_at timestamptz, waiting_since timestamptz,
  preview text, created_at timestamptz not null default now(), closed_at timestamptz,
  primary key (workspace, id)
);
create table hq.messages (
  workspace text not null, id text not null, conversation_id text not null,
  direction text not null check (direction in ('in','out')), type text not null default 'text',
  body text, status text, sent_by text, at timestamptz not null,
  primary key (workspace, id)
);
create index on hq.messages (workspace, conversation_id, at);
create index on hq.messages (workspace, at);
-- One row per customer "turn": from the first unanswered message to our next reply.
create table hq.response_turns (
  id uuid primary key default gen_random_uuid(), workspace text not null,
  conversation_id text not null, started_at timestamptz not null,
  answered_at timestamptz, answered_by text
);
create index on hq.response_turns (workspace, started_at);
create unique index on hq.response_turns (workspace, conversation_id) where answered_at is null;
create table hq.social_videos (
  workspace text not null, id text not null, title text, url text, cover text,
  created_at timestamptz not null, views bigint not null default 0, likes bigint not null default 0,
  comments bigint not null default 0, shares bigint not null default 0,
  synced_at timestamptz not null default now(), primary key (workspace, id)
);
create table hq.social_snapshots (
  workspace text not null, day date not null, followers bigint, likes bigint, videos int, views bigint,
  primary key (workspace, day)
);
create table hq.expenses (
  id uuid primary key default gen_random_uuid(), workspace text not null,
  category text not null, amount numeric(14,2) not null check (amount > 0),
  note text, spent_on date not null, created_by text, created_at timestamptz not null default now()
);
create table hq.tasks (
  id uuid primary key default gen_random_uuid(), number int generated always as identity,
  workspace text not null, title text not null, description text not null default '',
  department text not null, assignee text, priority text not null default 'normal',
  status text not null default 'detected', source text not null default 'manual',
  rule text, dedupe_key text, entity_type text, entity_id text,
  approval jsonb, due_at timestamptz, evidence text, created_by text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  started_at timestamptz, completed_at timestamptz,
  unique (workspace, dedupe_key)
);
create index on hq.tasks (workspace, status);
create table hq.task_events (
  id bigint generated always as identity primary key, task_id uuid not null references hq.tasks(id) on delete cascade,
  actor text not null, action text not null, from_status text, to_status text, note text,
  at timestamptz not null default now()
);
create index on hq.task_events (task_id, at);
create table hq.agent_runs (
  id uuid primary key default gen_random_uuid(), workspace text not null, employee_id text not null,
  kind text not null, status text not null default 'running', summary text, task_id uuid,
  started_at timestamptz not null default now(), finished_at timestamptz
);
create index on hq.agent_runs (workspace, employee_id, started_at desc);
create table hq.reports (
  id uuid primary key default gen_random_uuid(), workspace text not null, kind text not null,
  period_start timestamptz not null, period_end timestamptz not null, data jsonb not null,
  narrative text, narrative_source text, created_at timestamptz not null default now(),
  unique (workspace, kind, period_start)
);
create table hq.meetings (
  id uuid primary key default gen_random_uuid(), workspace text not null, kind text not null,
  status text not null default 'running', report_id uuid, started_by text,
  started_at timestamptz not null default now(), ended_at timestamptz
);
create table hq.site_checks (
  id bigint generated always as identity primary key, workspace text not null, url text not null,
  ok boolean not null, status int, ms int, error text, at timestamptz not null default now()
);
create index on hq.site_checks (workspace, at desc);
create table hq.audit_log (
  id bigint generated always as identity primary key, workspace text not null, actor text not null,
  action text not null, target text, detail jsonb not null default '{}', at timestamptz not null default now()
);
create table hq.realtime (
  id bigint generated always as identity primary key, workspace text not null, topic text not null,
  at timestamptz not null default now()
);
create table hq.leases (name text primary key, until timestamptz not null);
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'hq' loop
    execute format('alter table hq.%I enable row level security', t.tablename);
  end loop;
end $$;
`,
  },
  {
    id: '002_support_centre',
    sql: `
-- WhatsApp may identify a customer by a business-scoped user ID instead of, or next to, a phone number.
alter table hq.conversations add column user_id text, add column username text;
create index on hq.conversations (workspace, user_id);
create index on hq.conversations (workspace, customer_phone);
-- historic: imported from before the connection. Shown in the thread, never timed or turned into a task.
alter table hq.messages add column error text, add column historic boolean not null default false;
create table hq.media (
  workspace text not null, message_id text not null, media_id text not null, mime text, filename text, voice boolean not null default false,
  state text not null default 'pending' check (state in ('pending','saved','too_large','expired')),
  attempts int not null default 0, next_attempt_at timestamptz not null default now(), error text,
  size int, bytes bytea, created_at timestamptz not null default now(), primary key (workspace, message_id)
);
create index on hq.media (state, next_attempt_at);
-- event_at: when the store said it, so a late or repeated webhook can't undo a newer change.
alter table hq.orders add column event_at timestamptz, add column refunded numeric(14,2) not null default 0;
create table hq.login_attempts (key text not null, at timestamptz not null default now());
create index on hq.login_attempts (key, at);
alter table hq.media enable row level security;
alter table hq.login_attempts enable row level security;
`,
  },
  {
    id: '003_phone_app_contacts',
    sql: `
-- Address book of the WhatsApp Business phone app, sent by Meta when a number is used in both places. Only gives names to conversations.
create table hq.contacts (workspace text not null, id text not null, phone text, user_id text, name text not null, primary key (workspace, id));
create index on hq.contacts (workspace, phone);
create index on hq.contacts (workspace, user_id);
alter table hq.contacts enable row level security;
`,
  },
  {
    id: '004_one_running_meeting',
    sql: `
update hq.meetings m set status = 'done', ended_at = now() where status = 'running' and exists (select 1 from hq.meetings n where n.workspace = m.workspace and n.status = 'running' and (n.started_at, n.id) > (m.started_at, m.id));
create unique index meetings_one_running on hq.meetings (workspace) where status = 'running';
`,
  },
  {
    id: '005_digital_orders',
    sql: `
-- Digital products are never shipped. "Completed" in Salla means paid for and delivered to the customer.
update hq.orders set stage = 'completed' where stage in ('ready', 'shipped');
alter table hq.orders
  add column notes text,                  -- what the customer or the store wrote on the order
  add column paid numeric(14,2),          -- money received, as Salla states it. Empty: Salla has not said.
  add column admin_url text,
  add column started_at timestamptz, add column completed_at timestamptz, -- empty when nothing tells us
  add column detail_slug text,             -- the status for which the order's details and history were read
  add column money_changed_at timestamptz; -- cancelled or refunded after we first saw it: written reports that count it are out of date
-- Our own record of the work. Salla does not know about it.
create table hq.order_work (
  workspace text not null, order_id text not null, assignee text, assignee_user uuid references hq.users(id) on delete set null,
  progress int not null default 0 check (progress between 0 and 100), due_at timestamptz, updated_by text, updated_at timestamptz not null default now(),
  primary key (workspace, order_id), foreign key (workspace, order_id) references hq.orders (workspace, id) on delete cascade
);
create index on hq.order_work (assignee_user);
create table hq.order_notes (
  id bigint generated always as identity primary key, workspace text not null, order_id text not null, author text not null, body text not null, at timestamptz not null default now(),
  foreign key (workspace, order_id) references hq.orders (workspace, id) on delete cascade
);
create index on hq.order_notes (workspace, order_id, at);
alter table hq.tasks add column for_user uuid references hq.users(id) on delete set null;
create index on hq.tasks (for_user);
-- Nobody on our team has opened or answered it yet. Everything received before this column existed counts as read.
alter table hq.messages add column unread boolean not null default false;
create index on hq.messages (workspace, conversation_id) where unread;
alter table hq.order_work enable row level security;
alter table hq.order_notes enable row level security;
-- Payments were not stored before: read the store's history again.
update hq.integrations set cursor = '{}' where provider = 'salla';
`,
  },
  {
    id: '006_companies',
    sql: `
create table hq.companies (
  id text primary key check (id ~ '^[a-z0-9]{3,40}$'), name text not null, name_ar text, about text not null default '',
  accent text not null default 'violet', logo bytea, logo_mime text, logo_at timestamptz,
  active boolean not null default true, created_at timestamptz not null default now()
);
-- Everything stored until now belongs to the first company.
insert into hq.companies (id, name, name_ar, about) values ('first', 'YouthStudio', 'يوث ستوديو', 'A company in Riyadh that sells digital products: an order is reviewed, carried out and completed, and nothing is shipped.');
alter table hq.users add column company_id text not null default 'first' references hq.companies(id);
alter table hq.users alter column company_id drop default; -- from here on, forgetting the company is an error and never access to the first one
create index on hq.users (company_id);
alter table hq.sessions drop constraint sessions_workspace_check, alter column workspace drop default,
  add constraint sessions_workspace_check check (workspace ~ '^([a-z0-9]{3,40}:)?(live|demo)$');

-- The role the server works as while it serves one company. It owns nothing, can't sign in, and is held to the policies below.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'hq_company') then
    begin create role hq_company nologin; exception when duplicate_object or unique_violation then null; end; -- another database on this server just did
  end if;
  if not pg_has_role(current_user, 'hq_company', 'usage') or not (select rolsuper from pg_roles where rolname = current_user) then execute format('grant hq_company to %I', current_user); end if;
exception when insufficient_privilege then
  raise exception 'The database user % can not create the role hq_company, which keeps companies apart. Connect as a user with CREATEROLE, or have the role created and granted to it.', current_user;
end $$;
grant usage on schema hq to hq_company;
do $$ declare t record; mine text := '(workspace in (current_setting(''hq.live'', true), current_setting(''hq.demo'', true)))'; begin
  for t in select table_name from information_schema.columns where table_schema = 'hq' and column_name = 'workspace' loop
    execute format('grant select, insert, update, delete on hq.%I to hq_company', t.table_name);
    execute format('create policy own_company on hq.%I to hq_company using %s with check %s', t.table_name, mine, mine);
  end loop;
end $$;
grant select, insert on hq.task_events to hq_company;
create policy own_company on hq.task_events to hq_company using (exists (select 1 from hq.tasks t where t.id = task_id)) with check (exists (select 1 from hq.tasks t where t.id = task_id));
grant select, insert, update on hq.users to hq_company;
create policy own_company on hq.users to hq_company using (company_id = current_setting('hq.company', true)) with check (company_id = current_setting('hq.company', true));
alter table hq.companies enable row level security;
grant select, update (name, name_ar, about, accent, logo, logo_mime, logo_at) on hq.companies to hq_company;
create policy own_company on hq.companies to hq_company using (id = current_setting('hq.company', true)) with check (id = current_setting('hq.company', true));
-- Locks and sign-in counters are the server's own. No company can read them.
create policy server_only on hq.leases to hq_company using (false);
create policy server_only on hq.login_attempts to hq_company using (false);
`,
  },
  {
    id: '007_notifications',
    sql: `
-- Points at the task or report it is about; what it says is read from there.
create table hq.notifications (
  id uuid primary key default gen_random_uuid(), workspace text not null, kind text not null,
  task_id uuid references hq.tasks(id) on delete cascade, report_id uuid references hq.reports(id) on delete cascade, title text,
  at timestamptz not null default now(), unique (workspace, task_id, kind), unique (workspace, report_id), check (num_nonnulls(task_id, report_id) = 1)
);
create index on hq.notifications (workspace, at desc);
create table hq.notification_reads (
  workspace text not null, user_id uuid not null references hq.users(id) on delete cascade, notification_id uuid not null references hq.notifications(id) on delete cascade,
  primary key (workspace, user_id, notification_id)
);
create index on hq.notification_reads (notification_id);
create table hq.notification_prefs (
  workspace text not null, user_id uuid not null references hq.users(id) on delete cascade, prefs jsonb not null, primary key (workspace, user_id)
);
do $$ declare t text; mine text := '(workspace in (current_setting(''hq.live'', true), current_setting(''hq.demo'', true)))'; begin
  foreach t in array array['notifications','notification_reads','notification_prefs'] loop
    execute format('alter table hq.%I enable row level security', t);
    execute format('grant select, insert, update, delete on hq.%I to hq_company', t);
    execute format('create policy own_company on hq.%I to hq_company using %s with check %s', t, mine, mine);
  end loop;
end $$;
`,
  },
  {
    id: '008_push',
    sql: `
-- Whether closed devices were told. What was there before this counts as told.
alter table hq.notifications add column pushed_at timestamptz;
update hq.notifications set pushed_at = now();
-- A device belongs to a sign-in and goes with it.
create table hq.push_devices (
  workspace text not null, endpoint_hash text not null, session_hash text not null references hq.sessions(token_hash) on delete cascade,
  user_id uuid not null references hq.users(id) on delete cascade, subscription_enc text not null,
  added_at timestamptz not null default now(), last_ok_at timestamptz, failures int not null default 0, primary key (workspace, endpoint_hash)
);
create index on hq.push_devices (session_hash);
create index on hq.push_devices (user_id);
alter table hq.push_devices enable row level security;
grant select, insert, update, delete on hq.push_devices to hq_company;
create policy own_company on hq.push_devices to hq_company
  using (workspace in (current_setting('hq.live', true), current_setting('hq.demo', true))) with check (workspace in (current_setting('hq.live', true), current_setting('hq.demo', true)));
`,
  },
];
