-- ============================================================================
-- JEKIY — STAGING READ-ONLY AUDIT SQL (Migration 014 Readiness)
-- ============================================================================
-- SIFAT: 100% READ-ONLY (hanya query SELECT). Tidak mengubah data atau schema.
-- PERINGATAN: Jalankan terlebih dahulu di STAGING. Jangan jalankan DDL/DML apa
-- pun pada produksi sebelum seluruh checklist staging dinyatakan lulus.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Cek seluruh overload fungsi kritis via pg_proc
--    Kriteria lulus:
--    - driver_verify_regular_address: tepat 1 overload (9 parameter)
--    - apply_verified_regular_order_address_from_backend: tepat 1 overload (16 parameter)
--    - create_regular_order_atomic: tepat 1 overload (12 parameter)
--    - review_regular_order_area_as_admin: tepat 1 overload (5 parameter)
--    - resolve_order_issue_as_admin: tepat 1 overload (3 parameter)
-- ----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  p.pronargs AS arg_count,
  pg_get_function_identity_arguments(p.oid) AS identity_arguments,
  pg_get_function_result(p.oid) AS return_type,
  pg_get_userbyid(p.proowner) AS owner_name,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'driver_verify_regular_address',
    'apply_verified_regular_order_address_from_backend',
    'create_regular_order_atomic',
    'review_regular_order_area_as_admin',
    'resolve_order_issue_as_admin',
    'guard_unverified_regular_order_geo',
    'compute_order_shipping_fields',
    'is_admin'
  )
ORDER BY p.proname, p.pronargs, identity_arguments;

-- ----------------------------------------------------------------------------
-- 2. Audit definisi & sumber role public.is_admin()
--    Kriteria lulus:
--    - uses_user_metadata = false
--    - uses_public_profiles = true
--    - is_security_definer = true
--    - search_path mengandung public dan pg_temp
-- ----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_userbyid(p.proowner) AS owner_name,
  p.prosecdef AS is_security_definer,
  p.proconfig AS function_config,
  (pg_get_functiondef(p.oid) ILIKE '%user_metadata%'
   OR pg_get_functiondef(p.oid) ILIKE '%raw_user_meta_data%') AS uses_user_metadata,
  (pg_get_functiondef(p.oid) ILIKE '%public.profiles%') AS uses_public_profiles,
  pg_get_functiondef(p.oid) AS function_definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname = 'is_admin';

-- ----------------------------------------------------------------------------
-- 3. Audit EXECUTE privilege pada fungsi backend & RPC Migration 014
--    Kriteria lulus:
--    - apply_verified_regular_order_address_from_backend:
--      PUBLIC=false, anon=false, authenticated=false, service_role=true
--    - driver_verify_regular_address:
--      PUBLIC=false, anon=false, authenticated=true
--    - create_regular_order_atomic:
--      PUBLIC=false, anon=false, authenticated=true
--    - review_regular_order_area_as_admin:
--      PUBLIC=false, anon=false, authenticated=true
--    - guard_unverified_regular_order_geo:
--      PUBLIC=false, anon=false, authenticated=false
--    - resolve_order_issue_as_admin:
--      PUBLIC=false, anon=false, authenticated=true
-- ----------------------------------------------------------------------------
WITH target_funcs AS (
  SELECT
    p.oid,
    p.proname,
    pg_get_function_identity_arguments(p.oid) AS identity_arguments,
    p.proacl
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN (
      'apply_verified_regular_order_address_from_backend',
      'driver_verify_regular_address',
      'create_regular_order_atomic',
      'review_regular_order_area_as_admin',
      'guard_unverified_regular_order_geo',
      'compute_order_shipping_fields',
      'resolve_order_issue_as_admin'
    )
)
SELECT
  tf.proname AS function_name,
  tf.identity_arguments,
  EXISTS (
    SELECT 1
    FROM aclexplode(COALESCE(tf.proacl, acldefault('f', (SELECT proowner FROM pg_proc WHERE oid = tf.oid)))) a
    WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
  ) AS public_can_execute,
  has_function_privilege('anon', tf.oid, 'EXECUTE') AS anon_can_execute,
  has_function_privilege('authenticated', tf.oid, 'EXECUTE') AS authenticated_can_execute,
  has_function_privilege('service_role', tf.oid, 'EXECUTE') AS service_role_can_execute,
  tf.proacl::text AS raw_acl
FROM target_funcs tf
ORDER BY tf.proname, tf.identity_arguments;

