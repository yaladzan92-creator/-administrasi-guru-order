CREATE OR REPLACE FUNCTION public.create_customer_order(p_token text, p_form_data jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_token_id uuid;
  v_order_id uuid;
BEGIN
  IF p_token IS NULL
     OR length(p_token) > 100
     OR p_form_data IS NULL
     OR jsonb_typeof(p_form_data) <> 'object'
     OR length(p_form_data::text) > 20000
     OR nullif(trim(p_form_data->>'buyer_name'), '') IS NULL
     OR nullif(trim(p_form_data->>'buyer_email'), '') IS NULL
     OR nullif(trim(p_form_data->>'school_name'), '') IS NULL
     OR nullif(trim(p_form_data->>'teacher_name'), '') IS NULL
     OR nullif(trim(p_form_data->>'principal_name'), '') IS NULL
     OR nullif(trim(p_form_data->>'level'), '') IS NULL
     OR nullif(trim(p_form_data->>'grade'), '') IS NULL
     OR nullif(trim(p_form_data->>'subject'), '') IS NULL
     OR nullif(trim(p_form_data->>'academic_year'), '') IS NULL
     OR nullif(trim(p_form_data->>'semester'), '') IS NULL
  THEN
    RAISE EXCEPTION 'Data pesanan tidak lengkap';
  END IF;

  SELECT id INTO v_token_id
  FROM public.access_tokens
  WHERE token_hash = pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(trim(p_token), 'UTF8')
    ), 'hex'
  )
    AND status = 'unused'
    AND expires_at > now()
  FOR UPDATE;

  IF v_token_id IS NULL THEN
    RAISE EXCEPTION 'Token tidak valid atau sudah digunakan';
  END IF;

  INSERT INTO public.orders (
    token_id, customer_name, customer_email,
    customer_phone, form_data, status
  )
  VALUES (
    v_token_id,
    trim(p_form_data->>'buyer_name'),
    trim(p_form_data->>'buyer_email'),
    p_form_data->>'buyer_phone',
    p_form_data,
    'pending'
  )
  RETURNING id INTO v_order_id;

  UPDATE public.access_tokens
  SET status = 'used', used_at = now()
  WHERE id = v_token_id;

  RETURN v_order_id;
END;
$function$;
