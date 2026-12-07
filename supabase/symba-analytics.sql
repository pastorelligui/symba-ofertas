begin;
create schema if not exists symba_analytics_private;
revoke all on schema symba_analytics_private from public, anon, authenticated;
grant usage on schema symba_analytics_private to authenticated;
create table if not exists symba_analytics_private.admins (
 user_id uuid primary key references auth.users(id) on delete cascade
);
alter table symba_analytics_private.admins enable row level security;
revoke all on symba_analytics_private.admins from public, anon, authenticated;
create or replace function symba_analytics_private.report(p_days integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare today date := (now() at time zone 'America/Sao_Paulo')::date;
start_day date;
result jsonb;
begin
 if auth.uid() is null or not exists(select 1 from symba_analytics_private.admins a where a.user_id=auth.uid()) then
   raise exception 'Acesso administrativo necessario' using errcode='42501';
 end if;
 if p_days is null or p_days not in (7,30,90) then raise exception 'Periodo invalido'; end if;
 start_day := today - (p_days - 1);
 with clicks as (
   select * from public.symba_vitrine_clicks where day between start_day and today
 ), products as (
   select c.source,c.external_id,coalesce(max(o.title),'Produto '||c.external_id) title,sum(c.clicks) clicks
   from clicks c left join public.symba_offers o on o.source=c.source and o.external_id=c.external_id
   group by c.source,c.external_id order by clicks desc,c.external_id limit 20
 ), channels as (
   select channel,sum(clicks) clicks from clicks group by channel order by clicks desc,channel
 ), days as (
   select d.report_date::date AS "day",coalesce(sum(c.clicks),0) AS clicks
   from generate_series(start_day::timestamp,today::timestamp,interval '1 day') d(report_date)
   left join clicks c on c.day=d.report_date::date group by d.report_date order by d.report_date
 ), publications as (
   select channel,status,count(*) total from public.symba_publications
   where created_at >= (start_day::timestamp at time zone 'America/Sao_Paulo')
   and created_at < ((today+1)::timestamp at time zone 'America/Sao_Paulo')
   group by channel,status
 )
 select jsonb_build_object(
   'start',start_day,'end',today,
   'total_clicks',coalesce((select sum(clicks) from clicks),0),
   'clicked_products',(select count(distinct (source,external_id)) from clicks),
   'active_offers',(select count(*) from public.symba_vitrine),
   'channels',coalesce((select jsonb_agg(to_jsonb(channels) order by clicks desc,channel) from channels),'[]'::jsonb),
   'days',coalesce((select jsonb_agg(to_jsonb(days) order by "day") from days),'[]'::jsonb),
   'products',coalesce((select jsonb_agg(to_jsonb(products) order by clicks desc,external_id) from products),'[]'::jsonb),
   'publications',coalesce((select jsonb_agg(to_jsonb(publications) order by channel,status) from publications),'[]'::jsonb)
 ) into result;
 return result;
end;
$$;
revoke all on function symba_analytics_private.report(integer) from public,anon,authenticated;
grant execute on function symba_analytics_private.report(integer) to authenticated;
create or replace function public.symba_analytics_report(p_days integer default 7)
returns jsonb language sql security invoker set search_path='' as $$
select symba_analytics_private.report(p_days);
$$;
revoke all on function public.symba_analytics_report(integer) from public,anon,authenticated;
grant execute on function public.symba_analytics_report(integer) to authenticated;
commit;