-- ----------------------------------------------------------------------------
-- 4A. Status RLS & table/column grants pada orders, order_address_verification_logs,
--     dan order_assignments
-- ----------------------------------------------------------------------------
SELECT
  n.nspname AS schema_name,
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced,
  pg_get_userbyid(c.relowner) AS owner_name
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN (
    'orders',
    'order_address_verification_logs',
    'order_assignments',
    'order_activity_logs',
    'admin_notifications'
  )
ORDER BY c.relname;

SELECT
  table_name,
  grantee,
  string_agg(privilege_type, ', ' ORDER BY privilege_type) AS table_privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'orders',
    'order_address_verification_logs',
    'order_assignments'
  )
  AND grantee IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- ----------------------------------------------------------------------------
-- 4B. Seluruh RLS policy pada public.orders dan public.order_address_verification_logs
--     Kriteria lulus:
--     - order_address_verification_logs: TIDAK ada policy INSERT/UPDATE/DELETE
--       untuk authenticated atau anon (hanya SELECT sesuai pihak/admin).
--     - orders: tidak ada policy terbuka USING (true) untuk INSERT/UPDATE/DELETE.
-- ----------------------------------------------------------------------------
SELECT
  schemaname,
  tablename,
  policyname,
  permissive,
  roles,
  cmd,
  qual AS using_expression,
  with_check AS with_check_expression
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'orders',
    'order_address_verification_logs',
    'order_assignments'
  )
ORDER BY tablename, cmd, policyname;

-- ----------------------------------------------------------------------------
-- 5. Urutan eksekusi aktual trigger pada public.orders
--    PostgreSQL mengeksekusi trigger dengan timing & event yang sama secara
--    ALFABETIS berdasarkan nama trigger.
--    Kriteria lulus KRITIS:
--    - trg_orders_compute_shipping HARUS memiliki nomor urut LEBIH KECIL dari
--      trg_orders_z_guard_unverified_regular_geo pada BEFORE INSERT dan BEFORE UPDATE.
--    - tgenabled = 'O' (aktif normal).
-- ----------------------------------------------------------------------------
WITH order_triggers AS (
  SELECT
    t.tgname AS trigger_name,
    CASE WHEN (t.tgtype & 2) <> 0 THEN 'BEFORE'
         WHEN (t.tgtype & 64) <> 0 THEN 'INSTEAD OF'
         ELSE 'AFTER' END AS timing,
    CASE WHEN (t.tgtype & 1) <> 0 THEN 'ROW' ELSE 'STATEMENT' END AS level,
    concat_ws(', ',
      CASE WHEN (t.tgtype & 4) <> 0 THEN 'INSERT' END,
      CASE WHEN (t.tgtype & 8) <> 0 THEN 'DELETE' END,
      CASE WHEN (t.tgtype & 16) <> 0 THEN 'UPDATE' END,
      CASE WHEN (t.tgtype & 32) <> 0 THEN 'TRUNCATE' END
    ) AS events,
    t.tgenabled AS enabled_flag,
    p.proname AS trigger_function,
    pg_get_triggerdef(t.oid) AS trigger_definition
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_proc p ON p.oid = t.tgfoid
  WHERE n.nspname = 'public'
    AND c.relname = 'orders'
    AND NOT t.tgisinternal
)
SELECT
  row_number() OVER (PARTITION BY timing, level ORDER BY trigger_name) AS alpha_exec_order,
  timing,
  level,
  events,
  trigger_name,
  trigger_function,
  enabled_flag,
  trigger_definition
FROM order_triggers
ORDER BY timing, level, trigger_name;

-- Cek cepat urutan relatif dua trigger utama (harus menghasilkan 'OK')
SELECT
  CASE
    WHEN t1.tgname IS NULL THEN 'MISSING: trg_orders_compute_shipping'
    WHEN t2.tgname IS NULL THEN 'MISSING: trg_orders_z_guard_unverified_regular_geo'
    WHEN t1.tgname < t2.tgname AND t1.tgenabled = 'O' AND t2.tgenabled = 'O' THEN 'OK'
    ELSE 'ERROR: urutan atau status trigger tidak sesuai'
  END AS trigger_order_check,
  t1.tgname AS first_trigger,
  t2.tgname AS second_trigger
