begin;

alter table public.symba_whatsapp_deliveries
  add column if not exists scheduled_slot timestamptz;

create unique index if not exists symba_whatsapp_one_send_per_slot
  on public.symba_whatsapp_deliveries (scheduled_slot)
  where scheduled_slot is not null;

create or replace function symba_scheduler.dispatch_whatsapp()
returns bigint
language plpgsql
set search_path to 'pg_catalog'
as $function$
declare
  v_token text;
  v_id bigint;
  v_now timestamptz := date_trunc('minute', clock_timestamp());
  v_local timestamp := v_now at time zone 'America/Sao_Paulo';
  v_hour int := extract(hour from v_local);
  v_minute int := extract(minute from v_local);
  v_slot text := to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI":00Z"');
begin
  if v_hour < 6 or not (
    v_minute = 22 or (v_minute = 52 and (v_hour between 8 and 13 or v_hour between 16 and 21))
  ) then
    return null;
  end if;

  select decrypted_secret into strict v_token
  from vault.decrypted_secrets
  where name = 'symba_github_dispatch_token';

  if coalesce(length(v_token), 0) < 20 then
    raise exception 'Token do GitHub ausente';
  end if;

  select net.http_post(
    url := 'https://api.github.com/repos/pastorelligui/symba-ofertas/actions/workflows/symba-whatsapp.yml/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || v_token,
      'Accept', 'application/vnd.github+json',
      'Content-Type', 'application/json',
      'X-GitHub-Api-Version', '2026-03-10'
    ),
    body := jsonb_build_object(
      'ref', 'main',
      'inputs', jsonb_build_object('mode', 'AUTOMATICO', 'scheduled_slot', v_slot)
    ),
    timeout_milliseconds := 20000
  ) into v_id;

  insert into symba_scheduler.dispatch_log(request_id, workflow)
  values (v_id, 'symba-whatsapp.yml');

  return v_id;
end;
$function$;

revoke all on function symba_scheduler.dispatch_whatsapp()
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

-- Execute após CONFERIR_DESTINO confirmar o grupo no GitHub Actions.
select cron.schedule(
  'symba-whatsapp-github',
  '22,52 * * * *',
  'select symba_scheduler.dispatch_whatsapp();'
) as jobid;

commit;
