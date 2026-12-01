-- Quota mutations are a server-only operation. Keep the RPC invoker-scoped
-- and grant execution only to the backend service role.
DO $migration$
DECLARE
  v_def text;
BEGIN
  SELECT pg_get_functiondef('public.record_snapfind_usage(uuid,text,integer,bigint)'::regprocedure)
    INTO v_def;

  IF position('SECURITY DEFINER' IN v_def) = 0 THEN
    RAISE EXCEPTION 'Expected record_snapfind_usage to be SECURITY DEFINER; migration aborted safely';
  END IF;

  v_def := replace(v_def, 'SECURITY DEFINER', 'SECURITY INVOKER');
  EXECUTE v_def;

  REVOKE EXECUTE ON FUNCTION public.record_snapfind_usage(uuid, text, integer, bigint)
    FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.record_snapfind_usage(uuid, text, integer, bigint)
    TO service_role;
END
$migration$;
