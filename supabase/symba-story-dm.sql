begin;
create table if not exists public.symba_story_dm_log (
 request_key text primary key check(request_key ~ '^[a-f0-9]{64}$'),
 story_id text not null check(story_id ~ '^[0-9]+$'),
 status text not null check(status in ('reserved','sent','uncertain')),
 created_at timestamptz not null default now()
);
alter table public.symba_story_dm_log enable row level security;
revoke all on public.symba_story_dm_log from public,anon,authenticated;
grant select,insert,update,delete on public.symba_story_dm_log to service_role;
commit;
