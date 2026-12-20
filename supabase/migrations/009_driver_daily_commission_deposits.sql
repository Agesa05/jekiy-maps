-- ============================================================================
-- JEKIY — Migration 009: Driver Daily Commission Deposits (Setoran Komisi
-- Harian Driver) & Private Proof-of-Transfer Storage Bucket
--
-- Rules enforced:
--   1. UMKM receives 90% of product subtotal; JEKIY receives 10% commission.
--   2. Driver receives 90% of shipping fee; JEKIY receives 10% commission
--      (reusing each order's immutable shipping snapshot / driver_share / jekiy_share).
--   3. Driver must deposit total JEKIY commission (product + shipping) daily
--      by 21:00 WIB (Asia/Jakarta).
--   4. Commission is recorded automatically once an order transitions to 'completed'.
--   5. Each order can ONLY be counted ONCE (UNIQUE constraint on order_id).
--   6. Deposits are grouped uniquely by (driver_id, deposit_date) in Asia/Jakarta.
--   7. Snapshot amounts are frozen per order so future tariff changes never alter history.
--   8. Unpaid deposits past 21:00 WIB automatically become 'overdue' (Terlambat).
--   9. Transfer proofs are stored in a PRIVATE Supabase Storage bucket
--      ('deposit-proofs') with strict owner/admin RLS policies.
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Strictly additive; does NOT drop tables, delete data, or re-run old migrations
--   - Does NOT modify existing RLS policies on profiles, orders, or old storage buckets
--   - Does NOT alter shipping calculation, WhatsApp confirmation, or driver assignment
--   - Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Commission settings table (singleton id = 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.commission_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  product_commission_percent numeric(5,2) NOT NULL DEFAULT 10.00
    CHECK (product_commission_percent >= 0 AND product_commission_percent <= 100),
  daily_deadline_hour integer NOT NULL DEFAULT 21
    CHECK (daily_deadline_hour >= 0 AND daily_deadline_hour <= 23),
  daily_deadline_minute integer NOT NULL DEFAULT 0
    CHECK (daily_deadline_minute >= 0 AND daily_deadline_minute <= 59),
  bank_name text,
  account_number text,
  account_holder text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.commission_settings (
  id,
  product_commission_percent,
  daily_deadline_hour,
  daily_deadline_minute
)
VALUES (1, 10.00, 21, 0)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. Daily driver deposit summary table (grouped by driver_id + WIB date)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_daily_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  deposit_date date NOT NULL,
  due_at timestamptz NOT NULL,
  total_orders integer NOT NULL DEFAULT 0 CHECK (total_orders >= 0),
  total_product_subtotal integer NOT NULL DEFAULT 0 CHECK (total_product_subtotal >= 0),
  total_umkm_share integer NOT NULL DEFAULT 0 CHECK (total_umkm_share >= 0),
  total_product_commission integer NOT NULL DEFAULT 0 CHECK (total_product_commission >= 0),
  total_shipping_fee integer NOT NULL DEFAULT 0 CHECK (total_shipping_fee >= 0),
  total_driver_shipping_share integer NOT NULL DEFAULT 0 CHECK (total_driver_shipping_share >= 0),
  total_shipping_commission integer NOT NULL DEFAULT 0 CHECK (total_shipping_commission >= 0),
  total_deposit_due integer NOT NULL DEFAULT 0 CHECK (total_deposit_due >= 0),
  status text NOT NULL DEFAULT 'unpaid'
    CHECK (status IN ('unpaid', 'pending_verification', 'verified', 'overdue')),
  proof_storage_path text,
  proof_file_name text,
  proof_mime_type text,
  proof_uploaded_at timestamptz,
  driver_note text,
  submitted_at timestamptz,
  verified_at timestamptz,
  verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  rejected_at timestamptz,
  rejection_reason text,
  admin_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_driver_daily_deposits_driver_date UNIQUE (driver_id, deposit_date)
);

CREATE INDEX IF NOT EXISTS idx_driver_daily_deposits_date
  ON public.driver_daily_deposits(deposit_date DESC);

CREATE INDEX IF NOT EXISTS idx_driver_daily_deposits_driver_date
  ON public.driver_daily_deposits(driver_id, deposit_date DESC);

CREATE INDEX IF NOT EXISTS idx_driver_daily_deposits_status
  ON public.driver_daily_deposits(status, due_at);

-- ----------------------------------------------------------------------------
-- 3. Immutable per-order commission ledger (anti-duplication UNIQUE order_id)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_commission_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deposit_id uuid NOT NULL REFERENCES public.driver_daily_deposits(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  order_code_snapshot text NOT NULL,
  deposit_date date NOT NULL,
  product_subtotal_snapshot integer NOT NULL CHECK (product_subtotal_snapshot >= 0),
  product_commission_percent_snapshot numeric(5,2) NOT NULL
    CHECK (product_commission_percent_snapshot >= 0 AND product_commission_percent_snapshot <= 100),
  umkm_share_snapshot integer NOT NULL CHECK (umkm_share_snapshot >= 0),
  jekiy_product_commission_snapshot integer NOT NULL CHECK (jekiy_product_commission_snapshot >= 0),
  shipping_fee_snapshot integer NOT NULL CHECK (shipping_fee_snapshot >= 0),
  shipping_commission_percent_snapshot numeric(5,2) NOT NULL
    CHECK (shipping_commission_percent_snapshot >= 0 AND shipping_commission_percent_snapshot <= 100),
  driver_shipping_share_snapshot integer NOT NULL CHECK (driver_shipping_share_snapshot >= 0),
  jekiy_shipping_commission_snapshot integer NOT NULL CHECK (jekiy_shipping_commission_snapshot >= 0),
  total_driver_deposit_snapshot integer NOT NULL CHECK (total_driver_deposit_snapshot >= 0),
  order_completed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_driver_commission_entries_order_id UNIQUE (order_id)
);

CREATE INDEX IF NOT EXISTS idx_driver_commission_entries_deposit_id
  ON public.driver_commission_entries(deposit_id, order_completed_at DESC);

CREATE INDEX IF NOT EXISTS idx_driver_commission_entries_driver_date
  ON public.driver_commission_entries(driver_id, deposit_date DESC);

-- ----------------------------------------------------------------------------
-- 4. Touch trigger for commission_settings (admin audit metadata)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.touch_commission_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.touch_commission_settings() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_commission_settings_touch ON public.commission_settings;
CREATE TRIGGER trg_commission_settings_touch
  BEFORE UPDATE ON public.commission_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_commission_settings();

-- ----------------------------------------------------------------------------
-- 5. Internal transactional helper: record one completed order's commission
--    Idempotent (never double-counts an order).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_order_commission_internal(p_order_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_settings public.commission_settings%ROWTYPE;
  v_completed_at timestamptz;
  v_deposit_date date;
  v_due_at timestamptz;
  v_deposit_id uuid;
  v_prod_pct numeric(5,2);
  v_ship_pct numeric(5,2);
  v_prod_subtotal integer;
  v_prod_comm integer;
  v_umkm_share integer;
  v_ship_fee integer;
  v_jekiy_ship integer;
  v_driver_ship integer;
  v_total_due integer;
  v_inserted_id uuid;
BEGIN
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_order.status <> 'completed' OR v_order.driver_id IS NULL THEN
    RETURN false;
  END IF;

  -- Skip fast if already recorded
  IF EXISTS (SELECT 1 FROM public.driver_commission_entries WHERE order_id = p_order_id) THEN
    RETURN false;
  END IF;

  -- Load commission settings (fallback safely if singleton missing)
  SELECT * INTO v_settings FROM public.commission_settings WHERE id = 1;
  v_prod_pct := COALESCE(v_settings.product_commission_percent, 10.00);

  v_completed_at := COALESCE(v_order.completed_at, v_order.updated_at, now());
  -- Group strictly by Asia/Jakarta (WIB) calendar date
  v_deposit_date := (v_completed_at AT TIME ZONE 'Asia/Jakarta')::date;
  v_due_at := (
    to_char(v_deposit_date, 'YYYY-MM-DD') || ' ' ||
    lpad(COALESCE(v_settings.daily_deadline_hour, 21)::text, 2, '0') || ':' ||
    lpad(COALESCE(v_settings.daily_deadline_minute, 0)::text, 2, '0') || ':00+07'
  )::timestamptz;

  -- Product split: JEKIY commission rounded, remainder goes to UMKM (sum exact)
  v_prod_subtotal := GREATEST(0, COALESCE(v_order.product_subtotal, 0));
  v_prod_comm := ROUND(v_prod_subtotal * (v_prod_pct / 100.0))::integer;
  v_umkm_share := v_prod_subtotal - v_prod_comm;

  -- Shipping split: reuse frozen order values when available
  v_ship_pct := COALESCE(v_order.snapshot_jekiy_share_percent, 10.00);
  v_ship_fee := GREATEST(0, COALESCE(v_order.total_shipping_fee, 0));
  IF v_order.jekiy_share IS NOT NULL AND v_order.driver_share IS NOT NULL THEN
    v_jekiy_ship := GREATEST(0, v_order.jekiy_share);
    v_driver_ship := GREATEST(0, v_order.driver_share);
  ELSE
    v_jekiy_ship := ROUND(v_ship_fee * (v_ship_pct / 100.0))::integer;
    v_driver_ship := v_ship_fee - v_jekiy_ship;
  END IF;

  v_total_due := v_prod_comm + v_jekiy_ship;

  -- Atomically create or obtain the daily deposit row for (driver_id, deposit_date)
  INSERT INTO public.driver_daily_deposits (
    driver_id,
    deposit_date,
    due_at,
    status
  )
  VALUES (
    v_order.driver_id,
    v_deposit_date,
    v_due_at,
    CASE WHEN now() > v_due_at THEN 'overdue' ELSE 'unpaid' END
  )
  ON CONFLICT (driver_id, deposit_date) DO NOTHING;

  SELECT id INTO v_deposit_id
  FROM public.driver_daily_deposits
  WHERE driver_id = v_order.driver_id
    AND deposit_date = v_deposit_date
  FOR UPDATE;

  -- Insert immutable commission entry (UNIQUE order_id prevents duplicates)
  INSERT INTO public.driver_commission_entries (
    deposit_id,
    order_id,
    driver_id,
    order_code_snapshot,
    deposit_date,
    product_subtotal_snapshot,
    product_commission_percent_snapshot,
    umkm_share_snapshot,
    jekiy_product_commission_snapshot,
    shipping_fee_snapshot,
    shipping_commission_percent_snapshot,
    driver_shipping_share_snapshot,
    jekiy_shipping_commission_snapshot,
    total_driver_deposit_snapshot,
    order_completed_at
  )
  VALUES (
    v_deposit_id,
    v_order.id,
    v_order.driver_id,
    v_order.order_code,
    v_deposit_date,
    v_prod_subtotal,
    v_prod_pct,
    v_umkm_share,
    v_prod_comm,
    v_ship_fee,
    v_ship_pct,
    v_driver_ship,
    v_jekiy_ship,
    v_total_due,
    v_completed_at
  )
  ON CONFLICT (order_id) DO NOTHING
  RETURNING id INTO v_inserted_id;

  IF v_inserted_id IS NULL THEN
    RETURN false;
  END IF;

  -- Recalculate daily totals strictly from ledger entries (drift-proof)
  UPDATE public.driver_daily_deposits d
  SET
    total_orders = agg.cnt,
    total_product_subtotal = agg.sum_prod,
    total_umkm_share = agg.sum_umkm,
    total_product_commission = agg.sum_prod_comm,
    total_shipping_fee = agg.sum_ship,
    total_driver_shipping_share = agg.sum_driver_ship,
    total_shipping_commission = agg.sum_ship_comm,
    total_deposit_due = agg.sum_total_due,
    -- If a new order completes after an earlier deposit was verified on the same day,
    -- reopen so the newly accrued commission is not silently treated as paid.
    status = CASE
      WHEN d.status = 'verified' AND agg.sum_total_due > d.total_deposit_due THEN
        CASE WHEN now() > d.due_at THEN 'overdue' ELSE 'unpaid' END
      WHEN d.status = 'unpaid' AND now() > d.due_at THEN 'overdue'
      ELSE d.status
    END,
    updated_at = now()
  FROM (
    SELECT
      COUNT(*)::integer AS cnt,
      COALESCE(SUM(product_subtotal_snapshot), 0)::integer AS sum_prod,
      COALESCE(SUM(umkm_share_snapshot), 0)::integer AS sum_umkm,
      COALESCE(SUM(jekiy_product_commission_snapshot), 0)::integer AS sum_prod_comm,
      COALESCE(SUM(shipping_fee_snapshot), 0)::integer AS sum_ship,
      COALESCE(SUM(driver_shipping_share_snapshot), 0)::integer AS sum_driver_ship,
      COALESCE(SUM(jekiy_shipping_commission_snapshot), 0)::integer AS sum_ship_comm,
      COALESCE(SUM(total_driver_deposit_snapshot), 0)::integer AS sum_total_due
    FROM public.driver_commission_entries
    WHERE deposit_id = v_deposit_id
  ) agg
  WHERE d.id = v_deposit_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.record_order_commission_internal(uuid) FROM PUBLIC;

-- Trigger on public.orders when status transitions to 'completed'
CREATE OR REPLACE FUNCTION public.handle_order_completed_commission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'completed'
     AND (OLD.status IS DISTINCT FROM 'completed')
     AND NEW.driver_id IS NOT NULL THEN
    PERFORM public.record_order_commission_internal(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_order_completed_commission() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_orders_record_driver_commission ON public.orders;
CREATE TRIGGER trg_orders_record_driver_commission
  AFTER UPDATE OF status ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_order_completed_commission();

-- ----------------------------------------------------------------------------
-- 6. Public SECURITY DEFINER RPCs for safe atomic deposit workflows
-- ----------------------------------------------------------------------------

-- Driver submits proof of transfer (strict ownership + path confinement)
CREATE OR REPLACE FUNCTION public.submit_driver_deposit_proof(
  p_deposit_id uuid,
  p_proof_storage_path text,
  p_proof_file_name text,
  p_proof_mime_type text,
  p_driver_note text DEFAULT NULL
)
RETURNS public.driver_daily_deposits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deposit public.driver_daily_deposits%ROWTYPE;
  v_clean_path text;
  v_updated public.driver_daily_deposits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Anda harus masuk untuk mengunggah bukti setoran.';
  END IF;

  SELECT * INTO v_deposit
  FROM public.driver_daily_deposits
  WHERE id = p_deposit_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data setoran tidak ditemukan.';
  END IF;

  IF v_deposit.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda hanya dapat mengunggah bukti untuk setoran milik Anda sendiri.';
  END IF;

  IF v_deposit.status = 'verified' THEN
    RAISE EXCEPTION 'Setoran ini sudah diverifikasi Lunas dan tidak dapat diubah.';
  END IF;

  IF v_deposit.total_deposit_due <= 0 THEN
    RAISE EXCEPTION 'Tidak ada nominal komisi yang wajib disetor pada tanggal ini.';
  END IF;

  v_clean_path := trim(COALESCE(p_proof_storage_path, ''));
  IF v_clean_path = ''
     OR position('..' IN v_clean_path) > 0
     OR position(auth.uid()::text || '/' IN v_clean_path) <> 1 THEN
    RAISE EXCEPTION 'Lokasi berkas bukti transfer tidak valid.';
  END IF;

  IF p_proof_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') THEN
    RAISE EXCEPTION 'Format bukti transfer harus berupa JPG, PNG, WebP, atau PDF.';
  END IF;

  UPDATE public.driver_daily_deposits
  SET
    proof_storage_path = v_clean_path,
    proof_file_name = NULLIF(left(trim(COALESCE(p_proof_file_name, '')), 180), ''),
    proof_mime_type = p_proof_mime_type,
    proof_uploaded_at = now(),
    driver_note = NULLIF(left(trim(COALESCE(p_driver_note, '')), 500), ''),
    submitted_at = now(),
    status = 'pending_verification',
    rejected_at = NULL,
    rejection_reason = NULL,
    updated_at = now()
  WHERE id = p_deposit_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_driver_deposit_proof(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_driver_deposit_proof(uuid, text, text, text, text) TO authenticated;

-- Admin verifies (approve) or rejects a deposit proof
CREATE OR REPLACE FUNCTION public.verify_driver_deposit_as_admin(
  p_deposit_id uuid,
  p_decision text,
  p_note text DEFAULT NULL
)
RETURNS public.driver_daily_deposits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deposit public.driver_daily_deposits%ROWTYPE;
  v_clean_note text;
  v_updated public.driver_daily_deposits%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat memverifikasi setoran driver.';
  END IF;

  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Keputusan verifikasi tidak valid.';
  END IF;

  SELECT * INTO v_deposit
  FROM public.driver_daily_deposits
  WHERE id = p_deposit_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data setoran tidak ditemukan.';
  END IF;

  v_clean_note := NULLIF(left(trim(COALESCE(p_note, '')), 500), '');

  IF p_decision = 'approve' THEN
    IF v_deposit.proof_storage_path IS NULL AND v_clean_note IS NULL THEN
      RAISE EXCEPTION 'Bukti transfer belum tersedia. Tambahkan catatan verifikasi manual jika disetujui tanpa bukti.';
    END IF;

    UPDATE public.driver_daily_deposits
    SET
      status = 'verified',
      verified_at = now(),
      verified_by = auth.uid(),
      admin_note = v_clean_note,
      rejected_at = NULL,
      rejection_reason = NULL,
      updated_at = now()
    WHERE id = p_deposit_id
    RETURNING * INTO v_updated;
  ELSE
    IF v_clean_note IS NULL THEN
      RAISE EXCEPTION 'Alasan penolakan wajib diisi agar driver dapat memperbaiki bukti transfer.';
    END IF;

    UPDATE public.driver_daily_deposits
    SET
      status = CASE WHEN now() > due_at THEN 'overdue' ELSE 'unpaid' END,
      rejected_at = now(),
      rejection_reason = v_clean_note,
      verified_by = auth.uid(),
      verified_at = NULL,
      admin_note = v_clean_note,
      updated_at = now()
    WHERE id = p_deposit_id
    RETURNING * INTO v_updated;
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_driver_deposit_as_admin(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_driver_deposit_as_admin(uuid, text, text) TO authenticated;

-- Admin-only overdue sync & idempotent completed-order backfill
CREATE OR REPLACE FUNCTION public.refresh_overdue_driver_deposits()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat menyinkronkan status keterlambatan.';
  END IF;

  UPDATE public.driver_daily_deposits
  SET status = 'overdue',
      updated_at = now()
  WHERE status = 'unpaid'
    AND now() > due_at;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_overdue_driver_deposits() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.refresh_overdue_driver_deposits() TO authenticated;

CREATE OR REPLACE FUNCTION public.backfill_driver_commissions_for_completed_orders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_id uuid;
  v_recorded integer := 0;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat menyinkronkan komisi pesanan selesai.';
  END IF;

  FOR v_order_id IN
    SELECT id
    FROM public.orders
    WHERE status = 'completed'
      AND driver_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.driver_commission_entries e WHERE e.order_id = orders.id
      )
    ORDER BY COALESCE(completed_at, updated_at, created_at) ASC
  LOOP
    IF public.record_order_commission_internal(v_order_id) THEN
      v_recorded := v_recorded + 1;
    END IF;
  END LOOP;

  RETURN v_recorded;
END;
$$;

REVOKE ALL ON FUNCTION public.backfill_driver_commissions_for_completed_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.backfill_driver_commissions_for_completed_orders() TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Backfill any existing completed orders idempotently
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_order_id uuid;
BEGIN
  FOR v_order_id IN
    SELECT id
    FROM public.orders
    WHERE status = 'completed'
      AND driver_id IS NOT NULL
    ORDER BY COALESCE(completed_at, updated_at, created_at) ASC
  LOOP
    PERFORM public.record_order_commission_internal(v_order_id);
  END LOOP;

  UPDATE public.driver_daily_deposits
  SET status = 'overdue',
      updated_at = now()
  WHERE status = 'unpaid'
    AND now() > due_at;
END
$$;

-- ----------------------------------------------------------------------------
-- 8. Row Level Security & least-privilege GRANTs ONLY on the new tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.commission_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_daily_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_commission_entries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.commission_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.commission_settings TO authenticated;

REVOKE ALL ON TABLE public.driver_daily_deposits FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.driver_daily_deposits TO authenticated;

REVOKE ALL ON TABLE public.driver_commission_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.driver_commission_entries TO authenticated;

DROP POLICY IF EXISTS "commission_settings_select_authenticated" ON public.commission_settings;
CREATE POLICY "commission_settings_select_authenticated"
  ON public.commission_settings
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "commission_settings_update_admin" ON public.commission_settings;
CREATE POLICY "commission_settings_update_admin"
  ON public.commission_settings
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "driver_daily_deposits_select_self_or_admin" ON public.driver_daily_deposits;
CREATE POLICY "driver_daily_deposits_select_self_or_admin"
  ON public.driver_daily_deposits
  FOR SELECT
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "driver_commission_entries_select_self_or_admin" ON public.driver_commission_entries;
CREATE POLICY "driver_commission_entries_select_self_or_admin"
  ON public.driver_commission_entries
  FOR SELECT
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin());

-- ----------------------------------------------------------------------------
-- 9. Private Supabase Storage bucket for transfer proofs ('deposit-proofs')
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'deposit-proofs',
  'deposit-proofs',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "deposit_proofs_select_owner_or_admin" ON storage.objects;
CREATE POLICY "deposit_proofs_select_owner_or_admin"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'deposit-proofs'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );

DROP POLICY IF EXISTS "deposit_proofs_insert_driver_or_admin" ON storage.objects;
CREATE POLICY "deposit_proofs_insert_driver_or_admin"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'deposit-proofs'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role IN ('driver', 'admin')
    )
  );

DROP POLICY IF EXISTS "deposit_proofs_update_owner_or_admin" ON storage.objects;
CREATE POLICY "deposit_proofs_update_owner_or_admin"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'deposit-proofs'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  )
  WITH CHECK (
    bucket_id = 'deposit-proofs'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );

DROP POLICY IF EXISTS "deposit_proofs_delete_owner_or_admin" ON storage.objects;
CREATE POLICY "deposit_proofs_delete_owner_or_admin"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'deposit-proofs'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );

-- ----------------------------------------------------------------------------
-- 10. Enable Supabase Realtime publication idempotently
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.driver_daily_deposits;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.driver_commission_entries;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$$;

COMMIT;
