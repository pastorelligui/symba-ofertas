begin;
alter table public.symba_publications drop constraint if exists symba_publications_channel_check;
alter table public.symba_publications add constraint symba_publications_channel_check check(channel in ('instagram','threads','instagram_story','facebook','instagram_reel'));
create or replace function public.symba_reserve_reel(p_external_id text)
returns boolean language plpgsql set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtext('symba-publish-instagram_reel'));
 if (select count(*) from public.symba_publications where channel='instagram_reel'
 and (created_at at time zone 'America/Sao_Paulo')::date=(now() at time zone 'America/Sao_Paulo')::date)>=2 then return false; end if;
 if exists(select 1 from public.symba_publications where channel='instagram_reel' and date_trunc('hour',created_at)=date_trunc('hour',now())) then return false; end if;
 insert into public.symba_publications(channel,source,external_id) values('instagram_reel','shopee',p_external_id) on conflict do nothing;
 return found;
end; $$;
revoke all on function public.symba_reserve_reel(text) from public,anon,authenticated;
grant execute on function public.symba_reserve_reel(text) to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('symba-reels','symba-reels',true,15000000,array['video/mp4'])
on conflict(id) do nothing;
commit;
