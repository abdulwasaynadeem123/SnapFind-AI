CREATE TABLE IF NOT EXISTS public.snapfind_rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  request_count integer NOT NULL,
  window_started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CONSTRAINT snapfind_rate_limit_positive_count CHECK (request_count > 0)
);

ALTER TABLE public.snapfind_rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.snapfind_rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.snapfind_rate_limit_buckets TO service_role;

CREATE OR REPLACE FUNCTION public.consume_snapfind_rate_limit(
  p_bucket_key text,
  p_max_requests integer,
  p_window_ms integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_count integer;
  v_expires timestamptz;
  v_retry_ms integer;
BEGIN
  IF p_bucket_key IS NULL OR length(p_bucket_key) < 16 OR length(p_bucket_key) > 128
     OR p_max_requests IS NULL OR p_max_requests < 1 OR p_max_requests > 10000
     OR p_window_ms IS NULL OR p_window_ms < 1000 OR p_window_ms > 86400000 THEN
    RAISE EXCEPTION 'Invalid rate-limit parameters' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.snapfind_rate_limit_buckets AS current_bucket
    (bucket_key, request_count, window_started_at, expires_at)
  VALUES
    (p_bucket_key, 1, v_now, v_now + (p_window_ms * interval '1 millisecond'))
  ON CONFLICT (bucket_key) DO UPDATE
    SET request_count = CASE WHEN current_bucket.expires_at <= v_now THEN 1 ELSE current_bucket.request_count + 1 END,
        window_started_at = CASE WHEN current_bucket.expires_at <= v_now THEN v_now ELSE current_bucket.window_started_at END,
        expires_at = CASE WHEN current_bucket.expires_at <= v_now THEN v_now + (p_window_ms * interval '1 millisecond') ELSE current_bucket.expires_at END
  RETURNING request_count, expires_at INTO v_count, v_expires;

  v_retry_ms := greatest(1, ceil(extract(epoch FROM (v_expires - v_now)) * 1000)::integer);

  IF random() < 0.01 THEN
    DELETE FROM public.snapfind_rate_limit_buckets WHERE expires_at <= v_now;
  END IF;

  RETURN jsonb_build_object(
    'allowed', v_count <= p_max_requests,
    'retry_after_ms', v_retry_ms,
    'remaining', greatest(0, p_max_requests - v_count)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_snapfind_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_snapfind_rate_limit(text, integer, integer) TO service_role;
