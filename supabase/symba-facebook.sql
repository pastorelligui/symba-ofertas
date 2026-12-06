begin;
alter table public.symba_publications drop constraint if exists symba_publications_channel_check;
alter table public.symba_publications add constraint symba_publications_channel_check check(channel in ('instagram','threads','instagram_story','facebook'));
commit;
