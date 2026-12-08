BEGIN;
CREATE TABLE IF NOT EXISTS public.symba_tiktok_drafts (
 external_id text PRIMARY KEY,
 status text NOT NULL CHECK (status IN ('uncertain','draft')),
 remote_id text,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.symba_tiktok_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.symba_tiktok_drafts FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.symba_tiktok_drafts TO service_role;
CREATE UNIQUE INDEX IF NOT EXISTS symba_tiktok_one_per_hour
ON public.symba_tiktok_drafts (date_trunc('hour', created_at AT TIME ZONE 'UTC'));
DO $$
DECLARE def text;
BEGIN
 SELECT pg_get_functiondef('symba_scheduler.dispatch(text)'::regprocedure) INTO def;
 IF strpos(def, '''symba-buffer-tiktok.yml''') = 0 THEN
   IF strpos(def, '''symba-buffer-x.yml''') = 0 THEN
     RAISE EXCEPTION 'Workflow X não localizado na lista; nenhuma alteração aplicada';
   END IF;
   EXECUTE replace(def, '''symba-buffer-x.yml''', '''symba-buffer-x.yml'', ''symba-buffer-tiktok.yml''');
 END IF;
END $$;
SELECT cron.schedule('symba-tiktok-github', '12 15,23 * * *',
 $$SELECT symba_scheduler.dispatch('symba-buffer-tiktok.yml');$$);
COMMIT;
SELECT jobid, jobname, schedule, active FROM cron.job ORDER BY jobid;
