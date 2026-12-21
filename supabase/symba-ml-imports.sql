-- Fase 1: ambiente de revisão isolado. Não escreve em symba_offers.
begin;
create table if not exists public.symba_ml_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table if not exists public.symba_ml_imports (
  id uuid primary key default gen_random_uuid(),
  affiliate_url text not null unique check (
    length(affiliate_url) <= 2048 and
    affiliate_url ~ '^https://(meli[.]la/[A-Za-z0-9_-]+([?][^[:space:]#]*)?|(www[.])?mercadolivre[.]com([.]br)?/sec/[A-Za-z0-9_-]+([?][^[:space:]#]*)?|(www[.]|produto[.])?mercadolivre[.]com[.]br/[^[:space:]#]+[?&]matt_(word|tool)=[^[:space:]#]+)$'
    and strpos(affiliate_url, chr(92))=0 and affiliate_url !~ '^https://(www[.]|produto[.])?mercadolivre[.]com[.]br/(social|afiliados)(/|[?]|$)'
    and (affiliate_url !~ '[?&]matt_(word|tool)=' or
      (affiliate_url ~ '[?&]matt_word=[^&#[:space:]]+' and affiliate_url ~ '[?&]matt_tool=[0-9]+(&|$)'))
  ),
  external_id text check (external_id ~ '^MLB[0-9]{6,14}$'),
  title text not null check (length(btrim(title)) between 3 and 240),
  price numeric(12,2) not null check (price > 0 and price <= 99999999.99),
  image_url text check (length(image_url) <= 2048 and image_url ~ '^https://([a-zA-Z0-9-]+[.])*mlstatic[.]com/[^[:space:]]+$'),
  channels text[] not null check (cardinality(channels) between 1 and 6 and channels <@ array['instagram','instagram_story','threads','whatsapp','facebook','vitrine']::text[]),
  official_confirmed boolean not null check (official_confirmed is true),
  checked_at timestamptz not null default now(),
  created_by uuid not null default auth.uid(),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  reviewed_at timestamptz,
  reviewed_by uuid,
  check ((status = 'pending' and reviewed_at is null and reviewed_by is null) or
         (status <> 'pending' and reviewed_at is not null and reviewed_by is not null))
);
create unique index if not exists symba_ml_imports_product_unique
  on public.symba_ml_imports (external_id) where external_id is not null;
alter table public.symba_ml_admins enable row level security;
alter table public.symba_ml_imports enable row level security;
revoke all on public.symba_ml_admins, public.symba_ml_imports from public, anon, authenticated;
grant select on public.symba_ml_admins, public.symba_ml_imports to authenticated;
grant insert (affiliate_url,external_id,title,price,image_url,channels,official_confirmed) on public.symba_ml_imports to authenticated;
grant update (status) on public.symba_ml_imports to authenticated;

drop policy if exists symba_ml_admin_self on public.symba_ml_admins;
create policy symba_ml_admin_self on public.symba_ml_admins for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists symba_ml_read on public.symba_ml_imports;
create policy symba_ml_read on public.symba_ml_imports for select to authenticated using (exists (select 1 from public.symba_ml_admins where user_id = (select auth.uid())));
drop policy if exists symba_ml_insert on public.symba_ml_imports;
create policy symba_ml_insert on public.symba_ml_imports for insert to authenticated with check (
  created_by = (select auth.uid()) and status = 'pending' and
  exists (select 1 from public.symba_ml_admins where user_id = (select auth.uid()))
);
drop policy if exists symba_ml_review on public.symba_ml_imports;
create policy symba_ml_review on public.symba_ml_imports for update to authenticated
  using (status = 'pending' and exists (select 1 from public.symba_ml_admins where user_id = (select auth.uid())))
  with check (status in ('approved','rejected') and exists (select 1 from public.symba_ml_admins where user_id = (select auth.uid())));

create or replace function public.symba_ml_review_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'pending' or new.status not in ('approved','rejected') then
    raise exception 'Revisão inválida';
  end if;
  if new.status = 'approved' and old.checked_at < now() - interval '24 hours' then
    raise exception 'Oferta desatualizada: confira o preço novamente';
  end if;
  new.reviewed_at := now();
  new.reviewed_by := auth.uid();
  return new;
end;
$$;
revoke all on function public.symba_ml_review_guard() from public, anon, authenticated;
drop trigger if exists symba_ml_review_guard on public.symba_ml_imports;
create trigger symba_ml_review_guard before update of status on public.symba_ml_imports
  for each row execute function public.symba_ml_review_guard();
commit;

-- Depois de criar UM usuário no Authentication > Users, cadastre seu UUID:
-- insert into public.symba_ml_admins (user_id) values ('UUID_DO_ADMIN'::uuid) on conflict do nothing;
