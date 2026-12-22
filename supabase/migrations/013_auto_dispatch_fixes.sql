-- ============================================================================
-- JEKIY — Migration 013: Auto-Dispatch Authorization Fix & Default Order Status
--
-- Scope (strictly minimal & additive):
--   1. Fix internal auto-redispatch failure inside respond_to_driver_offer()
--      and expire_stale_driver_offer() by moving core dispatch logic into a
--      private non-exposed helper:
--        public._dispatch_order_to_nearest_driver_internal(uuid, integer)
--      so that:
--        - Driver reject immediately offers the next nearest available driver
--          without failing authorization after clearing orders.driver_id.
--        - Offer timeout immediately offers the next nearest available driver
--          with row-level FOR UPDATE serialization and respects configurable
--          public.jastip_settings.offer_timeout_seconds (fallback 90s).
--        - Public RPC dispatch_order_to_nearest_driver(uuid, integer) KEEPS
--          strict caller authorization (never bypasses auth via GUC).
--        - Unrelated buyers/users cannot trigger dispatch on other orders.
--   2. Change public.orders.status column DEFAULT from legacy
--      'awaiting_admin_confirmation' to 'waiting_driver' AFTER verifying
--      prerequisite Migration 011/012 constraints and triggers exist.
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Idempotent (safe to re-run)
--   - Does NOT delete or alter any existing order rows
--   - Does NOT disable RLS or weaken any existing policies/grants
--   - Does NOT modify DP 70%, shipping fee, 10%/90% split, commission (009),
--     QRIS deposit (010), or Jastip Custom business rules
--   - Preserves SECURITY DEFINER and SET search_path = public, pg_temp on all
--     functions; revokes all PUBLIC/anon/authenticated access on the private
--     internal helper function, and revokes PUBLIC/anon while granting EXECUTE
--     only to authenticated on the three public RPCs.
--   - Validates p_decision IS NULL explicitly in respond_to_driver_offer()
--     before checking accept/reject (prevents SQL NULL NOT IN bypass).
--   - Requires a matching active order_assignments row (order_id, driver_id,
--     is_active = true, offer_status = 'offered') AND non-NULL unexpired
--     timestamps on BOTH orders.dispatch_offer_expires_at and
--     order_assignments.offer_expires_at before accepting or preserving an
--     offer (prevents NULL/expired offers from ever being accepted).
--   - Pre-flight verifies all required tables, helper functions, trigger,
--     lifecycle status CHECK constraint, and critical columns used by the
--     internal helper (service area, pickup coordinates, dispatch, status).
--
-- Prerequisites:
--   - Migrations 001 through 012 already applied
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Pre-flight verification: ensure Migrations 001–012 tables, columns,
--    functions, constraints, RLS, and trigger are active before altering DB
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_status_check_def text;
  v_trigger_fn_def text;
  v_missing_columns text[];
  v_rls_enabled boolean;
