begin;
create or replace function symba_scheduler.dispatch(p_workflow text)
returns bigint language plpgsql security invoker set search_path=pg_catalog as $$
declare
 v_token text;
 v_id bigint;
begin
 if p_workflow not in ('symba-collect.yml','symba-publish.yml','symba-reels.yml','symba-shopee-sales.yml') or p_workflow is null then
  raise exception 'Workflow invalido';
 end if;
 select decrypted_secret into strict v_token from vault.decrypted_secrets
 where name='symba_github_dispatch_token';
 if coalesce(length(v_token),0)<20 then raise exception 'Token ausente'; end if;
 select net.http_post(
   url := 'https://api.github.com/repos/pastorelligui/symba-ofertas/actions/workflows/'||p_workflow||'/dispatches',
   headers := jsonb_build_object('Authorization','Bearer '||v_token,'Accept','application/vnd.github+json','Content-Type','application/json','X-GitHub-Api-Version','2026-03-10'),
   body := jsonb_build_object('ref','main','inputs',jsonb_build_object('mode','AUTOMATICO')),
   timeout_milliseconds := 20000
 ) into v_id;
 insert into symba_scheduler.dispatch_log(request_id,workflow) values(v_id,p_workflow);
 return v_id;
end;
$$;
revoke all on function symba_scheduler.dispatch(text) from public,anon,authenticated;
select cron.schedule('symba-shopee-sales-github','32 16 * * *',$job$select symba_scheduler.dispatch('symba-shopee-sales.yml');$job$);
commit;
