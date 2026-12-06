begin;
create table if not exists public.symba_publications (
 channel text not null check(channel in ('instagram','threads')),
 source text not null, external_id text not null,
 created_at timestamptz not null default now(),
 status text not null default 'reserved' check(status in ('reserved','published','failed','uncertain')),
 remote_id text, primary key(channel,source,external_id)
);
alter table public.symba_publications enable row level security;
revoke all on public.symba_publications from public,anon,authenticated;
grant select,insert,update on public.symba_publications to service_role;
create or replace function public.symba_reserve_publication(p_channel text,p_source text,p_external_id text)
returns boolean language plpgsql set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtext('symba-publish-'||p_channel));
 if (select count(*) from public.symba_publications where channel=p_channel
 and (created_at at time zone 'America/Sao_Paulo')::date=(now() at time zone 'America/Sao_Paulo')::date)>=24 then return false; end if;
 if exists(select 1 from public.symba_publications where channel=p_channel and date_trunc('hour',created_at)=date_trunc('hour',now())) then return false; end if;
 insert into public.symba_publications(channel,source,external_id) values(p_channel,p_source,p_external_id) on conflict do nothing;
 return found;
end; $$;
revoke all on function public.symba_reserve_publication(text,text,text) from public,anon,authenticated;
grant execute on function public.symba_reserve_publication(text,text,text) to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('symba-publications','symba-publications',true,2097152,array['image/jpeg'])
on conflict(id) do nothing;
commit;
