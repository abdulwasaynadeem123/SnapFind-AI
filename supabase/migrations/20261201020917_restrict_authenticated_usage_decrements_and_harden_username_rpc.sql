-- Prevent authenticated clients from decrementing their own authoritative
-- screenshot usage ledger through the public RPC. Trusted server-role calls
-- remain available for administrative cleanup workflows.
DO $migration$
DECLARE
  v_usage_def text;
  v_username_def text;
  v_old text := $old$IF p_action NOT IN ('ai_scan', 'index_screenshot', 'delete_screenshot', 'cloud_sync', 'analyze_screenshot') THEN
    RAISE EXCEPTION 'Unsupported usage action';
  END IF;$old$;
  v_new text := $new$IF p_action NOT IN ('ai_scan', 'index_screenshot', 'delete_screenshot', 'cloud_sync', 'analyze_screenshot') THEN
    RAISE EXCEPTION 'Unsupported usage action';
  END IF;

  IF p_action = 'delete_screenshot' AND auth.role() <> 'service_role' THEN
    RAISE EXCEPTION 'Only trusted server operations may decrement usage' USING ERRCODE = '42501';
  END IF;$new$;
BEGIN
  SELECT pg_get_functiondef('public.record_snapfind_usage(uuid,text,integer,bigint)'::regprocedure)
    INTO v_usage_def;
  IF position(v_old IN v_usage_def) = 0 THEN
    RAISE EXCEPTION 'Expected usage function body not found; migration aborted safely';
  END IF;
  v_usage_def := replace(v_usage_def, v_old, v_new);
  EXECUTE v_usage_def;

  SELECT pg_get_functiondef('public.set_my_username(text)'::regprocedure)
    INTO v_username_def;
  IF position('SECURITY DEFINER' IN v_username_def) = 0 THEN
    RAISE EXCEPTION 'Expected username function security mode not found; migration aborted safely';
  END IF;
  v_username_def := replace(v_username_def, 'SECURITY DEFINER', 'SECURITY INVOKER');
  EXECUTE v_username_def;
END
$migration$;
