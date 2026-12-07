begin;
create table if not exists public.symba_shopee_orders (
 order_key text primary key check(order_key ~ '^[a-f0-9]{64}$'),
 purchased_at timestamptz not null,
 status text not null check(status in ('UNPAID','PENDING','COMPLETED','CANCELLED')),
 quantity bigint not null check(quantity>=0),
 estimated_commission_cents bigint not null,
 products jsonb not null check(jsonb_typeof(products)='array'),
 synced_at timestamptz not null default now()
);
create index if not exists symba_shopee_orders_date on public.symba_shopee_orders(purchased_at);
create table if not exists public.symba_shopee_sales_sync (
 id boolean primary key default true check(id),
 range_start timestamptz not null,
 range_end timestamptz not null,
 synced_at timestamptz not null default now(),
 imported_orders bigint not null
);
alter table public.symba_shopee_orders enable row level security;
alter table public.symba_shopee_sales_sync enable row level security;
revoke all on public.symba_shopee_orders,public.symba_shopee_sales_sync from public,anon,authenticated;
grant select,insert,update on public.symba_shopee_orders,public.symba_shopee_sales_sync to service_role;
create or replace function public.symba_import_shopee_sales(p_rows jsonb,p_start timestamptz,p_end timestamptz)
returns void language plpgsql security invoker set search_path='' as $$
begin
 if p_start is null or p_end is null or p_start>=p_end or p_end-p_start>interval '91 days' or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'Importacao invalida'; end if;
 if exists(select 1 from jsonb_to_recordset(p_rows) as r(purchased_at timestamptz) where r.purchased_at is null or r.purchased_at<p_start or r.purchased_at>p_end) then raise exception 'Pedido fora do periodo'; end if;
 insert into public.symba_shopee_orders(order_key,purchased_at,status,quantity,estimated_commission_cents,products)
 select order_key,purchased_at,status,quantity,estimated_commission_cents,products
 from jsonb_to_recordset(p_rows) as r(order_key text,purchased_at timestamptz,status text,quantity bigint,estimated_commission_cents bigint,products jsonb)
 on conflict(order_key) do update set purchased_at=excluded.purchased_at,status=excluded.status,quantity=excluded.quantity,estimated_commission_cents=excluded.estimated_commission_cents,products=excluded.products,synced_at=now();
 insert into public.symba_shopee_sales_sync(id,range_start,range_end,synced_at,imported_orders)
 values(true,p_start,p_end,now(),jsonb_array_length(p_rows))
 on conflict(id) do update set range_start=excluded.range_start,range_end=excluded.range_end,synced_at=excluded.synced_at,imported_orders=excluded.imported_orders;
end;
$$;
revoke all on function public.symba_import_shopee_sales(jsonb,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.symba_import_shopee_sales(jsonb,timestamptz,timestamptz) to service_role;
create or replace function symba_analytics_private.shopee_report(p_days integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare today date := (now() at time zone 'America/Sao_Paulo')::date;
start_date date;
result jsonb;
begin
 if auth.uid() is null or not exists(select 1 from symba_analytics_private.admins where user_id=auth.uid()) then raise exception 'Acesso administrativo necessario' using errcode='42501'; end if;
 if p_days is null or p_days not in (7,30,90) then raise exception 'Periodo invalido'; end if;
 start_date:=today-(p_days-1);
 with orders as (
 select * from public.symba_shopee_orders where purchased_at >= (start_date::timestamp at time zone 'America/Sao_Paulo') and purchased_at < ((today+1)::timestamp at time zone 'America/Sao_Paulo')
 ), statuses as (
 select status,count(*) as orders,sum(quantity) as items,sum(estimated_commission_cents) as commission_cents from orders group by status
 ), products as (
 select i.item_id,max(i.title) as title,sum(i.qty) as items,sum(i.commission_cents) as commission_cents
 from orders o cross join lateral jsonb_to_recordset(o.products) as i(item_id text,title text,qty bigint,commission_cents bigint)
 where o.status in ('PENDING','COMPLETED') group by i.item_id order by commission_cents desc,i.item_id limit 20
 )
 select jsonb_build_object('sync',(select to_jsonb(s) from public.symba_shopee_sales_sync s where id=true),
 'statuses',coalesce((select jsonb_agg(to_jsonb(s) order by status) from statuses s),'[]'::jsonb),
 'products',coalesce((select jsonb_agg(to_jsonb(p) order by commission_cents desc,item_id) from products p),'[]'::jsonb),
 'start',start_date,'end',today) into result;
 return result;
end;
$$;
revoke all on function symba_analytics_private.shopee_report(integer) from public,anon,authenticated;
grant execute on function symba_analytics_private.shopee_report(integer) to authenticated;
create or replace function public.symba_shopee_report(p_days integer default 7)
returns jsonb language sql security invoker set search_path='' as $$
select symba_analytics_private.shopee_report(p_days);
$$;
revoke all on function public.symba_shopee_report(integer) from public,anon,authenticated;
grant execute on function public.symba_shopee_report(integer) to authenticated;
commit;
