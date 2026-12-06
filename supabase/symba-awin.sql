-- Executar depois de symba-init.sql; seguro para repetir.
alter table public.symba_offers add column if not exists offer_metadata jsonb;
