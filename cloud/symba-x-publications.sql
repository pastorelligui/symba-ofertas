-- Registro de envios X; reserva antes da chamada externa para evitar duplicação.
create table if not exists public.symba_x_publications (
 external_id text primary key,
 status text not null check (status in ('uncertain','submitted')),
 remote_id text,
 created_at timestamptz not null default now()
);
alter table public.symba_x_publications enable row level security;
revoke all on public.symba_x_publications from anon, authenticated;
grant select, insert, update on public.symba_x_publications to service_role;
