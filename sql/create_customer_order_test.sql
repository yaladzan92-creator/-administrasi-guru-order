-- Run against staging after applying the migration. All fixtures roll back.
BEGIN;
DO $test$
DECLARE
  identity_data constant jsonb := '{
    "buyer_name":"RPC Test","buyer_email":"rpc-test@example.invalid",
    "school_name":"Test School","teacher_name":"Test Teacher",
    "principal_name":"Test Principal","level":"SD","academic_year":"2026/2027"
  }';
  test_case record;
  payload jsonb;
  test_token text;
  test_token_id uuid;
  order_id uuid;
BEGIN
  FOR test_case IN
    SELECT * FROM (VALUES
      ('single', '{"package_code":"ADM-SINGLE","grade":4,"subject":"Matematika"}', true),
      ('class', '{"package_code":"ADM-SD-CLASS","grade":4}', true),
      ('multi SD', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[1,2,3,4,5,6]}', true),
      ('multi SMP', '{"package_code":"ADM-SUBJECT-MULTI","level":"SMP","subject":"PJOK","grades":[7,9]}', true),
      ('multi SMA', '{"package_code":"ADM-SUBJECT-MULTI","level":"SMA","subject":"Biologi","grades":[11,12]}', true),
      ('legacy', '{"package_code":"SD-PJOK-1-6","grade":"1-6","subject":"PJOK","semester":"both"}', true),
      ('legacy no SKU', '{"grade":"1-6","subject":"PJOK","semester":"both"}', true),
      ('legacy missing semester', '{"grade":"1-6","subject":"PJOK"}', false),
      ('legacy missing grade', '{"subject":"PJOK","semester":"both"}', false),
      ('legacy missing subject', '{"grade":"1-6","semester":"both"}', false),
      ('single missing grade', '{"package_code":"ADM-SINGLE","subject":"PJOK"}', false),
      ('single missing subject', '{"package_code":"ADM-SINGLE","grade":4}', false),
      ('class wrong level', '{"package_code":"ADM-SD-CLASS","level":"SMP","grade":7}', false),
      ('class missing grade', '{"package_code":"ADM-SD-CLASS"}', false),
      ('multi missing subject', '{"package_code":"ADM-SUBJECT-MULTI","grades":[3,4]}', false),
      ('multi missing grades', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK"}', false),
      ('multi non-array', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":4}', false),
      ('multi too short', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[4]}', false),
      ('multi too long', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[1,2,3,4,5,6,7]}', false),
      ('multi duplicate', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[4,4.0]}', false),
      ('multi mixed levels', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[4,7]}', false),
      ('multi unsupported level', '{"package_code":"ADM-SUBJECT-MULTI","level":"SMK","subject":"PJOK","grades":[10,11]}', false),
      ('multi fractional', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[4,4.5]}', false),
      ('multi string', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[4,"5"]}', false),
      ('multi null', '{"package_code":"ADM-SUBJECT-MULTI","subject":"PJOK","grades":[4,null]}', false),
      ('missing identity', '{"package_code":"ADM-SINGLE","grade":4,"subject":"PJOK","buyer_email":null}', false)
    ) AS cases(name, fields, accepted)
  LOOP
    payload := identity_data || test_case.fields::jsonb;
    test_token := 'AG-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 24));
    INSERT INTO public.access_tokens (token_hash, status, expires_at)
    VALUES (encode(sha256(convert_to(test_token, 'UTF8')), 'hex'), 'unused', now() + interval '1 hour')
    RETURNING id INTO test_token_id;

    IF test_case.accepted THEN
      order_id := public.create_customer_order(test_token, payload);
      IF NOT EXISTS (
        SELECT 1 FROM public.orders
        WHERE id = order_id AND token_id = test_token_id AND status = 'pending' AND form_data = payload
      ) OR NOT EXISTS (
        SELECT 1 FROM public.access_tokens WHERE id = test_token_id AND status = 'used' AND used_at IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'Order or token state mismatch: %', test_case.name;
      END IF;

      BEGIN
        PERFORM public.create_customer_order(test_token, payload);
        RAISE EXCEPTION 'Token was accepted twice: %', test_case.name;
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Token tidak valid atau sudah digunakan' THEN RAISE; END IF;
      END;
    ELSE
      BEGIN
        PERFORM public.create_customer_order(test_token, payload);
        RAISE EXCEPTION 'Invalid payload accepted: %', test_case.name;
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Data pesanan tidak lengkap' THEN RAISE; END IF;
      END;

      IF EXISTS (SELECT 1 FROM public.orders WHERE token_id = test_token_id)
         OR NOT EXISTS (SELECT 1 FROM public.access_tokens WHERE id = test_token_id AND status = 'unused') THEN
        RAISE EXCEPTION 'Invalid payload changed order or token state: %', test_case.name;
      END IF;
      UPDATE public.access_tokens SET expires_at = now() - interval '1 minute' WHERE id = test_token_id;
      BEGIN
        PERFORM public.create_customer_order(test_token, identity_data ||
          '{"package_code":"ADM-SINGLE","grade":4,"subject":"PJOK"}'::jsonb);
        RAISE EXCEPTION 'Expired token was accepted';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM <> 'Token tidak valid atau sudah digunakan' THEN RAISE; END IF;
      END;
    END IF;
  END LOOP;
END;
$test$;
ROLLBACK;