FROM (
  SELECT t.tgname, t.tgenabled
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'orders' AND NOT t.tgisinternal
    AND t.tgname = 'trg_orders_compute_shipping'
) t1
FULL OUTER JOIN (
  SELECT t.tgname, t.tgenabled
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'orders' AND NOT t.tgisinternal
    AND t.tgname = 'trg_orders_z_guard_unverified_regular_geo'
) t2 ON true;

-- ----------------------------------------------------------------------------
-- 6. Audit CHECK constraint pada orders & order_address_verification_logs
--    (Pastikan seluruh outcome audit backend & routing_provider diterima)
-- ----------------------------------------------------------------------------
SELECT
  c.relname AS table_name,
  con.conname AS constraint_name,
  con.contype AS constraint_type,
  pg_get_constraintdef(con.oid) AS constraint_definition
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('orders', 'order_address_verification_logs')
  AND con.contype = 'c'
ORDER BY c.relname, con.conname;

-- ----------------------------------------------------------------------------
-- 7. Audit assignment menggantung (indikasi dampak resolve_order_issue_as_admin)
--    Kriteria ideal: 0 baris.
-- ----------------------------------------------------------------------------
SELECT
  o.id AS order_id,
  o.order_code,
  o.order_type,
  o.status AS order_status,
  o.dispatch_status,
  o.driver_id AS orders_driver_id,
  oa.id AS assignment_id,
  oa.driver_id AS active_assignment_driver_id,
  oa.assigned_at,
  o.service_area_review_status,
  o.address_verification_status
FROM public.order_assignments oa
JOIN public.orders o ON o.id = oa.order_id
WHERE oa.is_active = true
  AND (
    o.driver_id IS NULL
    OR o.driver_id IS DISTINCT FROM oa.driver_id
    OR o.status IN ('waiting_driver', 'awaiting_area_approval', 'cancelled', 'completed')
  )
ORDER BY oa.assigned_at DESC;

-- ----------------------------------------------------------------------------
-- 8. Audit kesehatan konfigurasi & data pesanan (read-only)
-- ----------------------------------------------------------------------------
-- 8A. Jumlah area layanan aktif
SELECT
  count(*) AS total_areas,
  count(*) FILTER (WHERE is_active = true) AS active_areas
FROM public.service_areas;

-- 8B. Pengaturan ongkir & pembagian hasil (pastikan tidak berubah oleh 014)
SELECT
  id,
  base_distance_km,
  base_fee,
  extra_fee_per_km,
  extra_umkm_fee,
  jekiy_share_percent,
  driver_share_percent,
  updated_at
FROM public.shipping_settings
WHERE id = 1;

-- 8C. Pengaturan Jastip & timeout offer driver
SELECT
  id,
  is_configured,
  jastip_service_fee,
  offer_timeout_seconds,
  updated_at
FROM public.jastip_settings
WHERE id = 1;

-- 8D. Ringkasan pesanan lama (legacy) vs pesanan Migration 014+ vs Jastip Custom
SELECT
  COALESCE(order_type, 'regular') AS order_type,
  (address_verification_status IS NULL) AS is_legacy_null_verification,
  count(*) AS order_count
FROM public.orders
GROUP BY COALESCE(order_type, 'regular'), (address_verification_status IS NULL)
ORDER BY order_type, is_legacy_null_verification;

-- 8E. Deteksi anomali historis: pesanan reguler dengan product_subtotal > 0
--     tetapi tidak memiliki baris order_items (read-only; jangan hapus data lama)
SELECT
  o.id,
  o.order_code,
  o.created_at,
  o.status,
  o.product_subtotal
FROM public.orders o
LEFT JOIN public.order_items oi ON oi.order_id = o.id
WHERE COALESCE(o.order_type, 'regular') = 'regular'
  AND COALESCE(o.product_subtotal, 0) > 0
GROUP BY o.id, o.order_code, o.created_at, o.status, o.product_subtotal
HAVING count(oi.id) = 0
ORDER BY o.created_at DESC
LIMIT 50;

-- 8F. Audit frekuensi laporan kendala alamat oleh driver (acuan sizing rate limit)
SELECT
  l.order_id,
  l.actor_id,
  l.verification_source,
  count(*) AS total_reports,
  min(l.created_at) AS first_report_at,
  max(l.created_at) AS last_report_at
FROM public.order_address_verification_logs l
WHERE l.verification_source = 'driver_exception_report'
GROUP BY l.order_id, l.actor_id, l.verification_source
HAVING count(*) >= 2
ORDER BY total_reports DESC, last_report_at DESC
LIMIT 50;
