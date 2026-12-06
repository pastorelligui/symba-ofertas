create table if not exists public.symba_ml_oauth (
 id integer primary key check (id=1),
 token_cipher text not null,
 updated_at timestamptz not null default now()
);
alter table public.symba_ml_oauth enable row level security;
revoke all on public.symba_ml_oauth from public, anon, authenticated;
grant select,insert,update on public.symba_ml_oauth to service_role;
