-- Execute no SQL Editor de um projeto Supabase dedicado à Symba.
create table if not exists public.symba_offers (
 source text not null, external_id text not null, title text not null,
 product_url text, affiliate_url text, image_url text,
 price numeric, price_max numeric, sales numeric, rating numeric,
 discount numeric, commission numeric, observed_at timestamptz not null,
 score integer, evidence_weight integer not null default 0,
 signals jsonb not null default '[]', trend_measured boolean not null default false,
 primary key(source,external_id)
);
create table if not exists public.symba_trends (
 source text not null, keyword text not null, rank integer not null,
 kind text not null, url text, observed_at timestamptz not null,
 primary key(source,keyword)
);
alter table public.symba_offers enable row level security;
alter table public.symba_trends enable row level security;
revoke all on public.symba_offers, public.symba_trends from anon, authenticated;
grant select,insert,update on public.symba_offers, public.symba_trends to service_role;
