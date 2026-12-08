-- Execute no Supabase SQL Editor após o deploy do workflow.
begin;
create unique index if not exists symba_x_one_per_hour
on public.symba_x_publications (date_trunc('hour', created_at at time zone 'UTC'));
do $$
declare cmd text;
begin
 select command into strict cmd from cron.job where jobname='symba-publish-github';
 if position('symba-publish.yml' in cmd)=0 or position('AUTOMATICO' in cmd)=0 then
  raise exception 'Formato do cron original diferente do esperado; nenhuma alteração aplicada';
 end if;
 perform cron.schedule('symba-x-github','0 0,1,11-23 * * *',
  replace(cmd,'symba-publish.yml','symba-buffer-x.yml'));
end $$;
commit;
select jobid, jobname, schedule, active from cron.job where jobname='symba-x-github';
