begin;
-- Only these fresh, validated catalog fields are public. Raw offers remain private.
create or replace view public.symba_vitrine as
select source, external_id, left(title,240) as title, affiliate_url, image_url,
       price, price_max, sales, rating, discount, observed_at, score
from public.symba_offers
where source='shopee' and price > 0 and sales > 0
  and score is not null and observed_at >= now()-interval '24 hours'
  and observed_at <= now()+interval '1 minute'
  and affiliate_url ~ '^https://s[.]shopee[.]com[.]br/[^[:space:]]+$'
  and image_url ~ '^https://([a-zA-Z0-9-]+[.])*(susercontent[.]com|shopee[.]com[.]br|shopeemobile[.]com)/'
  and length(external_id) between 1 and 100
  and btrim(title) <> '';
revoke all on public.symba_vitrine from public, anon, authenticated;
grant select on public.symba_vitrine to anon, authenticated;
create table if not exists public.symba_vitrine_clicks (
  day date not null, source text not null, external_id text not null,
  channel text not null check (channel in ('instagram','threads','facebook','whatsapp','direct','other')),
  clicks integer not null default 1 check(clicks between 1 and 100000),
  primary key(day,source,external_id,channel)
);
alter table public.symba_vitrine_clicks enable row level security;
revoke all on public.symba_vitrine_clicks from public, anon, authenticated;
grant select on public.symba_vitrine_clicks to service_role;
create schema if not exists symba_vitrine_private;
revoke all on schema symba_vitrine_private from public, anon, authenticated;
grant usage on schema symba_vitrine_private to anon, authenticated;
create or replace function symba_vitrine_private.count_click(p_source text,p_id text,p_channel text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_source is distinct from 'shopee' or p_id is null or length(p_id)>100
     or p_channel is null or p_channel not in ('instagram','threads','facebook','whatsapp','direct','other')
     or not exists(select 1 from public.symba_vitrine v where v.source=p_source and v.external_id=p_id)
  then return; end if;
  insert into public.symba_vitrine_clicks(day,source,external_id,channel)
  values ((now() at time zone 'America/Sao_Paulo')::date,p_source,p_id,p_channel)
  on conflict(day,source,external_id,channel) do update
  set clicks=public.symba_vitrine_clicks.clicks+1
  where public.symba_vitrine_clicks.clicks<100000;
end;
$$;
revoke all on function symba_vitrine_private.count_click(text,text,text) from public, anon, authenticated;
grant execute on function symba_vitrine_private.count_click(text,text,text) to anon, authenticated;
create or replace function public.symba_vitrine_click(p_source text,p_id text,p_channel text)
returns void language sql security invoker set search_path='' as $$
select symba_vitrine_private.count_click(p_source,p_id,p_channel);
$$;
revoke all on function public.symba_vitrine_click(text,text,text) from public, anon, authenticated;
grant execute on function public.symba_vitrine_click(text,text,text) to anon, authenticated;
commit;
