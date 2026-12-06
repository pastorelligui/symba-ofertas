-- Before running: create Vault secret symba_github_dispatch_token.
-- Set repository variable SYMBA_EXTERNAL_CRON=true.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;
create schema if not exists symba_scheduler;
revoke all on schema symba_scheduler from public,anon,authenticated;
create table if not exists symba_scheduler.dispatch_log(
 request_id bigint primary key,
 workflow text not null,
 requested_at timestamptz not null default now()
);
revoke all on symba_scheduler.dispatch_log from public,anon,authenticated;
create or replace function symba_scheduler.dispatch(p_workflow text)
returns bigint language plpgsql security invoker set search_path=pg_catalog as $$
declare
 v_token text;
 v_id bigint;
begin
 if p_workflow not in ('symba-collect.yml','symba-publish.yml') or p_workflow is null then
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
-- Check secret presence without returning its value.
do $$ begin
 if not exists(select 1 from vault.decrypted_secrets where name='symba_github_dispatch_token' and length(decrypted_secret)>20) then
  raise exception 'Cadastre o token no Vault antes de executar';
 end if;
end $$;
select cron.schedule('symba-collect-github','17,47 * * * *',$job$select symba_scheduler.dispatch('symba-collect.yml');$job$);
select cron.schedule('symba-publish-github','7 * * * *',$job$select symba_scheduler.dispatch('symba-publish.yml');$job$);
commit;
-- Test collection only (execute separately):
-- select symba_scheduler.dispatch('symba-collect.yml');
-- Check dispatch HTTP status (response retained temporarily):
-- select d.workflow,d.requested_at,r.status_code,r.timed_out
-- from symba_scheduler.dispatch_log d left join net._http_response r on r.id=d.request_id
-- order by d.requested_at desc limit 20;