BEGIN
  IF to_regclass('public.orders') IS NULL
     OR to_regclass('public.order_stops') IS NULL
     OR to_regclass('public.order_assignments') IS NULL
     OR to_regclass('public.driver_availability') IS NULL
     OR to_regclass('public.driver_notifications') IS NULL
     OR to_regclass('public.admin_notifications') IS NULL
     OR to_regclass('public.order_activity_logs') IS NULL
     OR to_regclass('public.jastip_settings') IS NULL
     OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Prasyarat migration belum lengkap: pastikan migration 001–012 (tabel inti, dispatch, dan jastip) sudah dijalankan sebelum migration 013.';
  END IF;

  -- Verify every critical column referenced by the internal helper & RPCs
  SELECT array_agg(req.table_name || '.' || req.column_name ORDER BY req.table_name, req.column_name)
  INTO v_missing_columns
  FROM (
    VALUES
      -- public.orders: identity, pickup coordinates, service area, status, dispatch & issue tracking
      ('orders', 'id'),
      ('orders', 'order_code'),
      ('orders', 'customer_id'),
      ('orders', 'customer_name'),
      ('orders', 'driver_id'),
      ('orders', 'order_type'),
      ('orders', 'pickup_place_name'),
      ('orders', 'pickup_address'),
      ('orders', 'pickup_latitude'),
      ('orders', 'pickup_longitude'),
      ('orders', 'service_area_status'),
      ('orders', 'service_area_review_status'),
      ('orders', 'status'),
      ('orders', 'dispatch_status'),
      ('orders', 'dispatch_offer_expires_at'),
      ('orders', 'dispatch_attempt_count'),
      ('orders', 'driver_assigned_at'),
      ('orders', 'driver_accepted_at'),
      ('orders', 'issue_category'),
      ('orders', 'issue_description'),
      -- public.order_stops: regular multi-UMKM pickup coordinates
      ('order_stops', 'order_id'),
      ('order_stops', 'pickup_order'),
      ('order_stops', 'location_lat_snapshot'),
      ('order_stops', 'location_lng_snapshot'),
      -- public.order_assignments: dispatch offer & rejection audit
      ('order_assignments', 'id'),
      ('order_assignments', 'order_id'),
      ('order_assignments', 'driver_id'),
      ('order_assignments', 'assigned_by'),
      ('order_assignments', 'is_active'),
      ('order_assignments', 'offer_status'),
      ('order_assignments', 'offer_expires_at'),
      ('order_assignments', 'responded_at'),
      ('order_assignments', 'unassigned_at'),
      ('order_assignments', 'distance_to_pickup_km'),
      ('order_assignments', 'rejection_reason'),
      ('order_assignments', 'change_reason'),
      -- public.driver_availability: driver online state & live coordinates
      ('driver_availability', 'driver_id'),
      ('driver_availability', 'availability_status'),
      ('driver_availability', 'last_latitude'),
      ('driver_availability', 'last_longitude'),
      ('driver_availability', 'updated_at'),
      -- public.profiles: driver role & display name
      ('profiles', 'id'),
      ('profiles', 'full_name'),
      ('profiles', 'role'),
      -- public.driver_notifications
      ('driver_notifications', 'driver_id'),
      ('driver_notifications', 'order_id'),
      ('driver_notifications', 'title'),
      ('driver_notifications', 'body'),
      -- public.admin_notifications
      ('admin_notifications', 'order_id'),
      ('admin_notifications', 'category'),
      ('admin_notifications', 'title'),
      ('admin_notifications', 'body'),
      ('admin_notifications', 'is_read'),
      -- public.order_activity_logs
      ('order_activity_logs', 'order_id'),
      ('order_activity_logs', 'activity_type'),
      ('order_activity_logs', 'from_value'),
      ('order_activity_logs', 'to_value'),
      ('order_activity_logs', 'notes'),
      ('order_activity_logs', 'actor_id'),
      -- public.jastip_settings: configurable offer timeout
      ('jastip_settings', 'id'),
      ('jastip_settings', 'offer_timeout_seconds')
  ) AS req(table_name, column_name)
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = req.table_name
      AND c.column_name = req.column_name
  );

  IF v_missing_columns IS NOT NULL AND array_length(v_missing_columns, 1) > 0 THEN
    RAISE EXCEPTION 'Pre-flight gagal: kolom berikut belum tersedia (%). Jalankan migration 006–012 terlebih dahulu sebelum migration 013.',
      array_to_string(v_missing_columns, ', ');
  END IF;

  IF to_regprocedure('public.is_admin()') IS NULL THEN
    RAISE EXCEPTION 'Fungsi prasyarat public.is_admin() belum tersedia. Pastikan migration 002/005 sudah dijalankan.';
  END IF;

  IF to_regprocedure('public.haversine_distance_km(double precision, double precision, double precision, double precision)') IS NULL THEN
    RAISE EXCEPTION 'Fungsi prasyarat public.haversine_distance_km(double precision, double precision, double precision, double precision) belum tersedia. Pastikan migration 011 sudah dijalankan.';
  END IF;

  -- Prefer exact chk_orders_lifecycle_status constraint so dispatch_status is never matched by mistake
  SELECT pg_get_constraintdef(con.oid)
  INTO v_status_check_def
  FROM pg_constraint con
  WHERE con.conrelid = 'public.orders'::regclass
    AND con.contype = 'c'
    AND (
      con.conname = 'chk_orders_lifecycle_status'
      OR (
        pg_get_constraintdef(con.oid) ILIKE '%awaiting_driver_acceptance%'
        AND pg_get_constraintdef(con.oid) NOT ILIKE '%dispatch_status%'
      )
    )
  ORDER BY (con.conname = 'chk_orders_lifecycle_status') DESC
  LIMIT 1;

  IF v_status_check_def IS NULL OR v_status_check_def NOT ILIKE '%waiting_driver%' THEN
    RAISE EXCEPTION 'Constraint status pada public.orders belum mendukung waiting_driver. Jalankan migration 011 & 012 terlebih dahulu.';
  END IF;

  IF v_status_check_def NOT ILIKE '%awaiting_area_approval%' THEN
    RAISE EXCEPTION 'Constraint status pada public.orders belum mendukung awaiting_area_approval (Jastip Custom). Jalankan migration 012 terlebih dahulu.';
  END IF;

  SELECT pg_get_functiondef(p.oid)
  INTO v_trigger_fn_def
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname = 'compute_order_shipping_fields';

  IF v_trigger_fn_def IS NULL
     OR v_trigger_fn_def NOT ILIKE '%awaiting_area_approval%' THEN
    RAISE EXCEPTION 'Trigger function compute_order_shipping_fields() belum versi migration 012 (penjagaan awaiting_area_approval untuk Jastip Custom luar area).';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    WHERE t.tgrelid = 'public.orders'::regclass
      AND t.tgname = 'trg_orders_compute_shipping'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'Trigger trg_orders_compute_shipping pada public.orders tidak aktif.';
  END IF;

  SELECT c.relrowsecurity
  INTO v_rls_enabled
  FROM pg_class c
  WHERE c.oid = 'public.orders'::regclass;

  IF COALESCE(v_rls_enabled, false) = false THEN
    RAISE EXCEPTION 'RLS pada public.orders tidak aktif. Migration 013 dihentikan demi keamanan.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. Private internal helper: nearest-driver dispatch (NOT callable by clients)
