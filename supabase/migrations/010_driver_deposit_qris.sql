-- ============================================================================
-- JEKIY — Migration 010: Static QRIS Payment Option, Verification History &
-- Anti-Double-Payment Guards for Daily Driver Commission Deposits
--
-- Prerequisites:
--   - Migrations 001–009 already applied.
--
-- Rules enforced:
--   1. Admin configures official JEKIY static QRIS (no hardcoded/fake QRIS).
--   2. Bank Transfer flow remains fully intact alongside QRIS.
--   3. Uploading proof (QRIS or Bank Transfer) sets status to
--      'pending_verification' ONLY — NEVER 'verified' (Lunas).
--   4. Prevents double payment: drivers cannot resubmit while a deposit is
--      'pending_verification' or already 'verified' (only after Admin rejection).
--   5. Prevents double verification: already 'verified' deposits cannot be
--      verified or rejected again.
--   6. Stores payment method, submitted amount, payment timestamp, driver,
--      deposit date, and append-only verification history log.
--   7. Official QRIS image lives in private/authenticated-read Storage bucket
--      ('qris-assets') writable ONLY by Admin.
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Strictly additive; does NOT drop tables, delete data, or re-run old migrations
--   - Does NOT modify existing RLS policies on unrelated tables
--   - Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extend public.commission_settings with Admin-managed QRIS configuration
-- ----------------------------------------------------------------------------
ALTER TABLE public.commission_settings
  ADD COLUMN IF NOT EXISTS qris_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS qris_merchant_name text,
  ADD COLUMN IF NOT EXISTS qris_image_storage_path text,
  ADD COLUMN IF NOT EXISTS qris_instructions text;

