-- Fase 2: leitura de ofertas aprovadas. Não ativa nenhum envio nem altera agendas.
-- Execute somente após verificar que este é o mesmo projeto da Central e do pipeline.
begin;
grant select on public.symba_ml_imports to service_role;
create or replace function public.symba_ml_candidates(p_channel text)
returns table (
 id uuid, title text, affiliate_url text, image_url text, price numeric,
 channels text[], official_confirmed boolean, status text,
 checked_at timestamptz, reviewed_at timestamptz
)
language sql stable security invoker set search_path = '' as $$
 select m.id, m.title, m.affiliate_url, m.image_url, m.price,
        m.channels, m.official_confirmed, m.status, m.checked_at, m.reviewed_at
 from public.symba_ml_imports m
 where p_channel in ('threads','whatsapp')
   and m.status = 'approved' and m.official_confirmed
   and p_channel = any(m.channels)
   and m.checked_at >= now() - interval '24 hours' and m.checked_at <= now()
   and m.reviewed_at >= m.checked_at and m.reviewed_at <= now()
   and m.image_url is not null and length(m.affiliate_url) <= 230
   and case when p_channel = 'threads' then not exists (
     select 1 from public.symba_publications p
     where p.channel = 'threads' and p.source = 'mercadolivre' and p.external_id = m.id::text
   ) else not exists (
     select 1 from public.symba_whatsapp_deliveries w where w.offer_id = 'ml:' || m.id::text
   ) end
 order by m.reviewed_at desc, m.id asc limit 50;
$$;
revoke all on function public.symba_ml_candidates(text) from public, anon, authenticated;
grant execute on function public.symba_ml_candidates(text) to service_role;
notify pgrst, 'reload schema';
commit;

-- Teste sem publicação:
-- select id,title,price,checked_at from public.symba_ml_candidates('threads');
-- select id,title,price,checked_at from public.symba_ml_candidates('whatsapp');
