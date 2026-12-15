begin;

create table if not exists public.symba_whatsapp_session (
  id text primary key check (id = 'pilot'),
  encrypted_state text not null
);
create table if not exists public.symba_whatsapp_deliveries (
  offer_id text primary key,
  status text not null default 'reserved' check (status in ('reserved', 'submitted')),
  created_at timestamptz not null default now()
);

alter table public.symba_whatsapp_session enable row level security;
alter table public.symba_whatsapp_deliveries enable row level security;
revoke all on public.symba_whatsapp_session, public.symba_whatsapp_deliveries
  from public, anon, authenticated, service_role;
grant select, insert, update on public.symba_whatsapp_session to service_role;
grant select, insert, update on public.symba_whatsapp_deliveries to service_role;
notify pgrst, 'reload schema';

commit;