-- ----------------------------------------------------------------------------
-- 2. Extend public.driver_daily_deposits with payment method & audit columns
-- ----------------------------------------------------------------------------
ALTER TABLE public.driver_daily_deposits
  ADD COLUMN IF NOT EXISTS payment_method text,
  ADD COLUMN IF NOT EXISTS payment_amount_submitted integer,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_driver_daily_deposits_payment_method'
      AND conrelid = 'public.driver_daily_deposits'::regclass
  ) THEN
    ALTER TABLE public.driver_daily_deposits
      ADD CONSTRAINT chk_driver_daily_deposits_payment_method
      CHECK (payment_method IS NULL OR payment_method IN ('bank_transfer', 'qris'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_driver_daily_deposits_payment_amount'
      AND conrelid = 'public.driver_daily_deposits'::regclass
  ) THEN
    ALTER TABLE public.driver_daily_deposits
      ADD CONSTRAINT chk_driver_daily_deposits_payment_amount
      CHECK (payment_amount_submitted IS NULL OR payment_amount_submitted >= 0);
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 3. Append-only verification history table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_deposit_verification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deposit_id uuid NOT NULL REFERENCES public.driver_daily_deposits(id) ON DELETE CASCADE,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  deposit_date date NOT NULL,
  event_type text NOT NULL
    CHECK (event_type IN ('proof_submitted', 'proof_resubmitted', 'approved', 'rejected')),
  payment_method text
    CHECK (payment_method IS NULL OR payment_method IN ('bank_transfer', 'qris')),
  amount integer NOT NULL DEFAULT 0 CHECK (amount >= 0),
  proof_storage_path text,
  notes text,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_driver_deposit_verification_logs_deposit_id
  ON public.driver_deposit_verification_logs(deposit_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_driver_deposit_verification_logs_driver_date
  ON public.driver_deposit_verification_logs(driver_id, deposit_date DESC);

ALTER TABLE public.driver_deposit_verification_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.driver_deposit_verification_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.driver_deposit_verification_logs TO authenticated;

DROP POLICY IF EXISTS "deposit_verification_logs_select_self_or_admin" ON public.driver_deposit_verification_logs;
CREATE POLICY "deposit_verification_logs_select_self_or_admin"
  ON public.driver_deposit_verification_logs
  FOR SELECT
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin());

-- ----------------------------------------------------------------------------
-- 4. Upgrade submit_driver_deposit_proof RPC:
--    - Supports both 'bank_transfer' and 'qris'
--    - Blocks duplicate submission when status is 'pending_verification' or 'verified'
--    - NEVER marks status as 'verified' on upload
--    - Logs event to driver_deposit_verification_logs
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.submit_driver_deposit_proof(uuid, text, text, text, text);
DROP FUNCTION IF EXISTS public.submit_driver_deposit_proof(uuid, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.submit_driver_deposit_proof(
  p_deposit_id uuid,
  p_proof_storage_path text,
  p_proof_file_name text,
  p_proof_mime_type text,
  p_driver_note text DEFAULT NULL,
  p_payment_method text DEFAULT 'bank_transfer'
)
RETURNS public.driver_daily_deposits
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deposit public.driver_daily_deposits%ROWTYPE;
  v_settings public.commission_settings%ROWTYPE;
  v_clean_path text;
  v_clean_method text;
  v_event_type text;
  v_updated public.driver_daily_deposits%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Anda harus masuk untuk mengunggah bukti pembayaran.';
  END IF;

  v_clean_method := lower(trim(COALESCE(p_payment_method, 'bank_transfer')));
  IF v_clean_method NOT IN ('bank_transfer', 'qris') THEN
    RAISE EXCEPTION 'Metode pembayaran tidak valid. Gunakan Transfer Bank atau QRIS.';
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

  -- Strict anti-double-payment guards
  IF v_deposit.status = 'verified' THEN
    RAISE EXCEPTION 'Setoran ini sudah diverifikasi Lunas dan tidak dapat dibayar dua kali.';
  END IF;

  IF v_deposit.status = 'pending_verification' THEN
    RAISE EXCEPTION 'Bukti pembayaran sedang menunggu verifikasi Admin. Tunggu hasil verifikasi sebelum mengirim ulang.';
  END IF;

  IF v_deposit.total_deposit_due <= 0 THEN
    RAISE EXCEPTION 'Tidak ada nominal komisi yang wajib disetor pada tanggal ini.';
  END IF;

  IF v_clean_method = 'qris' THEN
    SELECT * INTO v_settings FROM public.commission_settings WHERE id = 1;
    IF NOT FOUND
       OR NOT COALESCE(v_settings.qris_enabled, false)
       OR v_settings.qris_image_storage_path IS NULL
       OR trim(v_settings.qris_image_storage_path) = '' THEN
      RAISE EXCEPTION 'Pembayaran QRIS resmi JEKIY belum diaktifkan oleh Admin.';
    END IF;
  END IF;

  v_clean_path := trim(COALESCE(p_proof_storage_path, ''));
  IF v_clean_path = ''
     OR position('..' IN v_clean_path) > 0
     OR position(auth.uid()::text || '/' IN v_clean_path) <> 1 THEN
    RAISE EXCEPTION 'Lokasi berkas bukti pembayaran tidak valid.';
  END IF;

  IF p_proof_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') THEN
    RAISE EXCEPTION 'Format bukti pembayaran harus berupa JPG, PNG, WebP, atau PDF.';
  END IF;

  v_event_type := CASE
    WHEN v_deposit.rejected_at IS NOT NULL OR v_deposit.proof_storage_path IS NOT NULL
      THEN 'proof_resubmitted'
    ELSE 'proof_submitted'
  END;

  UPDATE public.driver_daily_deposits
  SET
    payment_method = v_clean_method,
    payment_amount_submitted = v_deposit.total_deposit_due,
    paid_at = now(),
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

  INSERT INTO public.driver_deposit_verification_logs (
    deposit_id,
    driver_id,
    deposit_date,
    event_type,
    payment_method,
    amount,
    proof_storage_path,
    notes,
    actor_id
  )
  VALUES (
    v_updated.id,
    v_updated.driver_id,
    v_updated.deposit_date,
    v_event_type,
    v_clean_method,
    v_updated.payment_amount_submitted,
    v_clean_path,
    v_updated.driver_note,
    auth.uid()
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_driver_deposit_proof(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_driver_deposit_proof(uuid, text, text, text, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Upgrade verify_driver_deposit_as_admin RPC:
--    - Blocks double verification ('verified' cannot be verified/rejected again)
--    - Requires 'pending_verification' for reject
--    - Records full audit entry into driver_deposit_verification_logs
-- ----------------------------------------------------------------------------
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
  v_recorded_amount integer;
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

  -- Strict anti-double-verification guard
  IF v_deposit.status = 'verified' THEN
    RAISE EXCEPTION 'Setoran ini sudah diverifikasi Lunas sebelumnya dan tidak dapat diverifikasi dua kali.';
  END IF;

  v_clean_note := NULLIF(left(trim(COALESCE(p_note, '')), 500), '');
  v_recorded_amount := COALESCE(v_deposit.payment_amount_submitted, v_deposit.total_deposit_due);

  IF p_decision = 'approve' THEN
    IF v_deposit.proof_storage_path IS NULL AND v_clean_note IS NULL THEN
      RAISE EXCEPTION 'Bukti pembayaran belum tersedia. Tambahkan catatan verifikasi manual jika disetujui tanpa bukti.';
    END IF;

    UPDATE public.driver_daily_deposits
    SET
      status = 'verified',
      payment_amount_submitted = v_recorded_amount,
      paid_at = COALESCE(paid_at, now()),
      verified_at = now(),
      verified_by = auth.uid(),
      admin_note = v_clean_note,
      rejected_at = NULL,
      rejection_reason = NULL,
      updated_at = now()
    WHERE id = p_deposit_id
    RETURNING * INTO v_updated;

    INSERT INTO public.driver_deposit_verification_logs (
      deposit_id,
      driver_id,
      deposit_date,
      event_type,
      payment_method,
      amount,
      proof_storage_path,
      notes,
      actor_id
    )
    VALUES (
      v_updated.id,
      v_updated.driver_id,
      v_updated.deposit_date,
      'approved',
      v_updated.payment_method,
      v_recorded_amount,
      v_updated.proof_storage_path,
      v_clean_note,
      auth.uid()
    );
  ELSE
    IF v_deposit.status <> 'pending_verification' THEN
      RAISE EXCEPTION 'Hanya setoran berstatus Menunggu Verifikasi yang dapat ditolak.';
    END IF;

    IF v_clean_note IS NULL THEN
      RAISE EXCEPTION 'Alasan penolakan wajib diisi agar driver dapat memperbaiki bukti pembayaran.';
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

    INSERT INTO public.driver_deposit_verification_logs (
      deposit_id,
      driver_id,
      deposit_date,
      event_type,
      payment_method,
      amount,
      proof_storage_path,
      notes,
      actor_id
    )
    VALUES (
      v_updated.id,
      v_updated.driver_id,
      v_updated.deposit_date,
      'rejected',
      v_updated.payment_method,
      v_recorded_amount,
      v_updated.proof_storage_path,
      v_clean_note,
      auth.uid()
    );
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_driver_deposit_as_admin(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_driver_deposit_as_admin(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Private/authenticated-read Storage bucket for official JEKIY QRIS image
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'qris-assets',
  'qris-assets',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "qris_assets_select_authenticated" ON storage.objects;
CREATE POLICY "qris_assets_select_authenticated"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (bucket_id = 'qris-assets');

DROP POLICY IF EXISTS "qris_assets_insert_admin" ON storage.objects;
CREATE POLICY "qris_assets_insert_admin"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'qris-assets'
    AND (storage.foldername(name))[1] = 'qris'
    AND public.is_admin()
  );

DROP POLICY IF EXISTS "qris_assets_update_admin" ON storage.objects;
CREATE POLICY "qris_assets_update_admin"
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'qris-assets'
    AND public.is_admin()
  )
  WITH CHECK (
    bucket_id = 'qris-assets'
    AND (storage.foldername(name))[1] = 'qris'
    AND public.is_admin()
  );

DROP POLICY IF EXISTS "qris_assets_delete_admin" ON storage.objects;
CREATE POLICY "qris_assets_delete_admin"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'qris-assets'
    AND public.is_admin()
  );

-- ----------------------------------------------------------------------------
-- 7. Enable Supabase Realtime on verification history table idempotently
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.driver_deposit_verification_logs;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$$;

COMMIT;