--    Only invoked by trusted SECURITY DEFINER RPCs after caller authorization.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._dispatch_order_to_nearest_driver_internal(
  p_order_id uuid,
  p_offer_timeout_seconds integer DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_default_timeout integer;
  v_timeout integer;
  v_candidate_id uuid;
  v_candidate_name text;
  v_candidate_dist numeric(8,3);
  v_expires_at timestamptz;
  v_updated public.orders%ROWTYPE;
  v_actor_id uuid;
BEGIN
  v_actor_id := auth.uid();

  SELECT COALESCE(offer_timeout_seconds, 90)
  INTO v_default_timeout
  FROM public.jastip_settings
  WHERE id = 1;

  v_timeout := GREATEST(30, LEAST(600, COALESCE(p_offer_timeout_seconds, v_default_timeout, 90)));

  -- Lock order row to prevent concurrent double-dispatch / double-assignment
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  -- Never auto-dispatch terminal, issue, or out-of-area custom_jastip awaiting Admin approval
  IF v_order.status IN ('completed', 'cancelled', 'issue_reported', 'awaiting_area_approval') THEN
    RETURN v_order;
  END IF;

  -- Also enforce service area gate even if status was ever mismatched
  IF v_order.order_type = 'custom_jastip'
     AND v_order.service_area_status = 'outside'
     AND v_order.service_area_review_status IS DISTINCT FROM 'approved' THEN
    RETURN v_order;
  END IF;

  -- Already accepted by a driver — do not reassign
  IF v_order.driver_id IS NOT NULL AND v_order.driver_accepted_at IS NOT NULL THEN
    RETURN v_order;
  END IF;

  -- Preserve an active, unexpired offer only when a matching active 'offered'
  -- row exists in public.order_assignments AND both expiry timestamps are
  -- non-NULL and strictly in the future (otherwise clean up & re-dispatch)
  IF v_order.status = 'awaiting_driver_acceptance'
     AND v_order.driver_id IS NOT NULL
     AND v_order.dispatch_offer_expires_at IS NOT NULL
     AND v_order.dispatch_offer_expires_at > now()
     AND EXISTS (
       SELECT 1
       FROM public.order_assignments oa
       WHERE oa.order_id = p_order_id
         AND oa.driver_id = v_order.driver_id
         AND oa.is_active = true
         AND oa.offer_status = 'offered'
         AND oa.offer_expires_at IS NOT NULL
         AND oa.offer_expires_at > now()
     ) THEN
    RETURN v_order;
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  -- Atomically expire/deactivate any stale or mismatched active offer before selecting the next candidate
  IF v_order.driver_id IS NOT NULL AND v_order.status = 'awaiting_driver_acceptance' THEN
    UPDATE public.order_assignments
    SET is_active = false,
        offer_status = CASE WHEN offer_status = 'offered' THEN 'expired' ELSE offer_status END,
        responded_at = COALESCE(responded_at, now()),
        unassigned_at = COALESCE(unassigned_at, now()),
        change_reason = COALESCE(NULLIF(trim(change_reason), ''), 'Penawaran sebelumnya kedaluwarsa atau tidak cocok.')
    WHERE order_id = p_order_id
      AND is_active = true;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'driver_offer_expired',
      v_order.driver_id::text,
      NULL,
      'Penawaran kepada driver sebelumnya kedaluwarsa. Mencari driver berikutnya.',
      v_actor_id
    );

    -- Release previous driver if they hold no other active orders
    IF NOT EXISTS (
      SELECT 1 FROM public.orders
      WHERE driver_id = v_order.driver_id
        AND status NOT IN ('completed', 'cancelled')
        AND id <> p_order_id
    ) THEN
      INSERT INTO public.driver_availability (driver_id, availability_status)
      VALUES (v_order.driver_id, 'available')
      ON CONFLICT (driver_id) DO UPDATE
        SET availability_status = 'available', updated_at = now();
    END IF;
  END IF;

  -- Select nearest online & available driver (supports regular multi-UMKM & custom_jastip)
  FOR v_candidate_id, v_candidate_name, v_candidate_dist IN
    WITH stop_coords AS (
      SELECT
        os.pickup_order,
        os.location_lat_snapshot AS lat,
        os.location_lng_snapshot AS lng
      FROM public.order_stops os
      WHERE v_order.order_type = 'regular'
        AND os.order_id = p_order_id
        AND os.location_lat_snapshot IS NOT NULL
        AND os.location_lng_snapshot IS NOT NULL
      UNION ALL
      SELECT
        1 AS pickup_order,
        v_order.pickup_latitude AS lat,
        v_order.pickup_longitude AS lng
      WHERE v_order.order_type = 'custom_jastip'
        AND v_order.pickup_latitude IS NOT NULL
        AND v_order.pickup_longitude IS NOT NULL
    ),
    first_stop AS (
      SELECT lat, lng FROM stop_coords ORDER BY pickup_order ASC LIMIT 1
    ),
    excluded AS (
      SELECT DISTINCT oa.driver_id
      FROM public.order_assignments oa
      WHERE oa.order_id = p_order_id
        AND oa.offer_status IN ('rejected', 'expired')
    )
    SELECT
      da.driver_id,
      p.full_name,
      CASE
        WHEN da.last_latitude IS NOT NULL
             AND da.last_longitude IS NOT NULL
             AND EXISTS (SELECT 1 FROM stop_coords) THEN
          ROUND(
            (
              COALESCE(
                (
                  SELECT public.haversine_distance_km(da.last_latitude, da.last_longitude, fs.lat, fs.lng)
                  FROM first_stop fs
                ),
                0
              ) + COALESCE(
                (
                  SELECT AVG(public.haversine_distance_km(da.last_latitude, da.last_longitude, sc.lat, sc.lng))
                  FROM stop_coords sc
                ),
                0
              )
            )::numeric / 2.0,
            3
          )
        ELSE NULL
      END AS score_km
    FROM public.driver_availability da
    JOIN public.profiles p ON p.id = da.driver_id
    WHERE p.role = 'driver'
      AND da.availability_status = 'available'
      AND NOT EXISTS (SELECT 1 FROM excluded ex WHERE ex.driver_id = da.driver_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.orders o2
        WHERE o2.driver_id = da.driver_id
          AND o2.status NOT IN ('completed', 'cancelled')
          AND o2.id <> p_order_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.order_assignments oa2
        WHERE oa2.driver_id = da.driver_id
          AND oa2.is_active = true
          AND oa2.order_id <> p_order_id
      )
    ORDER BY
      CASE
        WHEN da.last_latitude IS NOT NULL
             AND da.last_longitude IS NOT NULL
             AND EXISTS (SELECT 1 FROM stop_coords) THEN 0
        ELSE 1
      END ASC,
      score_km ASC NULLS LAST,
      da.updated_at DESC
  LOOP
    -- Safe row lock: skip if another concurrent transaction reserved this driver
    PERFORM 1
    FROM public.driver_availability da_lock
    WHERE da_lock.driver_id = v_candidate_id
      AND da_lock.availability_status = 'available'
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
      EXIT;
    ELSE
      v_candidate_id := NULL;
      v_candidate_name := NULL;
      v_candidate_dist := NULL;
    END IF;
  END LOOP;

  -- No available driver: move to waiting_driver queue & alert Admin once
  IF v_candidate_id IS NULL THEN
    UPDATE public.orders
    SET driver_id = NULL,
        driver_accepted_at = NULL,
        dispatch_status = 'waiting_driver',
        dispatch_offer_expires_at = NULL,
        status = 'waiting_driver',
        issue_category = 'no_driver',
        issue_description = 'Belum ada driver online yang tersedia untuk menerima pesanan ini.'
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'no_driver_available',
      v_order.status,
      'waiting_driver',
      'Tidak ada driver online & tersedia saat pencarian otomatis. Pesanan masuk antrean menunggu driver.',
      v_actor_id
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.admin_notifications
      WHERE order_id = p_order_id
        AND category = 'no_driver'
        AND is_read = false
    ) THEN
      INSERT INTO public.admin_notifications (order_id, category, title, body)
      VALUES (
        p_order_id,
        'no_driver',
        'Tidak Ada Driver Tersedia: ' || v_order.order_code,
        CASE
          WHEN v_order.order_type = 'custom_jastip' THEN
            'Permintaan Jastip Custom untuk ' || v_order.customer_name || ' belum mendapatkan driver.'
          ELSE
            'Pesanan reguler untuk ' || v_order.customer_name || ' belum mendapatkan driver.'
        END
      );
    END IF;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN v_updated;
  END IF;

  -- Offer order to selected nearest driver atomically
  v_expires_at := now() + make_interval(secs => v_timeout);

  UPDATE public.order_assignments
  SET is_active = false,
      offer_status = CASE WHEN offer_status = 'offered' THEN 'expired' ELSE offer_status END,
      unassigned_at = COALESCE(unassigned_at, now())
  WHERE order_id = p_order_id
    AND is_active = true;

  INSERT INTO public.order_assignments (
    order_id,
    driver_id,
    assigned_by,
    is_active,
    offer_status,
    offer_expires_at,
    distance_to_pickup_km,
    change_reason
  ) VALUES (
    p_order_id,
    v_candidate_id,
    NULL,
    true,
    'offered',
    v_expires_at,
    v_candidate_dist,
    'Penawaran otomatis ke driver terdekat'
  );

  UPDATE public.driver_availability
  SET availability_status = 'busy',
      updated_at = now()
  WHERE driver_id = v_candidate_id;

  UPDATE public.orders
  SET driver_id = v_candidate_id,
      driver_assigned_at = now(),
      driver_accepted_at = NULL,
      dispatch_status = 'offered',
      dispatch_offer_expires_at = v_expires_at,
      dispatch_attempt_count = COALESCE(dispatch_attempt_count, 0) + 1,
      issue_category = CASE WHEN issue_category IN ('no_driver', 'driver_rejected_timeout') THEN NULL ELSE issue_category END,
      issue_description = CASE WHEN issue_category IN ('no_driver', 'driver_rejected_timeout') THEN NULL ELSE issue_description END,
      status = 'awaiting_driver_acceptance'
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'driver_offered',
    v_order.status,
    'awaiting_driver_acceptance',
    'Tugas ditawarkan otomatis ke ' || COALESCE(v_candidate_name, 'Driver') ||
      CASE WHEN v_candidate_dist IS NOT NULL THEN ' (~' || v_candidate_dist || ' km dari titik jemput).' ELSE '.' END,
    v_actor_id
  );

  INSERT INTO public.driver_notifications (driver_id, order_id, title, body)
  VALUES (
    v_candidate_id,
    p_order_id,
    CASE WHEN v_order.order_type = 'custom_jastip' THEN 'Penawaran Jastip Custom: ' ELSE 'Penawaran Tugas Baru: ' END || v_order.order_code,
    'Pesanan dari ' || v_order.customer_name ||
      CASE WHEN v_order.order_type = 'custom_jastip' THEN ' di ' || COALESCE(v_order.pickup_place_name, v_order.pickup_address, 'Titik Peta') ELSE '' END ||
      ' menunggu konfirmasi Anda dalam ' || v_timeout || ' detik.'
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RAISE;
END;
$$;

-- Strictly private: never directly callable by clients or PostgREST
REVOKE ALL ON FUNCTION public._dispatch_order_to_nearest_driver_internal(uuid, integer) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Public RPC wrapper: strict caller authorization (no GUC bypass allowed)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dispatch_order_to_nearest_driver(
  p_order_id uuid,
  p_offer_timeout_seconds integer DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  -- Strictly allow only Admin, buyer owner, or currently offered/assigned driver
  IF NOT public.is_admin()
     AND v_order.customer_id IS DISTINCT FROM auth.uid()
     AND v_order.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda tidak memiliki akses untuk memproses pencarian driver pada pesanan ini.';
  END IF;

  RETURN public._dispatch_order_to_nearest_driver_internal(p_order_id, p_offer_timeout_seconds);
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_order_to_nearest_driver(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dispatch_order_to_nearest_driver(uuid, integer) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Fixed RPC: Driver accepts or rejects an incoming task offer
--    Reject & expired-accept paths call the private internal helper directly
--    AFTER verifying the rejecting/accepting driver owns the active offer.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.respond_to_driver_offer(
  p_order_id uuid,
  p_decision text,
  p_reason text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
  v_assignment_id uuid;
  v_assignment_expires_at timestamptz;
  v_updated_rows integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  IF p_decision IS NULL THEN
    RAISE EXCEPTION 'Keputusan penawaran tidak boleh kosong.';
  END IF;

  IF p_decision NOT IN ('accept', 'reject') THEN
    RAISE EXCEPTION 'Keputusan penawaran tidak valid.';
  END IF;

  -- Lock order row to guarantee two drivers can never accept the same order
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF v_order.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Penawaran tugas ini bukan untuk akun driver Anda.';
  END IF;

  IF v_order.status <> 'awaiting_driver_acceptance' THEN
    RAISE EXCEPTION 'Penawaran tugas ini sudah tidak aktif.';
  END IF;

  IF p_decision = 'accept' THEN
    -- Require a matching active 'offered' assignment row before accepting
    SELECT oa.id, oa.offer_expires_at
    INTO v_assignment_id, v_assignment_expires_at
    FROM public.order_assignments oa
    WHERE oa.order_id = p_order_id
      AND oa.driver_id = auth.uid()
      AND oa.is_active = true
      AND oa.offer_status = 'offered'
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Penawaran tugas ini sudah tidak aktif atau tidak valid.';
    END IF;

    -- Consistent NULL & expiry validation across BOTH orders and order_assignments
    -- (NULL timestamps must never allow an offer to be accepted indefinitely)
    IF v_order.dispatch_offer_expires_at IS NULL
       OR v_order.dispatch_offer_expires_at <= now()
       OR v_assignment_expires_at IS NULL
       OR v_assignment_expires_at <= now() THEN
      INSERT INTO public.admin_notifications (order_id, category, title, body)
      VALUES (
        p_order_id,
        'driver_rejected_timeout',
        'Penawaran Driver Kedaluwarsa: ' || v_order.order_code,
        'Batas waktu penawaran tidak valid atau sudah habis. Sistem otomatis mencari driver terdekat berikutnya.'
      );
      RETURN public._dispatch_order_to_nearest_driver_internal(p_order_id, NULL);
    END IF;

    PERFORM set_config('jekiy.system_rpc', 'on', true);

    UPDATE public.order_assignments
    SET offer_status = 'accepted',
        responded_at = now()
    WHERE id = v_assignment_id
      AND order_id = p_order_id
      AND driver_id = auth.uid()
      AND is_active = true
      AND offer_status = 'offered'
      AND offer_expires_at IS NOT NULL
      AND offer_expires_at > now();

    GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
    IF v_updated_rows <> 1 THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE EXCEPTION 'Penawaran tugas ini sudah tidak aktif atau tidak valid.';
    END IF;

    UPDATE public.orders
    SET driver_accepted_at = now(),
        status = 'driver_assigned',
        dispatch_status = 'accepted',
        dispatch_offer_expires_at = NULL
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    UPDATE public.driver_availability
    SET availability_status = 'busy',
        updated_at = now()
    WHERE driver_id = auth.uid();

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN v_updated;
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  -- Reject path: release driver, record rejection, alert Admin & offer next driver
  UPDATE public.order_assignments
  SET is_active = false,
      offer_status = 'rejected',
      responded_at = now(),
      unassigned_at = now(),
      rejection_reason = NULLIF(trim(p_reason), ''),
      change_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Driver menolak penawaran.')
  WHERE order_id = p_order_id
    AND driver_id = auth.uid()
    AND is_active = true;

  UPDATE public.orders
  SET driver_id = NULL,
      driver_assigned_at = NULL,
      driver_accepted_at = NULL,
      status = 'waiting_driver',
      dispatch_status = 'searching',
      dispatch_offer_expires_at = NULL,
      issue_category = 'driver_rejected_timeout',
      issue_description = COALESCE(NULLIF(trim(p_reason), ''), 'Driver menolak penawaran tugas.')
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  IF NOT EXISTS (
    SELECT 1 FROM public.orders
    WHERE driver_id = auth.uid()
      AND status NOT IN ('completed', 'cancelled')
      AND id <> p_order_id
  ) THEN
    UPDATE public.driver_availability
    SET availability_status = 'available',
        updated_at = now()
    WHERE driver_id = auth.uid();
  END IF;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'driver_rejected',
    auth.uid()::text,
    'waiting_driver',
    'Driver menolak penawaran tugas' ||
      CASE WHEN NULLIF(trim(p_reason), '') IS NOT NULL THEN ': ' || trim(p_reason) ELSE '.' END ||
      ' Sistem mencari driver terdekat berikutnya.',
    auth.uid()
  );

  INSERT INTO public.admin_notifications (order_id, category, title, body)
  VALUES (
    p_order_id,
    'driver_rejected_timeout',
    'Driver Menolak Penawaran: ' || v_order.order_code,
    'Penawaran ditolak oleh driver' ||
      CASE WHEN NULLIF(trim(p_reason), '') IS NOT NULL THEN ' (' || trim(p_reason) || ')' ELSE '' END ||
      '. Sistem otomatis mencari driver terdekat berikutnya.'
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);

  -- Invoke private internal helper (does not fail after orders.driver_id was cleared)
  RETURN public._dispatch_order_to_nearest_driver_internal(p_order_id, NULL);
EXCEPTION
  WHEN OTHERS THEN
    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RAISE;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_driver_offer(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_to_driver_offer(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Fixed RPC: Expire stale offer & auto-dispatch next driver (race-safe)
--    Locks order row FOR UPDATE and invokes private internal helper using
--    configured jastip_settings.offer_timeout_seconds (fallback 90s).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.expire_stale_driver_offer(p_order_id uuid)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF NOT public.is_admin()
     AND v_order.customer_id IS DISTINCT FROM auth.uid()
     AND v_order.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda tidak memiliki akses untuk pesanan ini.';
  END IF;

  IF v_order.status = 'awaiting_driver_acceptance'
     AND (
       v_order.dispatch_offer_expires_at IS NULL
       OR v_order.dispatch_offer_expires_at <= now()
       OR NOT EXISTS (
         SELECT 1
         FROM public.order_assignments oa
         WHERE oa.order_id = p_order_id
           AND oa.driver_id = v_order.driver_id
           AND oa.is_active = true
           AND oa.offer_status = 'offered'
           AND oa.offer_expires_at IS NOT NULL
           AND oa.offer_expires_at > now()
       )
     ) THEN
    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id,
      'driver_rejected_timeout',
      'Penawaran Driver Kedaluwarsa: ' || v_order.order_code,
      'Batas waktu penawaran tidak valid atau sudah habis. Sistem otomatis mencari driver terdekat berikutnya.'
    );
    RETURN public._dispatch_order_to_nearest_driver_internal(p_order_id, NULL);
  END IF;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_driver_offer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expire_stale_driver_offer(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Update column DEFAULT for public.orders.status to 'waiting_driver'
--    Safe because:
--      - Pre-flight verified chk_orders_lifecycle_status permits waiting_driver
--      - compute_order_shipping_fields() (migration 012) enforces
--        NEW.status := 'awaiting_area_approval' for out-of-area custom_jastip
--        for BOTH regular buyers and Admins
--      - Existing historical rows are completely untouched
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  ALTER COLUMN status SET DEFAULT 'waiting_driver';

COMMIT;
