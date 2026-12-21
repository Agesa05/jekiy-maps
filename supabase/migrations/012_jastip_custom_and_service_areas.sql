-- ============================================================================
-- JEKIY — Migration 012: Jastip Custom Tempat, Configurable Service Areas,
-- Separate Jastip Service Fee, Configurable Driver Timeout, Actual Price
-- Confirmation & DP 70% Recalculation
--
-- Prerequisites:
--   - Migrations 001–006 already applied (required: profiles, orders with
--     customer_id / product_subtotal / total_estimated_payment / created_at,
--     order_stops, shipping_settings, and public.is_admin()).
--   - Recommended order: 006 -> 007 -> 008 -> 009 -> 010 -> 011 -> 012.
--   - Defensive compatibility: if 007, 008, or 011 was skipped or only
--     partially applied (for example public.orders does not yet have
--     products_availability_status), Section 0 safely adds the missing
--     prerequisite columns, tables, constraints, bucket, and helper function
--     in an additive, idempotent way WITHOUT dropping or renaming existing
--     columns or data.
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Strictly additive; does NOT drop tables, rename columns, or delete data
--   - Uses actual schema column names: customer_id, product_subtotal,
--     total_estimated_payment, created_at (never buyer_id or total_amount)
--   - Keeps existing regular orders, shipping formula, 10%/90% split, daily
--     driver commission (009), and QRIS deposit (010) 100% unchanged
--   - Does NOT invent a fake jastip fee: jastip_settings starts unconfigured
--     (is_configured = false, jastip_service_fee = NULL)
--   - Initial service area seeded with Kecamatan Kotagajah (editable/expandable
--     by Admin without changing application code)
--   - Server-side validation, FOR UPDATE locking, RLS, and private Storage
--     bucket (jastip-assets) for buyer reference photos & driver receipts
--   - Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Preflight check & idempotent prerequisites from Migrations 007/008/011
--    Ensures Migration 012 never fails on missing columns (e.g.
--    products_availability_status), tables, or helper functions.
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL
     OR to_regclass('public.orders') IS NULL
     OR to_regclass('public.order_stops') IS NULL
     OR to_regclass('public.shipping_settings') IS NULL THEN
    RAISE EXCEPTION 'Prasyarat Migration 001–006 belum lengkap. Pastikan tabel profiles, orders, order_stops, dan shipping_settings sudah tersedia sebelum menjalankan Migration 012.';
  END IF;

  IF to_regprocedure('public.is_admin()') IS NULL THEN
    RAISE EXCEPTION 'Fungsi public.is_admin() (Migration 005) belum tersedia. Jalankan Migration 005 terlebih dahulu.';
  END IF;

  -- Confirm actual public.orders baseline columns exist
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'customer_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'product_subtotal'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'total_estimated_payment'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'created_at'
  ) THEN
    RAISE EXCEPTION 'Struktur tabel public.orders tidak sesuai baseline Migration 006 (customer_id, product_subtotal, total_estimated_payment, created_at).';
  END IF;
END
$$;

-- 0a. Additive prerequisite columns on public.orders (from 007, 008, and 011)
ALTER TABLE public.orders
  -- From 007: WhatsApp buyer confirmation status
  ADD COLUMN IF NOT EXISTS whatsapp_confirmation_status text NOT NULL DEFAULT 'not_sent',
  ADD COLUMN IF NOT EXISTS whatsapp_opened_at timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_sent_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_sent_confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_send_count integer NOT NULL DEFAULT 0,

  -- From 008: Lifecycle timestamps & driver-info WhatsApp status
  ADD COLUMN IF NOT EXISTS driver_assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS driver_assigned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS driver_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS heading_to_umkm_at timestamptz,
  ADD COLUMN IF NOT EXISTS picked_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivering_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS driver_wa_notification_status text NOT NULL DEFAULT 'not_sent',
  ADD COLUMN IF NOT EXISTS driver_wa_opened_at timestamptz,
  ADD COLUMN IF NOT EXISTS driver_wa_sent_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS driver_wa_sent_confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS driver_wa_send_count integer NOT NULL DEFAULT 0,

  -- From 011: DP 70% calculation snapshot
  ADD COLUMN IF NOT EXISTS dp_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dp_percent numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dp_amount integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS remaining_product_amount integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS final_payment_due integer,
  ADD COLUMN IF NOT EXISTS final_payment_collected_at timestamptz,

  -- From 011: DP payment & Admin verification lifecycle
  ADD COLUMN IF NOT EXISTS dp_status text NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS dp_payment_method text,
  ADD COLUMN IF NOT EXISTS dp_amount_submitted integer,
  ADD COLUMN IF NOT EXISTS dp_paid_at timestamptz,
  ADD COLUMN IF NOT EXISTS dp_proof_storage_path text,
  ADD COLUMN IF NOT EXISTS dp_proof_file_name text,
  ADD COLUMN IF NOT EXISTS dp_proof_mime_type text,
  ADD COLUMN IF NOT EXISTS dp_proof_uploaded_at timestamptz,
  ADD COLUMN IF NOT EXISTS dp_buyer_note text,
  ADD COLUMN IF NOT EXISTS dp_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS dp_verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS dp_rejected_at timestamptz,
  ADD COLUMN IF NOT EXISTS dp_rejection_reason text,

  -- From 011: Driver product availability confirmation
  ADD COLUMN IF NOT EXISTS products_availability_status text NOT NULL DEFAULT 'unchecked',
  ADD COLUMN IF NOT EXISTS products_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS products_checked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS products_availability_note text,

  -- From 011: Automatic nearest-driver dispatch metadata
  ADD COLUMN IF NOT EXISTS dispatch_status text NOT NULL DEFAULT 'searching',
  ADD COLUMN IF NOT EXISTS dispatch_offer_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispatch_attempt_count integer NOT NULL DEFAULT 0,

  -- From 011: Exception / issue reporting
  ADD COLUMN IF NOT EXISTS issue_category text,
  ADD COLUMN IF NOT EXISTS issue_description text,
  ADD COLUMN IF NOT EXISTS issue_reported_at timestamptz,
  ADD COLUMN IF NOT EXISTS issue_reported_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS issue_resolved_at timestamptz,

  -- From 011: Additional fulfillment stage timestamps
  ADD COLUMN IF NOT EXISTS checking_availability_at timestamptz,
  ADD COLUMN IF NOT EXISTS purchasing_at timestamptz;

-- 0b. Ensure prerequisite tables from 008 & 011 exist (no duplicates)
CREATE TABLE IF NOT EXISTS public.driver_availability (
  driver_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  availability_status text NOT NULL DEFAULT 'available'
    CHECK (availability_status IN ('available', 'busy', 'offline')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.driver_availability
  ADD COLUMN IF NOT EXISTS last_latitude double precision,
  ADD COLUMN IF NOT EXISTS last_longitude double precision,
  ADD COLUMN IF NOT EXISTS location_updated_at timestamptz;

CREATE TABLE IF NOT EXISTS public.order_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  assigned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  unassigned_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  change_reason text
);

ALTER TABLE public.order_assignments
  ADD COLUMN IF NOT EXISTS offer_status text NOT NULL DEFAULT 'accepted',
  ADD COLUMN IF NOT EXISTS offer_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS responded_at timestamptz,
  ADD COLUMN IF NOT EXISTS distance_to_pickup_km numeric(8,3),
  ADD COLUMN IF NOT EXISTS rejection_reason text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_order_assignments_one_active
  ON public.order_assignments(order_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_order_assignments_offer_expiry
  ON public.order_assignments(offer_status, offer_expires_at)
  WHERE is_active = true;

CREATE TABLE IF NOT EXISTS public.order_activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  activity_type text NOT NULL,
  from_value text,
  to_value text,
  notes text,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_activity_logs_order_id_created
  ON public.order_activity_logs(order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.driver_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_driver_notifications_driver_unread
  ON public.driver_notifications(driver_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS public.order_dp_verification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  payment_method text CHECK (payment_method IS NULL OR payment_method IN ('bank_transfer', 'qris')),
  amount integer CHECK (amount IS NULL OR amount >= 0),
  proof_storage_path text,
  previous_status text,
  new_status text NOT NULL,
  notes text,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_dp_logs_order_created
  ON public.order_dp_verification_logs(order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  category text NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_notifications_unread
  ON public.admin_notifications(is_read, created_at DESC);

-- Ensure RLS & least-privilege GRANTs on prerequisite tables exist
-- (Uses IF NOT EXISTS checks so existing 008/011 policies are never altered)
ALTER TABLE public.driver_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_dp_verification_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.driver_availability FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.driver_availability TO authenticated;

REVOKE ALL ON TABLE public.order_assignments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.order_assignments TO authenticated;

REVOKE ALL ON TABLE public.order_activity_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.order_activity_logs TO authenticated;

REVOKE ALL ON TABLE public.driver_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.driver_notifications TO authenticated;
GRANT UPDATE (is_read, read_at) ON TABLE public.driver_notifications TO authenticated;

REVOKE ALL ON TABLE public.order_dp_verification_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_dp_verification_logs TO authenticated;

REVOKE ALL ON TABLE public.admin_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_notifications TO authenticated;
GRANT UPDATE (is_read, read_at) ON TABLE public.admin_notifications TO authenticated;

CREATE OR REPLACE FUNCTION public.guard_admin_notification_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.order_id := OLD.order_id;
  NEW.category := OLD.category;
  NEW.title := OLD.title;
  NEW.body := OLD.body;
  NEW.created_at := OLD.created_at;
  IF NEW.is_read = true AND COALESCE(OLD.is_read, false) = false THEN
    NEW.read_at := now();
  ELSIF NEW.is_read = false THEN
    NEW.read_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_admin_notification_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_admin_notifications_guard ON public.admin_notifications;
CREATE TRIGGER trg_admin_notifications_guard
  BEFORE UPDATE ON public.admin_notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_admin_notification_update();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_dp_verification_logs'
      AND policyname = 'order_dp_logs_select_owner_or_admin'
  ) THEN
    CREATE POLICY "order_dp_logs_select_owner_or_admin"
      ON public.order_dp_verification_logs
      FOR SELECT
      TO authenticated
      USING (
        public.is_admin()
        OR EXISTS (
          SELECT 1 FROM public.orders o
          WHERE o.id = order_dp_verification_logs.order_id
            AND o.customer_id = auth.uid()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_notifications'
      AND policyname = 'admin_notifications_select_admin'
  ) THEN
    CREATE POLICY "admin_notifications_select_admin"
      ON public.admin_notifications
      FOR SELECT
      TO authenticated
      USING (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_notifications'
      AND policyname = 'admin_notifications_update_admin'
  ) THEN
    CREATE POLICY "admin_notifications_update_admin"
      ON public.admin_notifications
      FOR UPDATE
      TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'driver_availability'
      AND policyname = 'driver_availability_select_self_or_admin'
  ) THEN
    CREATE POLICY "driver_availability_select_self_or_admin"
      ON public.driver_availability
      FOR SELECT
      TO authenticated
      USING (driver_id = auth.uid() OR public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'driver_availability'
      AND policyname = 'driver_availability_insert_self_or_admin'
  ) THEN
    CREATE POLICY "driver_availability_insert_self_or_admin"
      ON public.driver_availability
      FOR INSERT
      TO authenticated
      WITH CHECK (driver_id = auth.uid() OR public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'driver_availability'
      AND policyname = 'driver_availability_update_self_or_admin'
  ) THEN
    CREATE POLICY "driver_availability_update_self_or_admin"
      ON public.driver_availability
      FOR UPDATE
      TO authenticated
      USING (driver_id = auth.uid() OR public.is_admin())
      WITH CHECK (driver_id = auth.uid() OR public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_assignments'
      AND policyname = 'order_assignments_select_party_or_admin'
  ) THEN
    CREATE POLICY "order_assignments_select_party_or_admin"
      ON public.order_assignments
      FOR SELECT
      TO authenticated
      USING (
        driver_id = auth.uid()
        OR public.is_admin()
        OR EXISTS (
          SELECT 1 FROM public.orders o
          WHERE o.id = order_assignments.order_id
            AND o.customer_id = auth.uid()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_assignments'
      AND policyname = 'order_assignments_write_admin'
  ) THEN
    CREATE POLICY "order_assignments_write_admin"
      ON public.order_assignments
      FOR INSERT
      TO authenticated
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_assignments'
      AND policyname = 'order_assignments_update_admin'
  ) THEN
    CREATE POLICY "order_assignments_update_admin"
      ON public.order_assignments
      FOR UPDATE
      TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_activity_logs'
      AND policyname = 'order_activity_logs_select_party_or_admin'
  ) THEN
    CREATE POLICY "order_activity_logs_select_party_or_admin"
      ON public.order_activity_logs
      FOR SELECT
      TO authenticated
      USING (
        public.is_admin()
        OR EXISTS (
          SELECT 1 FROM public.orders o
          WHERE o.id = order_activity_logs.order_id
            AND (o.customer_id = auth.uid() OR o.driver_id = auth.uid())
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'order_activity_logs'
      AND policyname = 'order_activity_logs_insert_admin'
  ) THEN
    CREATE POLICY "order_activity_logs_insert_admin"
      ON public.order_activity_logs
      FOR INSERT
      TO authenticated
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'driver_notifications'
      AND policyname = 'driver_notifications_select_self_or_admin'
  ) THEN
    CREATE POLICY "driver_notifications_select_self_or_admin"
      ON public.driver_notifications
      FOR SELECT
      TO authenticated
      USING (driver_id = auth.uid() OR public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'driver_notifications'
      AND policyname = 'driver_notifications_insert_admin'
  ) THEN
    CREATE POLICY "driver_notifications_insert_admin"
      ON public.driver_notifications
      FOR INSERT
      TO authenticated
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'driver_notifications'
      AND policyname = 'driver_notifications_update_self_or_admin'
  ) THEN
    CREATE POLICY "driver_notifications_update_self_or_admin"
      ON public.driver_notifications
      FOR UPDATE
      TO authenticated
      USING (driver_id = auth.uid() OR public.is_admin())
      WITH CHECK (driver_id = auth.uid() OR public.is_admin());
  END IF;
END
$$;

-- Ensure private dp-proofs Storage bucket & policies exist (from 011)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'dp-proofs',
  'dp-proofs',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'dp_proofs_insert_owner'
  ) THEN
    CREATE POLICY "dp_proofs_insert_owner"
      ON storage.objects
      FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'dp-proofs'
        AND (storage.foldername(name))[1] = auth.uid()::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'dp_proofs_select_owner_or_admin'
  ) THEN
    CREATE POLICY "dp_proofs_select_owner_or_admin"
      ON storage.objects
      FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'dp-proofs'
        AND (
          (storage.foldername(name))[1] = auth.uid()::text
          OR public.is_admin()
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'dp_proofs_delete_admin'
  ) THEN
    CREATE POLICY "dp_proofs_delete_admin"
      ON storage.objects
      FOR DELETE
      TO authenticated
      USING (
        bucket_id = 'dp-proofs'
        AND public.is_admin()
      );
  END IF;
END
$$;

-- Ensure prerequisite Haversine distance function exists (from 011)
CREATE OR REPLACE FUNCTION public.haversine_distance_km(
  p_lat1 double precision,
  p_lng1 double precision,
  p_lat2 double precision,
  p_lng2 double precision
)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT 6371.0 * 2.0 * asin(
    LEAST(1.0, sqrt(
      power(sin(radians((p_lat2 - p_lat1) / 2.0)), 2) +
      cos(radians(p_lat1)) * cos(radians(p_lat2)) *
      power(sin(radians((p_lng2 - p_lng1) / 2.0)), 2)
    ))
  );
$$;

REVOKE ALL ON FUNCTION public.haversine_distance_km(double precision, double precision, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.haversine_distance_km(double precision, double precision, double precision, double precision) TO authenticated;

-- Ensure prerequisite CHECK constraints from 007/008/011 exist idempotently
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_driver_availability_lat'
      AND conrelid = 'public.driver_availability'::regclass
  ) THEN
    ALTER TABLE public.driver_availability
      ADD CONSTRAINT chk_driver_availability_lat
      CHECK (last_latitude IS NULL OR (last_latitude BETWEEN -90 AND 90));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_driver_availability_lng'
      AND conrelid = 'public.driver_availability'::regclass
  ) THEN
    ALTER TABLE public.driver_availability
      ADD CONSTRAINT chk_driver_availability_lng
      CHECK (last_longitude IS NULL OR (last_longitude BETWEEN -180 AND 180));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_order_assignments_offer_status'
      AND conrelid = 'public.order_assignments'::regclass
  ) THEN
    ALTER TABLE public.order_assignments
      ADD CONSTRAINT chk_order_assignments_offer_status
      CHECK (offer_status IN ('offered', 'accepted', 'rejected', 'expired', 'reassigned', 'cancelled', 'completed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_wa_confirmation_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_wa_confirmation_status
      CHECK (whatsapp_confirmation_status IN ('not_sent', 'whatsapp_opened', 'sent_confirmed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_wa_send_count_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_wa_send_count_non_negative
      CHECK (whatsapp_send_count >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_driver_wa_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_driver_wa_status
      CHECK (driver_wa_notification_status IN ('not_sent', 'whatsapp_opened', 'sent_confirmed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_driver_wa_count_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_driver_wa_count_non_negative
      CHECK (driver_wa_send_count >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_dp_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_dp_status
      CHECK (
        dp_status IN (
          'not_required',
          'waiting_availability',
          'awaiting_payment',
          'pending_verification',
          'verified',
          'rejected'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_dp_payment_method'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_dp_payment_method
      CHECK (dp_payment_method IS NULL OR dp_payment_method IN ('bank_transfer', 'qris'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_dp_amounts_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_dp_amounts_non_negative
      CHECK (
        dp_amount >= 0
        AND remaining_product_amount >= 0
        AND dp_percent >= 0
        AND dp_percent <= 100
        AND (dp_amount_submitted IS NULL OR dp_amount_submitted >= 0)
        AND (final_payment_due IS NULL OR final_payment_due >= 0)
        AND dispatch_attempt_count >= 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_dispatch_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_dispatch_status
      CHECK (dispatch_status IN ('searching', 'offered', 'accepted', 'waiting_driver', 'manual'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_issue_category'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_issue_category
      CHECK (
        issue_category IS NULL OR issue_category IN (
          'no_driver',
          'driver_rejected_timeout',
          'product_unavailable',
          'dp_payment_issue',
          'address_issue',
          'other'
        )
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_orders_dp_status ON public.orders(dp_status);
CREATE INDEX IF NOT EXISTS idx_orders_dispatch_status ON public.orders(dispatch_status);

-- ----------------------------------------------------------------------------
-- 1. Configurable service areas (replaces any hardcoded Kotagajah boundary)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.service_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  center_latitude double precision NOT NULL CHECK (center_latitude BETWEEN -90 AND 90),
  center_longitude double precision NOT NULL CHECK (center_longitude BETWEEN -180 AND 180),
  radius_km numeric(6,2) NOT NULL CHECK (radius_km > 0 AND radius_km <= 200),
  is_active boolean NOT NULL DEFAULT true,
  priority integer NOT NULL DEFAULT 1,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_service_areas_active
  ON public.service_areas(is_active, priority);

-- Seed initial Kecamatan Kotagajah service area ONLY if table is empty
INSERT INTO public.service_areas (
  name,
  center_latitude,
  center_longitude,
  radius_km,
  is_active,
  priority,
  notes
)
SELECT
  'Kecamatan Kotagajah',
  -4.97866,
  105.32367,
  6.50,
  true,
  1,
  'Area layanan awal JEKIY. Admin dapat menambah, mengubah, atau memperluas wilayah layanan kapan saja.'
WHERE NOT EXISTS (SELECT 1 FROM public.service_areas);

-- ----------------------------------------------------------------------------
-- 2. Configurable Jastip service fee & auto-dispatch timeout (singleton id=1)
--    NOTE: jastip_service_fee starts NULL (is_configured = false) — never guessed
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.jastip_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  is_configured boolean NOT NULL DEFAULT false,
  jastip_service_fee integer CHECK (jastip_service_fee IS NULL OR jastip_service_fee >= 0),
  offer_timeout_seconds integer NOT NULL DEFAULT 90
    CHECK (offer_timeout_seconds BETWEEN 30 AND 600),
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT chk_jastip_configured_fee CHECK (
    (is_configured = false AND jastip_service_fee IS NULL)
    OR (is_configured = true AND jastip_service_fee IS NOT NULL)
  )
);

INSERT INTO public.jastip_settings (id, is_configured, jastip_service_fee, offer_timeout_seconds)
VALUES (1, false, NULL, 90)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. Extend public.orders for regular vs custom_jastip separation
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_type text NOT NULL DEFAULT 'regular',
  ADD COLUMN IF NOT EXISTS pickup_place_name text,
  ADD COLUMN IF NOT EXISTS pickup_address text,
  ADD COLUMN IF NOT EXISTS pickup_latitude double precision,
  ADD COLUMN IF NOT EXISTS pickup_longitude double precision,
  ADD COLUMN IF NOT EXISTS pickup_location_notes text,
  ADD COLUMN IF NOT EXISTS service_area_status text NOT NULL DEFAULT 'inside',
  ADD COLUMN IF NOT EXISTS service_area_id uuid REFERENCES public.service_areas(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS service_area_name_snapshot text,
  ADD COLUMN IF NOT EXISTS service_area_review_status text NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS service_area_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS service_area_reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS service_area_review_note text,
  ADD COLUMN IF NOT EXISTS jastip_service_fee integer,
  ADD COLUMN IF NOT EXISTS jastip_fee_configured boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS actual_product_subtotal integer,
  ADD COLUMN IF NOT EXISTS actual_price_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS actual_price_confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS buyer_price_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS buyer_price_approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_receipt_storage_path text,
  ADD COLUMN IF NOT EXISTS purchase_receipt_file_name text,
  ADD COLUMN IF NOT EXISTS purchase_receipt_mime_type text,
  ADD COLUMN IF NOT EXISTS purchase_receipt_uploaded_at timestamptz;

DO $$
DECLARE
  v_constraint_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_order_type'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_order_type
      CHECK (order_type IN ('regular', 'custom_jastip'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_pickup_coords'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_pickup_coords
      CHECK (
        (pickup_latitude IS NULL OR (pickup_latitude BETWEEN -90 AND 90))
        AND (pickup_longitude IS NULL OR (pickup_longitude BETWEEN -180 AND 180))
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_service_area_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_service_area_status
      CHECK (service_area_status IN ('inside', 'outside', 'unknown'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_service_area_review_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_service_area_review_status
      CHECK (service_area_review_status IN ('not_required', 'pending', 'approved', 'rejected'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_jastip_amounts_non_neg'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_jastip_amounts_non_neg
      CHECK (
        (jastip_service_fee IS NULL OR jastip_service_fee >= 0)
        AND (actual_product_subtotal IS NULL OR actual_product_subtotal >= 0)
      );
  END IF;

  -- Expand products_availability_status to include 'partial' for custom jastip
  -- (matches both named and any auto-named CHECK constraint on the column)
  FOR v_constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.orders'::regclass
      AND con.contype = 'c'
      AND (
        con.conname = 'chk_orders_products_availability'
        OR pg_get_constraintdef(con.oid) ILIKE '%products_availability_status%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_constraint_name);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT chk_orders_products_availability
    CHECK (products_availability_status IN ('unchecked', 'available', 'partial', 'unavailable'));

  -- Expand lifecycle status CHECK constraint idempotently
  -- (also catches auto-named Migration 006 constraint e.g. orders_status_check)
  FOR v_constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.orders'::regclass
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
      AND (
        con.conname = 'chk_orders_lifecycle_status'
        OR pg_get_constraintdef(con.oid) ILIKE '%awaiting_admin_confirmation%'
      )
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_constraint_name);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT chk_orders_lifecycle_status
    CHECK (
      status IN (
        'waiting_driver',
        'awaiting_area_approval',
        'awaiting_driver_acceptance',
        'heading_to_umkm',
        'checking_availability',
        'awaiting_price_confirmation',
        'awaiting_dp_payment',
        'dp_pending_verification',
        'dp_verified',
        'purchasing',
        'picked_up',
        'delivering',
        'completed',
        'issue_reported',
        'cancelled',
        -- Legacy statuses preserved
        'awaiting_admin_confirmation',
        'confirmed',
        'driver_assigned',
        'picking_up'
      )
    );
END
$$;

-- Safe additive backfill for existing regular orders if Migration 011 was skipped
-- (never overwrites orders that already have DP amounts or non-default dp_status)
-- Temporarily disables ONLY trg_orders_compute_shipping inside this atomic
-- transaction so auth.uid() = NULL in SQL Editor does not raise P0001 and
-- existing shipping/WhatsApp/updated_at values stay completely untouched.
-- Never disables RLS, never weakens permission checks, and PostgreSQL rolls
-- back the trigger state automatically if anything fails inside BEGIN..COMMIT.
DO $$
DECLARE
  v_was_enabled boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_trigger t
    WHERE t.tgrelid = 'public.orders'::regclass
      AND t.tgname = 'trg_orders_compute_shipping'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
  ) INTO v_was_enabled;

  IF v_was_enabled THEN
    ALTER TABLE public.orders DISABLE TRIGGER trg_orders_compute_shipping;
  END IF;

  UPDATE public.orders
  SET
    dp_required = (product_subtotal > 30000),
    dp_percent = CASE WHEN product_subtotal > 30000 THEN 70.00 ELSE 0.00 END,
    dp_amount = CASE WHEN product_subtotal > 30000 THEN ROUND(product_subtotal * 0.70)::integer ELSE 0 END,
    remaining_product_amount = CASE
      WHEN product_subtotal > 30000 THEN product_subtotal - ROUND(product_subtotal * 0.70)::integer
      ELSE product_subtotal
    END,
    final_payment_due = CASE
      WHEN total_shipping_fee IS NOT NULL THEN
        (CASE
          WHEN product_subtotal > 30000 THEN product_subtotal - ROUND(product_subtotal * 0.70)::integer
          ELSE product_subtotal
        END) + total_shipping_fee + COALESCE(jastip_service_fee, 0)
      ELSE NULL
    END,
    dp_status = CASE
      WHEN status = 'completed' AND product_subtotal > 30000 THEN 'verified'
      WHEN product_subtotal > 30000 THEN 'waiting_availability'
      ELSE 'not_required'
    END,
    dispatch_status = CASE
      WHEN driver_id IS NOT NULL AND driver_accepted_at IS NOT NULL THEN 'accepted'
      WHEN driver_id IS NOT NULL THEN 'manual'
      WHEN status IN ('completed', 'cancelled') THEN 'accepted'
      ELSE 'waiting_driver'
    END
  WHERE COALESCE(order_type, 'regular') = 'regular'
    AND dp_amount = 0
    AND remaining_product_amount = 0
    AND product_subtotal > 0
    AND dp_status = 'not_required';

  IF v_was_enabled THEN
    ALTER TABLE public.orders ENABLE TRIGGER trg_orders_compute_shipping;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_orders_order_type ON public.orders(order_type);
CREATE INDEX IF NOT EXISTS idx_orders_service_area_review ON public.orders(service_area_review_status);

-- ----------------------------------------------------------------------------
-- 4. New table: public.custom_jastip_items (separate from UMKM catalog items)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.custom_jastip_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  item_order integer NOT NULL CHECK (item_order >= 1),
  item_name text NOT NULL CHECK (char_length(trim(item_name)) >= 2),
  quantity integer NOT NULL CHECK (quantity >= 1),
  item_notes text,
  reference_photo_path text,
  reference_photo_name text,
  reference_photo_mime text,
  availability_status text NOT NULL DEFAULT 'pending'
    CHECK (availability_status IN ('pending', 'available', 'partial', 'unavailable')),
  found_quantity integer NOT NULL DEFAULT 0 CHECK (found_quantity >= 0),
  actual_unit_price integer CHECK (actual_unit_price IS NULL OR actual_unit_price >= 0),
  actual_line_total integer NOT NULL DEFAULT 0 CHECK (actual_line_total >= 0),
  driver_item_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_custom_jastip_items_order
  ON public.custom_jastip_items(order_id, item_order);

-- ----------------------------------------------------------------------------
-- 5. Expand activity, DP log, and admin notification CHECK constraints
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_cname text;
BEGIN
  IF to_regclass('public.order_activity_logs') IS NOT NULL THEN
    FOR v_cname IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = 'public.order_activity_logs'::regclass
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%activity_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.order_activity_logs DROP CONSTRAINT %I', v_cname);
    END LOOP;

    ALTER TABLE public.order_activity_logs
      ADD CONSTRAINT chk_order_activity_logs_type
      CHECK (
        activity_type IN (
          'order_confirmed',
          'order_auto_created',
          'area_review_approved',
          'area_review_rejected',
          'driver_assigned',
          'driver_changed',
          'driver_unassigned',
          'driver_offered',
          'driver_accepted',
          'driver_rejected',
          'driver_offer_expired',
          'no_driver_available',
          'products_available',
          'products_unavailable',
          'jastip_price_proposed',
          'jastip_price_recalculated',
          'jastip_price_approved',
          'dp_proof_submitted',
          'dp_verified',
          'dp_rejected',
          'receipt_uploaded',
          'issue_reported',
          'issue_resolved',
          'final_payment_collected',
          'status_changed',
          'order_completed',
          'whatsapp_notification'
        )
      );
  END IF;

  IF to_regclass('public.order_dp_verification_logs') IS NOT NULL THEN
    FOR v_cname IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = 'public.order_dp_verification_logs'::regclass
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%event_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.order_dp_verification_logs DROP CONSTRAINT %I', v_cname);
    END LOOP;

    ALTER TABLE public.order_dp_verification_logs
      ADD CONSTRAINT chk_order_dp_verification_logs_type
      CHECK (
        event_type IN (
          'dp_required',
          'dp_recalculated',
          'dp_proof_submitted',
          'dp_verified',
          'dp_rejected',
          'dp_resubmitted'
        )
      );
  END IF;

  IF to_regclass('public.admin_notifications') IS NOT NULL THEN
    FOR v_cname IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = 'public.admin_notifications'::regclass
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%category%'
    LOOP
      EXECUTE format('ALTER TABLE public.admin_notifications DROP CONSTRAINT %I', v_cname);
    END LOOP;

    ALTER TABLE public.admin_notifications
      ADD CONSTRAINT chk_admin_notifications_category
      CHECK (
        category IN (
          'no_driver',
          'driver_rejected_timeout',
          'product_unavailable',
          'out_of_area_jastip',
          'jastip_price_issue',
          'dp_pending_verification',
          'dp_payment_issue',
          'address_issue',
          'other'
        )
      );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 6. Private Storage bucket: jastip-assets (reference photos & receipts)
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'jastip-assets',
  'jastip-assets',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

DROP POLICY IF EXISTS "jastip_assets_insert_owner" ON storage.objects;
CREATE POLICY "jastip_assets_insert_owner"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'jastip-assets'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "jastip_assets_select_scoped" ON storage.objects;
CREATE POLICY "jastip_assets_select_scoped"
  ON storage.objects
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'jastip-assets'
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
      OR EXISTS (
        SELECT 1
        FROM public.orders o
        JOIN public.custom_jastip_items i ON i.order_id = o.id
        WHERE i.reference_photo_path = storage.objects.name
          AND (o.driver_id = auth.uid() OR o.customer_id = auth.uid())
      )
      OR EXISTS (
        SELECT 1
        FROM public.orders o
        WHERE o.purchase_receipt_storage_path = storage.objects.name
          AND (o.driver_id = auth.uid() OR o.customer_id = auth.uid())
      )
    )
  );

DROP POLICY IF EXISTS "jastip_assets_delete_admin" ON storage.objects;
CREATE POLICY "jastip_assets_delete_admin"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'jastip-assets'
    AND public.is_admin()
  );

-- ----------------------------------------------------------------------------
-- 7. Helper: Check whether a lat/lng coordinate falls in any active area
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.find_active_service_area(
  p_latitude double precision,
  p_longitude double precision
)
RETURNS TABLE (
  area_id uuid,
  area_name text,
  distance_km numeric(8,3)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    sa.id AS area_id,
    sa.name AS area_name,
    ROUND(public.haversine_distance_km(sa.center_latitude, sa.center_longitude, p_latitude, p_longitude)::numeric, 3) AS distance_km
  FROM public.service_areas sa
  WHERE sa.is_active = true
    AND p_latitude IS NOT NULL
    AND p_longitude IS NOT NULL
    AND public.haversine_distance_km(sa.center_latitude, sa.center_longitude, p_latitude, p_longitude) <= sa.radius_km
  ORDER BY
    sa.priority ASC,
    public.haversine_distance_km(sa.center_latitude, sa.center_longitude, p_latitude, p_longitude) ASC
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_active_service_area(double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_active_service_area(double precision, double precision) TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 8. Update compute_order_shipping_fields() for BOTH regular & custom_jastip
--    - Keeps regular orders 100% identical to migration 011
--    - For custom_jastip:
--      * Allows product_subtotal = 0 at checkout (price confirmed by driver)
--      * Checks service area strictly on server
--      * Snapshots jastip_service_fee (NULL if unconfigured)
--      * Calculates DP 70% strictly from actual_product_subtotal once quoted
--      * Enforces buyer_price_approved_at & DP verification before purchasing
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_order_shipping_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_settings public.shipping_settings%ROWTYPE;
  v_jastip public.jastip_settings%ROWTYPE;
  v_area_id uuid;
  v_area_name text;
  v_additional_dist numeric(8,3);
  v_additional_km integer;
  v_distance_fee integer;
  v_umkm_extra_fee integer;
  v_total_shipping integer;
  v_jekiy_share integer;
  v_driver_share integer;
  v_dp_basis_amount integer;
  v_dp_required boolean;
  v_dp_amount integer;
  v_remaining_product integer;
  v_is_admin boolean;
  v_is_system_rpc boolean;
BEGIN
  v_is_admin := public.is_admin();
  v_is_system_rpc := (COALESCE(current_setting('jekiy.system_rpc', true), 'off') = 'on');

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v_settings FROM public.shipping_settings WHERE id = 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Pengaturan ongkir JEKIY (id=1) belum tersedia.';
    END IF;

    NEW.order_type := COALESCE(NEW.order_type, 'regular');
    IF NEW.order_type NOT IN ('regular', 'custom_jastip') THEN
      RAISE EXCEPTION 'Jenis layanan pesanan tidak valid.';
    END IF;

    NEW.snapshot_base_distance_km := v_settings.base_distance_km;
    NEW.snapshot_base_fee := v_settings.base_fee;
    NEW.snapshot_extra_fee_per_km := v_settings.extra_fee_per_km;
    NEW.snapshot_extra_umkm_fee := v_settings.extra_umkm_fee;
    NEW.snapshot_jekiy_share_percent := v_settings.jekiy_share_percent;
    NEW.snapshot_driver_share_percent := v_settings.driver_share_percent;

    IF NEW.order_type = 'custom_jastip' THEN
      IF NEW.pickup_latitude IS NULL OR NEW.pickup_longitude IS NULL THEN
        RAISE EXCEPTION 'Titik koordinat lokasi pembelian wajib dipilih pada peta untuk Jastip Custom Tempat.';
      END IF;
      IF NULLIF(trim(NEW.pickup_address), '') IS NULL THEN
        NEW.pickup_address := 'Titik peta (' || ROUND(NEW.pickup_latitude::numeric, 5) || ', ' || ROUND(NEW.pickup_longitude::numeric, 5) || ')';
      END IF;

      -- Snapshot Jastip service fee separately (NEVER guess a fee if unconfigured!)
      SELECT * INTO v_jastip FROM public.jastip_settings WHERE id = 1;
      IF FOUND AND v_jastip.is_configured = true AND v_jastip.jastip_service_fee IS NOT NULL THEN
        NEW.jastip_fee_configured := true;
        NEW.jastip_service_fee := v_jastip.jastip_service_fee;
      ELSE
        NEW.jastip_fee_configured := false;
        NEW.jastip_service_fee := NULL;
      END IF;

      -- Server-authoritative service area check
      SELECT a.area_id, a.area_name
      INTO v_area_id, v_area_name
      FROM public.find_active_service_area(NEW.pickup_latitude, NEW.pickup_longitude) a;

      IF v_area_id IS NOT NULL THEN
        NEW.service_area_status := 'inside';
        NEW.service_area_id := v_area_id;
        NEW.service_area_name_snapshot := v_area_name;
        NEW.service_area_review_status := 'not_required';
      ELSE
        NEW.service_area_status := 'outside';
        NEW.service_area_id := NULL;
        NEW.service_area_name_snapshot := NULL;
        NEW.service_area_review_status := 'pending';
      END IF;

      NEW.total_umkm := 1;
      NEW.actual_product_subtotal := NULL;
      NEW.actual_price_confirmed_at := NULL;
      NEW.actual_price_confirmed_by := NULL;
      NEW.buyer_price_approved_at := NULL;
      NEW.buyer_price_approved_by := NULL;
      NEW.purchase_receipt_storage_path := NULL;
      NEW.purchase_receipt_file_name := NULL;
      NEW.purchase_receipt_mime_type := NULL;
      NEW.purchase_receipt_uploaded_at := NULL;
    ELSE
      NEW.service_area_status := 'inside';
      NEW.service_area_review_status := 'not_required';
      NEW.jastip_fee_configured := false;
      NEW.jastip_service_fee := NULL;
    END IF;

    IF NOT v_is_admin THEN
      IF NEW.order_type = 'regular' AND COALESCE(NEW.product_subtotal, 0) <= 0 THEN
        RAISE EXCEPTION 'Total harga produk wajib lebih dari Rp0 untuk membuat pesanan reguler.';
      END IF;

      NEW.driver_id := NULL;
      NEW.driver_assigned_at := NULL;
      NEW.driver_assigned_by := NULL;
      NEW.driver_accepted_at := NULL;
      NEW.heading_to_umkm_at := NULL;
      NEW.checking_availability_at := NULL;
      NEW.purchasing_at := NULL;
      NEW.picked_up_at := NULL;
      NEW.delivering_at := NULL;
      NEW.completed_at := NULL;
      NEW.shipping_confirmed := false;
      NEW.shipping_confirmed_at := NULL;
      NEW.shipping_confirmed_by := NULL;
      NEW.status := CASE
        WHEN NEW.order_type = 'custom_jastip' AND NEW.service_area_status = 'outside' THEN 'awaiting_area_approval'
        ELSE 'waiting_driver'
      END;
      NEW.dispatch_status := CASE
        WHEN NEW.order_type = 'custom_jastip' AND NEW.service_area_status = 'outside' THEN 'waiting_driver'
        ELSE 'searching'
      END;
      NEW.dispatch_offer_expires_at := NULL;
      NEW.dispatch_attempt_count := 0;
      NEW.products_availability_status := 'unchecked';
      NEW.products_checked_at := NULL;
      NEW.products_checked_by := NULL;
      NEW.products_availability_note := NULL;
      NEW.payment_status := 'unpaid';
      NEW.settlement_status := 'pending';
      NEW.settled_at := NULL;
      NEW.final_payment_collected_at := NULL;
      NEW.dp_payment_method := NULL;
      NEW.dp_amount_submitted := NULL;
      NEW.dp_paid_at := NULL;
      NEW.dp_proof_storage_path := NULL;
      NEW.dp_proof_file_name := NULL;
      NEW.dp_proof_mime_type := NULL;
      NEW.dp_proof_uploaded_at := NULL;
      NEW.dp_buyer_note := NULL;
      NEW.dp_verified_at := NULL;
      NEW.dp_verified_by := NULL;
      NEW.dp_rejected_at := NULL;
      NEW.dp_rejection_reason := NULL;
      NEW.issue_category := NULL;
      NEW.issue_description := NULL;
      NEW.issue_reported_at := NULL;
      NEW.issue_reported_by := NULL;
      NEW.issue_resolved_at := NULL;
      NEW.whatsapp_confirmation_status := 'not_sent';
      NEW.whatsapp_opened_at := NULL;
      NEW.whatsapp_sent_confirmed_at := NULL;
      NEW.whatsapp_sent_confirmed_by := NULL;
      NEW.whatsapp_send_count := 0;
      NEW.driver_wa_notification_status := 'not_sent';
      NEW.driver_wa_opened_at := NULL;
      NEW.driver_wa_sent_confirmed_at := NULL;
      NEW.driver_wa_sent_confirmed_by := NULL;
      NEW.driver_wa_send_count := 0;
    ELSIF NEW.order_type = 'custom_jastip' AND NEW.service_area_status = 'outside' AND NEW.status = 'waiting_driver' THEN
      -- Even admins start out-of-area jastip at awaiting_area_approval unless explicitly approved via RPC
      NEW.status := 'awaiting_area_approval';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Immutable snapshots & identifiers
    NEW.order_type := OLD.order_type;
    NEW.snapshot_base_distance_km := OLD.snapshot_base_distance_km;
    NEW.snapshot_base_fee := OLD.snapshot_base_fee;
    NEW.snapshot_extra_fee_per_km := OLD.snapshot_extra_fee_per_km;
    NEW.snapshot_extra_umkm_fee := OLD.snapshot_extra_umkm_fee;
    NEW.snapshot_jekiy_share_percent := OLD.snapshot_jekiy_share_percent;
    NEW.snapshot_driver_share_percent := OLD.snapshot_driver_share_percent;
    NEW.customer_id := OLD.customer_id;
    NEW.order_code := OLD.order_code;
    NEW.created_at := OLD.created_at;

    IF NOT v_is_admin AND NOT v_is_system_rpc THEN
      IF OLD.driver_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Hanya admin atau driver yang ditugaskan yang dapat memperbarui pesanan ini.';
      END IF;

      -- Drivers can NEVER alter financial, service area, jastip quote, DP, or assignment fields directly
      NEW.driver_id := OLD.driver_id;
      NEW.driver_assigned_at := OLD.driver_assigned_at;
      NEW.driver_assigned_by := OLD.driver_assigned_by;
      NEW.route_distance_km := OLD.route_distance_km;
      NEW.route_duration_minutes := OLD.route_duration_minutes;
      NEW.routing_status := OLD.routing_status;
      NEW.routing_provider := OLD.routing_provider;
      NEW.total_umkm := OLD.total_umkm;
      NEW.product_subtotal := OLD.product_subtotal;
      NEW.jastip_service_fee := OLD.jastip_service_fee;
      NEW.jastip_fee_configured := OLD.jastip_fee_configured;
      NEW.service_area_status := OLD.service_area_status;
      NEW.service_area_id := OLD.service_area_id;
      NEW.service_area_name_snapshot := OLD.service_area_name_snapshot;
      NEW.service_area_review_status := OLD.service_area_review_status;
      NEW.service_area_reviewed_at := OLD.service_area_reviewed_at;
      NEW.service_area_reviewed_by := OLD.service_area_reviewed_by;
      NEW.service_area_review_note := OLD.service_area_review_note;
      NEW.actual_product_subtotal := OLD.actual_product_subtotal;
      NEW.actual_price_confirmed_at := OLD.actual_price_confirmed_at;
      NEW.actual_price_confirmed_by := OLD.actual_price_confirmed_by;
      NEW.buyer_price_approved_at := OLD.buyer_price_approved_at;
      NEW.buyer_price_approved_by := OLD.buyer_price_approved_by;
      NEW.purchase_receipt_storage_path := OLD.purchase_receipt_storage_path;
      NEW.purchase_receipt_file_name := OLD.purchase_receipt_file_name;
      NEW.purchase_receipt_mime_type := OLD.purchase_receipt_mime_type;
      NEW.purchase_receipt_uploaded_at := OLD.purchase_receipt_uploaded_at;
      NEW.shipping_confirmed := OLD.shipping_confirmed;
      NEW.shipping_confirmed_at := OLD.shipping_confirmed_at;
      NEW.shipping_confirmed_by := OLD.shipping_confirmed_by;
      NEW.payment_status := OLD.payment_status;
      NEW.settlement_status := OLD.settlement_status;
      NEW.settled_at := OLD.settled_at;
      NEW.final_payment_collected_at := OLD.final_payment_collected_at;
      NEW.dp_status := OLD.dp_status;
      NEW.dp_payment_method := OLD.dp_payment_method;
      NEW.dp_amount_submitted := OLD.dp_amount_submitted;
      NEW.dp_paid_at := OLD.dp_paid_at;
      NEW.dp_proof_storage_path := OLD.dp_proof_storage_path;
      NEW.dp_proof_file_name := OLD.dp_proof_file_name;
      NEW.dp_proof_mime_type := OLD.dp_proof_mime_type;
      NEW.dp_proof_uploaded_at := OLD.dp_proof_uploaded_at;
      NEW.dp_buyer_note := OLD.dp_buyer_note;
      NEW.dp_verified_at := OLD.dp_verified_at;
      NEW.dp_verified_by := OLD.dp_verified_by;
      NEW.dp_rejected_at := OLD.dp_rejected_at;
      NEW.dp_rejection_reason := OLD.dp_rejection_reason;
      NEW.products_availability_status := OLD.products_availability_status;
      NEW.products_checked_at := OLD.products_checked_at;
      NEW.products_checked_by := OLD.products_checked_by;
      NEW.products_availability_note := OLD.products_availability_note;
      NEW.dispatch_status := OLD.dispatch_status;
      NEW.dispatch_offer_expires_at := OLD.dispatch_offer_expires_at;
      NEW.dispatch_attempt_count := OLD.dispatch_attempt_count;
      NEW.issue_category := OLD.issue_category;
      NEW.issue_description := OLD.issue_description;
      NEW.issue_reported_at := OLD.issue_reported_at;
      NEW.issue_reported_by := OLD.issue_reported_by;
      NEW.issue_resolved_at := OLD.issue_resolved_at;
      NEW.whatsapp_confirmation_status := OLD.whatsapp_confirmation_status;
      NEW.whatsapp_opened_at := OLD.whatsapp_opened_at;
      NEW.whatsapp_sent_confirmed_at := OLD.whatsapp_sent_confirmed_at;
      NEW.whatsapp_sent_confirmed_by := OLD.whatsapp_sent_confirmed_by;
      NEW.whatsapp_send_count := OLD.whatsapp_send_count;
      NEW.driver_wa_notification_status := OLD.driver_wa_notification_status;
      NEW.driver_wa_opened_at := OLD.driver_wa_opened_at;
      NEW.driver_wa_sent_confirmed_at := OLD.driver_wa_sent_confirmed_at;
      NEW.driver_wa_sent_confirmed_by := OLD.driver_wa_sent_confirmed_by;
      NEW.driver_wa_send_count := OLD.driver_wa_send_count;

      IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF OLD.status = 'awaiting_driver_acceptance' THEN
          RAISE EXCEPTION 'Terima tugas terlebih dahulu sebelum memperbarui status pesanan.';
        END IF;

        IF NOT (
          (OLD.status IN ('confirmed', 'driver_assigned') AND NEW.status IN ('heading_to_umkm', 'picking_up')) OR
          (OLD.status IN ('heading_to_umkm', 'picking_up') AND NEW.status IN ('checking_availability', 'picked_up')) OR
          (OLD.status = 'dp_verified' AND NEW.status = 'purchasing') OR
          (OLD.status = 'purchasing' AND NEW.status = 'picked_up') OR
          (OLD.status = 'picked_up' AND NEW.status = 'delivering') OR
          (OLD.status = 'delivering' AND NEW.status = 'completed')
        ) THEN
          RAISE EXCEPTION 'Perubahan status dari % ke % tidak diizinkan untuk driver.', OLD.status, NEW.status;
        END IF;
      END IF;
    END IF;
  END IF;

  -- Authoritative DP 70% basis:
  -- * regular: product_subtotal
  -- * custom_jastip: actual_product_subtotal ONLY once driver has confirmed actual prices
  IF NEW.order_type = 'custom_jastip' THEN
    IF NEW.actual_product_subtotal IS NOT NULL THEN
      v_dp_basis_amount := GREATEST(0, NEW.actual_product_subtotal);
      v_dp_required := (v_dp_basis_amount > 30000);
    ELSE
      v_dp_basis_amount := 0;
      v_dp_required := false;
    END IF;
  ELSE
    v_dp_basis_amount := GREATEST(0, COALESCE(NEW.product_subtotal, 0));
    v_dp_required := (v_dp_basis_amount > 30000);
  END IF;

  IF v_dp_required THEN
    v_dp_amount := ROUND(v_dp_basis_amount * 0.70)::integer;
    v_remaining_product := v_dp_basis_amount - v_dp_amount;
  ELSE
    v_dp_amount := 0;
    v_remaining_product := v_dp_basis_amount;
  END IF;

  NEW.dp_required := v_dp_required;
  NEW.dp_percent := CASE WHEN v_dp_required THEN 70.00 ELSE 0.00 END;
  NEW.dp_amount := v_dp_amount;
  NEW.remaining_product_amount := v_remaining_product;

  IF TG_OP = 'INSERT' THEN
    NEW.dp_status := CASE
      WHEN NEW.order_type = 'custom_jastip' THEN 'waiting_availability'
      WHEN v_dp_required THEN 'waiting_availability'
      ELSE 'not_required'
    END;
  ELSIF NEW.order_type = 'regular' AND NOT v_dp_required THEN
    NEW.dp_status := 'not_required';
  ELSIF NEW.order_type = 'custom_jastip' AND NEW.actual_product_subtotal IS NOT NULL AND NOT v_dp_required THEN
    NEW.dp_status := 'not_required';
  END IF;

  -- Strict server-side gate for custom_jastip: buyer MUST approve actual price before purchase
  IF TG_OP = 'UPDATE'
     AND NEW.order_type = 'custom_jastip'
     AND NEW.buyer_price_approved_at IS NULL
     AND NEW.status IN ('purchasing', 'picked_up', 'delivering', 'completed')
     AND OLD.status IS DISTINCT FROM NEW.status THEN
    RAISE EXCEPTION 'Pembelian terkunci: pembeli belum menyetujui harga aktual Jastip Custom.';
  END IF;

  -- Strict server-side DP verification gate before purchasing/pickup/delivery/completion
  IF TG_OP = 'UPDATE'
     AND NEW.dp_required = true
     AND NEW.dp_status IS DISTINCT FROM 'verified'
     AND NEW.status IN ('purchasing', 'picked_up', 'delivering', 'completed')
     AND OLD.status IS DISTINCT FROM NEW.status THEN
    RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: DP 70%% belum diverifikasi oleh Admin.';
  END IF;

  -- Exact JEKIY shipping formula preserved 100% UNCHANGED
  -- (jastip_service_fee is strictly separated from total_shipping_fee and jekiy/driver shipping share)
  IF NEW.routing_status = 'calculated' AND NEW.route_distance_km IS NOT NULL THEN
    v_additional_dist := GREATEST(0, ROUND((NEW.route_distance_km - NEW.snapshot_base_distance_km)::numeric, 6));
    v_additional_km := CEIL(v_additional_dist)::integer;
    v_distance_fee := NEW.snapshot_base_fee + (v_additional_km * NEW.snapshot_extra_fee_per_km);
    v_umkm_extra_fee := GREATEST(0, NEW.total_umkm - 1) * NEW.snapshot_extra_umkm_fee;
    v_total_shipping := v_distance_fee + v_umkm_extra_fee;
    v_jekiy_share := ROUND(v_total_shipping * (NEW.snapshot_jekiy_share_percent / 100.0))::integer;
    v_driver_share := v_total_shipping - v_jekiy_share;

    NEW.additional_distance_km := v_additional_dist;
    NEW.additional_km_billed := v_additional_km;
    NEW.distance_fee := v_distance_fee;
    NEW.umkm_extra_fee := v_umkm_extra_fee;
    NEW.total_shipping_fee := v_total_shipping;
    NEW.jekiy_share := v_jekiy_share;
    NEW.driver_share := v_driver_share;
    NEW.total_estimated_payment :=
      v_dp_basis_amount + v_total_shipping + COALESCE(NEW.jastip_service_fee, 0);
    NEW.final_payment_due :=
      v_remaining_product + v_total_shipping + COALESCE(NEW.jastip_service_fee, 0);
  ELSE
    NEW.additional_distance_km := NULL;
    NEW.additional_km_billed := NULL;
    NEW.distance_fee := NULL;
    NEW.umkm_extra_fee := NULL;
    NEW.total_shipping_fee := NULL;
    NEW.jekiy_share := NULL;
    NEW.driver_share := NULL;
    NEW.total_estimated_payment := NULL;
    NEW.final_payment_due := NULL;
    IF NOT v_is_admin AND NOT v_is_system_rpc THEN
      NEW.shipping_confirmed := false;
    END IF;
  END IF;

  -- Server-side timestamps
  IF NEW.shipping_confirmed = true AND (TG_OP = 'INSERT' OR COALESCE(OLD.shipping_confirmed, false) = false) THEN
    NEW.shipping_confirmed_at := now();
    NEW.shipping_confirmed_by := auth.uid();
  ELSIF TG_OP = 'UPDATE' AND COALESCE(OLD.shipping_confirmed, false) = true AND NEW.shipping_confirmed = true THEN
    NEW.shipping_confirmed_at := OLD.shipping_confirmed_at;
    NEW.shipping_confirmed_by := OLD.shipping_confirmed_by;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.status IN ('heading_to_umkm', 'picking_up') AND OLD.heading_to_umkm_at IS NULL THEN
      NEW.heading_to_umkm_at := now();
    END IF;
    IF NEW.status = 'checking_availability' AND OLD.checking_availability_at IS NULL THEN
      NEW.checking_availability_at := now();
    END IF;
    IF NEW.status = 'purchasing' AND OLD.purchasing_at IS NULL THEN
      NEW.purchasing_at := now();
    END IF;
    IF NEW.status = 'picked_up' AND OLD.picked_up_at IS NULL THEN
      NEW.picked_up_at := now();
    END IF;
    IF NEW.status = 'delivering' AND OLD.delivering_at IS NULL THEN
      NEW.delivering_at := now();
    END IF;
    IF NEW.status = 'completed' AND OLD.completed_at IS NULL THEN
      NEW.completed_at := now();
      IF NEW.final_payment_collected_at IS NULL THEN
        NEW.final_payment_collected_at := now();
      END IF;
    END IF;
  END IF;

  -- WhatsApp audit timestamps (admin only)
  IF v_is_admin THEN
    IF NEW.whatsapp_confirmation_status = 'whatsapp_opened'
       AND (TG_OP = 'INSERT' OR OLD.whatsapp_confirmation_status IS DISTINCT FROM 'whatsapp_opened' OR NEW.whatsapp_send_count > OLD.whatsapp_send_count) THEN
      NEW.whatsapp_opened_at := now();
    END IF;
    IF NEW.whatsapp_confirmation_status = 'sent_confirmed'
       AND (TG_OP = 'INSERT' OR OLD.whatsapp_confirmation_status IS DISTINCT FROM 'sent_confirmed') THEN
      NEW.whatsapp_sent_confirmed_at := now();
      NEW.whatsapp_sent_confirmed_by := auth.uid();
    ELSIF TG_OP = 'UPDATE' AND OLD.whatsapp_confirmation_status = 'sent_confirmed' AND NEW.whatsapp_confirmation_status = 'sent_confirmed' THEN
      NEW.whatsapp_sent_confirmed_at := OLD.whatsapp_sent_confirmed_at;
      NEW.whatsapp_sent_confirmed_by := OLD.whatsapp_sent_confirmed_by;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.whatsapp_send_count < OLD.whatsapp_send_count THEN
      NEW.whatsapp_send_count := OLD.whatsapp_send_count;
    END IF;

    IF NEW.driver_wa_notification_status = 'whatsapp_opened'
       AND (TG_OP = 'INSERT' OR OLD.driver_wa_notification_status IS DISTINCT FROM 'whatsapp_opened' OR NEW.driver_wa_send_count > OLD.driver_wa_send_count) THEN
      NEW.driver_wa_opened_at := now();
    END IF;
    IF NEW.driver_wa_notification_status = 'sent_confirmed'
       AND (TG_OP = 'INSERT' OR OLD.driver_wa_notification_status IS DISTINCT FROM 'sent_confirmed') THEN
      NEW.driver_wa_sent_confirmed_at := now();
      NEW.driver_wa_sent_confirmed_by := auth.uid();
    ELSIF TG_OP = 'UPDATE' AND OLD.driver_wa_notification_status = 'sent_confirmed' AND NEW.driver_wa_notification_status = 'sent_confirmed' THEN
      NEW.driver_wa_sent_confirmed_at := OLD.driver_wa_sent_confirmed_at;
      NEW.driver_wa_sent_confirmed_by := OLD.driver_wa_sent_confirmed_by;
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.driver_wa_send_count < OLD.driver_wa_send_count THEN
      NEW.driver_wa_send_count := OLD.driver_wa_send_count;
    END IF;
  END IF;

  IF NEW.settlement_status = 'settled' AND (TG_OP = 'INSERT' OR OLD.settlement_status <> 'settled') THEN
    NEW.settled_at := now();
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_order_shipping_fields() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_orders_compute_shipping ON public.orders;
CREATE TRIGGER trg_orders_compute_shipping
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.compute_order_shipping_fields();

-- ----------------------------------------------------------------------------
-- 9. Update log_order_auto_created() for out-of-area Jastip Admin alert
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_order_auto_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.order_type = 'custom_jastip' THEN
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      'order_auto_created',
      NULL,
      NEW.status,
      CASE
        WHEN NEW.service_area_status = 'outside' THEN
          'Permintaan Jastip Custom Tempat di luar area layanan. Menunggu persetujuan Admin.'
        ELSE
          'Permintaan Jastip Custom Tempat masuk otomatis ke antrean pencarian driver (' || COALESCE(NEW.service_area_name_snapshot, 'Area aktif') || ').'
      END,
      NEW.customer_id
    );

    IF NEW.service_area_status = 'outside' THEN
      INSERT INTO public.admin_notifications (order_id, category, title, body)
      VALUES (
        NEW.id,
        'out_of_area_jastip',
        'Jastip Luar Area: ' || NEW.order_code,
        NEW.customer_name || ' meminta Jastip Custom di "' || COALESCE(NEW.pickup_place_name, NEW.pickup_address, 'Titik Peta') || '" (di luar wilayah layanan aktif). Mohon tinjau persetujuan.'
      );
    END IF;
  ELSE
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      'order_auto_created',
      NULL,
      NEW.status,
      CASE
        WHEN NEW.dp_required THEN
          'Pesanan masuk otomatis ke antrean driver (DP 70% sebesar Rp' || NEW.dp_amount || ' wajib setelah produk tersedia).'
        ELSE
          'Pesanan masuk otomatis ke antrean pencarian driver (tanpa DP).'
      END,
      NEW.customer_id
    );

    IF NEW.dp_required THEN
      INSERT INTO public.order_dp_verification_logs (
        order_id, event_type, amount, previous_status, new_status, notes, actor_id
      ) VALUES (
        NEW.id,
        'dp_required',
        NEW.dp_amount,
        NULL,
        NEW.dp_status,
        'Pesanan melebihi Rp30.000 — DP 70% dihitung dari harga produk saja (menunggu konfirmasi ketersediaan driver).',
        NEW.customer_id
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.log_order_auto_created() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_orders_log_auto_created ON public.orders;
CREATE TRIGGER trg_orders_log_auto_created
  AFTER INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.log_order_auto_created();

-- ----------------------------------------------------------------------------
-- 10. Update dispatch_order_to_nearest_driver()
--     - Supports BOTH regular (order_stops) & custom_jastip (pickup_lat/lng)
--     - Reads configurable offer_timeout_seconds from public.jastip_settings
--     - Blocks dispatch while custom_jastip awaits out-of-area Admin approval
--     - Uses FOR UPDATE SKIP LOCKED directly on driver_availability (safe)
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
  v_is_admin boolean;
  v_default_timeout integer;
  v_timeout integer;
  v_candidate_id uuid;
  v_candidate_name text;
  v_candidate_dist numeric(8,3);
  v_expires_at timestamptz;
  v_updated public.orders%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  v_is_admin := public.is_admin();

  SELECT COALESCE(offer_timeout_seconds, 90)
  INTO v_default_timeout
  FROM public.jastip_settings
  WHERE id = 1;

  v_timeout := GREATEST(30, LEAST(600, COALESCE(p_offer_timeout_seconds, v_default_timeout, 90)));

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF NOT v_is_admin
     AND v_order.customer_id IS DISTINCT FROM auth.uid()
     AND v_order.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda tidak memiliki akses untuk memproses pencarian driver pada pesanan ini.';
  END IF;

  -- Never auto-dispatch out-of-area custom jastip before Admin approves
  IF v_order.status IN ('completed', 'cancelled', 'issue_reported', 'awaiting_area_approval') THEN
    RETURN v_order;
  END IF;

  IF v_order.driver_id IS NOT NULL AND v_order.driver_accepted_at IS NOT NULL THEN
    RETURN v_order;
  END IF;

  IF v_order.status = 'awaiting_driver_acceptance'
     AND v_order.driver_id IS NOT NULL
     AND v_order.dispatch_offer_expires_at IS NOT NULL
     AND v_order.dispatch_offer_expires_at > now() THEN
    RETURN v_order;
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  IF v_order.driver_id IS NOT NULL AND v_order.status = 'awaiting_driver_acceptance' THEN
    UPDATE public.order_assignments
    SET is_active = false,
        offer_status = 'expired',
        responded_at = now(),
        unassigned_at = now(),
        change_reason = 'Batas waktu penerimaan penawaran habis.'
    WHERE order_id = p_order_id
      AND is_active = true;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'driver_offer_expired',
      v_order.driver_id::text,
      NULL,
      'Penawaran kepada driver sebelumnya kedaluwarsa. Mencari driver berikutnya.',
      auth.uid()
    );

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
        WHEN da.last_latitude IS NOT NULL AND da.last_longitude IS NOT NULL AND EXISTS (SELECT 1 FROM stop_coords) THEN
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
      CASE WHEN da.last_latitude IS NOT NULL AND da.last_longitude IS NOT NULL AND EXISTS (SELECT 1 FROM stop_coords) THEN 0 ELSE 1 END ASC,
      score_km ASC NULLS LAST,
      da.updated_at DESC
  LOOP
    PERFORM 1
    FROM public.driver_availability da_lock
    WHERE da_lock.driver_id = v_candidate_id
      AND da_lock.availability_status = 'available'
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
      EXIT;
    ELSE
      v_candidate_id := NULL;
    END IF;
  END LOOP;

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
      auth.uid()
    );

    -- Avoid flooding duplicate unread alerts for the same order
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
    auth.uid()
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
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_order_to_nearest_driver(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dispatch_order_to_nearest_driver(uuid, integer) TO authenticated;

-- ----------------------------------------------------------------------------
-- 11. RPC: Admin reviews out-of-area Jastip Custom request
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_jastip_service_area_as_admin(
  p_order_id uuid,
  p_decision text,
  p_note text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat meninjau permintaan luar area layanan.';
  END IF;

  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Keputusan peninjauan area tidak valid.';
  END IF;

  IF p_decision = 'reject' AND NULLIF(trim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'Alasan penolakan wajib diisi agar pembeli memahami alasannya.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF v_order.order_type <> 'custom_jastip' THEN
    RAISE EXCEPTION 'Peninjauan area hanya berlaku untuk pesanan Jastip Custom Tempat.';
  END IF;

  IF v_order.service_area_review_status <> 'pending' THEN
    RAISE EXCEPTION 'Permintaan area layanan untuk pesanan ini sudah ditinjau.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  IF p_decision = 'approve' THEN
    UPDATE public.orders
    SET service_area_review_status = 'approved',
        service_area_reviewed_at = now(),
        service_area_reviewed_by = auth.uid(),
        service_area_review_note = NULLIF(trim(p_note), ''),
        status = 'waiting_driver',
        dispatch_status = 'searching'
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'area_review_approved',
      'awaiting_area_approval',
      'waiting_driver',
      COALESCE(NULLIF(trim(p_note), ''), 'Permintaan luar area disetujui Admin. Sistem mulai mencari driver terdekat.'),
      auth.uid()
    );

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN public.dispatch_order_to_nearest_driver(p_order_id, NULL);
  ELSE
    UPDATE public.orders
    SET service_area_review_status = 'rejected',
        service_area_reviewed_at = now(),
        service_area_reviewed_by = auth.uid(),
        service_area_review_note = trim(p_note),
        status = 'cancelled'
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'area_review_rejected',
      'awaiting_area_approval',
      'cancelled',
      'Permintaan luar area ditolak Admin: ' || trim(p_note),
      auth.uid()
    );

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN v_updated;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.review_jastip_service_area_as_admin(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_jastip_service_area_as_admin(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 12. RPC: Driver submits/updates actual item availability & prices (Jastip)
--     Recalculates DP 70% strictly from actual_product_subtotal!
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_submit_jastip_quote(
  p_order_id uuid,
  p_items jsonb,
  p_note text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
  v_item_payload jsonb;
  v_item_id uuid;
  v_status text;
  v_found_qty integer;
  v_unit_price integer;
  v_item_note text;
  v_existing_qty integer;
  v_actual_subtotal integer := 0;
  v_total_items integer := 0;
  v_unavail_items integer := 0;
  v_partial_items integer := 0;
  v_prev_dp_amount integer;
  v_prev_actual_subtotal integer;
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

  IF v_order.order_type <> 'custom_jastip' THEN
    RAISE EXCEPTION 'Pengiriman harga aktual hanya berlaku untuk pesanan Jastip Custom Tempat.';
  END IF;

  IF v_order.driver_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya driver yang ditugaskan yang dapat mengirim harga aktual pesanan ini.';
  END IF;

  IF v_order.status NOT IN (
    'driver_assigned',
    'heading_to_umkm',
    'checking_availability',
    'awaiting_price_confirmation',
    'awaiting_dp_payment',
    'picking_up'
  ) THEN
    RAISE EXCEPTION 'Pembaruan harga aktual tidak dapat dilakukan pada status %.', v_order.status;
  END IF;

  -- Block silent price changes after buyer submitted proof or Admin verified DP
  IF v_order.dp_status IN ('pending_verification', 'verified') THEN
    RAISE EXCEPTION 'Harga tidak dapat diubah setelah bukti DP dikirim atau diverifikasi. Hubungi Admin jika terjadi kendala.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Daftar konfirmasi barang wajib diisi.';
  END IF;

  v_prev_dp_amount := COALESCE(v_order.dp_amount, 0);
  v_prev_actual_subtotal := v_order.actual_product_subtotal;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  FOR v_item_payload IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_item_id := (v_item_payload->>'id')::uuid;
    v_status := COALESCE(v_item_payload->>'availability_status', 'available');
    v_found_qty := GREATEST(0, COALESCE((v_item_payload->>'found_quantity')::integer, 0));
    v_unit_price := CASE
      WHEN v_item_payload->>'actual_unit_price' IS NULL OR v_item_payload->>'actual_unit_price' = '' THEN NULL
      ELSE GREATEST(0, ROUND((v_item_payload->>'actual_unit_price')::numeric)::integer)
    END;
    v_item_note := NULLIF(trim(COALESCE(v_item_payload->>'driver_item_note', '')), '');

    IF v_status NOT IN ('available', 'partial', 'unavailable') THEN
      RAISE EXCEPTION 'Status ketersediaan barang tidak valid: %', v_status;
    END IF;

    SELECT quantity INTO v_existing_qty
    FROM public.custom_jastip_items
    WHERE id = v_item_id AND order_id = p_order_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Barang jastip tidak ditemukan pada pesanan ini.';
    END IF;

    IF v_status = 'unavailable' THEN
      v_found_qty := 0;
      v_unit_price := COALESCE(v_unit_price, 0);
    ELSIF v_status = 'available' THEN
      IF v_found_qty <= 0 THEN v_found_qty := v_existing_qty; END IF;
      IF v_unit_price IS NULL THEN
        RAISE EXCEPTION 'Harga satuan aktual wajib diisi untuk barang yang tersedia.';
      END IF;
    ELSIF v_status = 'partial' THEN
      IF v_found_qty <= 0 OR v_found_qty >= v_existing_qty THEN
        v_found_qty := LEAST(GREATEST(1, v_found_qty), GREATEST(1, v_existing_qty - 1));
      END IF;
      IF v_unit_price IS NULL THEN
        RAISE EXCEPTION 'Harga satuan aktual wajib diisi untuk barang yang ditemukan sebagian.';
      END IF;
    END IF;

    UPDATE public.custom_jastip_items
    SET availability_status = v_status,
        found_quantity = v_found_qty,
        actual_unit_price = v_unit_price,
        actual_line_total = CASE WHEN v_status = 'unavailable' THEN 0 ELSE v_found_qty * COALESCE(v_unit_price, 0) END,
        driver_item_note = v_item_note,
        updated_at = now()
    WHERE id = v_item_id AND order_id = p_order_id;
  END LOOP;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE availability_status = 'unavailable'),
    COUNT(*) FILTER (WHERE availability_status = 'partial'),
    COALESCE(SUM(actual_line_total), 0)
  INTO v_total_items, v_unavail_items, v_partial_items, v_actual_subtotal
  FROM public.custom_jastip_items
  WHERE order_id = p_order_id;

  IF v_total_items = 0 OR v_unavail_items = v_total_items THEN
    UPDATE public.orders
    SET products_availability_status = 'unavailable',
        products_checked_at = now(),
        products_checked_by = auth.uid(),
        products_availability_note = COALESCE(NULLIF(trim(p_note), ''), 'Semua barang permintaan tidak ditemukan di lokasi.'),
        checking_availability_at = COALESCE(checking_availability_at, now()),
        actual_product_subtotal = 0,
        buyer_price_approved_at = NULL,
        buyer_price_approved_by = NULL,
        status = 'issue_reported',
        issue_category = 'product_unavailable',
        issue_description = COALESCE(NULLIF(trim(p_note), ''), 'Semua barang permintaan jastip tidak tersedia di lokasi.'),
        issue_reported_at = now(),
        issue_reported_by = auth.uid()
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'products_unavailable',
      v_order.status,
      'issue_reported',
      'Seluruh barang Jastip tidak ditemukan: ' || COALESCE(NULLIF(trim(p_note), ''), 'Stok kosong.'),
      auth.uid()
    );

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id,
      'product_unavailable',
      'Barang Jastip Tidak Ditemukan: ' || v_order.order_code,
      'Driver melaporkan semua barang permintaan pada Jastip Custom tidak tersedia di lokasi.'
    );
  ELSE
    UPDATE public.orders
    SET products_availability_status = CASE WHEN (v_unavail_items > 0 OR v_partial_items > 0) THEN 'partial' ELSE 'available' END,
        products_checked_at = now(),
        products_checked_by = auth.uid(),
        products_availability_note = NULLIF(trim(p_note), ''),
        checking_availability_at = COALESCE(checking_availability_at, now()),
        actual_product_subtotal = v_actual_subtotal,
        actual_price_confirmed_at = now(),
        actual_price_confirmed_by = auth.uid(),
        buyer_price_approved_at = NULL,
        buyer_price_approved_by = NULL,
        dp_status = CASE WHEN v_actual_subtotal > 30000 THEN 'waiting_availability' ELSE 'not_required' END,
        status = 'awaiting_price_confirmation'
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      CASE WHEN v_prev_actual_subtotal IS NOT NULL THEN 'jastip_price_recalculated' ELSE 'jastip_price_proposed' END,
      v_order.status,
      'awaiting_price_confirmation',
      'Driver mengonfirmasi ketersediaan (' || (v_total_items - v_unavail_items) || '/' || v_total_items ||
        ' barang) dengan harga aktual Rp' || v_actual_subtotal ||
        CASE WHEN v_updated.dp_required THEN ' — estimasi DP 70%: Rp' || v_updated.dp_amount || '.' ELSE ' — tanpa DP.' END,
      auth.uid()
    );

    IF v_updated.dp_required AND (v_prev_actual_subtotal IS NULL OR v_prev_dp_amount <> v_updated.dp_amount) THEN
      INSERT INTO public.order_dp_verification_logs (
        order_id, event_type, amount, previous_status, new_status, notes, actor_id
      ) VALUES (
        p_order_id,
        CASE WHEN v_prev_actual_subtotal IS NULL THEN 'dp_required' ELSE 'dp_recalculated' END,
        v_updated.dp_amount,
        v_order.dp_status,
        v_updated.dp_status,
        'DP 70% dihitung dari harga aktual Rp' || v_actual_subtotal ||
          CASE WHEN v_prev_actual_subtotal IS NOT NULL THEN ' (sebelumnya Rp' || v_prev_actual_subtotal || ').' ELSE '.' END,
        auth.uid()
      );
    END IF;
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_submit_jastip_quote(uuid, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.driver_submit_jastip_quote(uuid, jsonb, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 13. RPC: Buyer approves Jastip actual price quote (unlocks DP or purchasing)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.buyer_approve_jastip_price(
  p_order_id uuid
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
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

  IF v_order.order_type <> 'custom_jastip' THEN
    RAISE EXCEPTION 'Persetujuan harga hanya berlaku untuk pesanan Jastip Custom Tempat.';
  END IF;

  IF v_order.customer_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya pembeli pemilik pesanan yang dapat menyetujui harga aktual.';
  END IF;

  IF v_order.status <> 'awaiting_price_confirmation' OR v_order.actual_product_subtotal IS NULL THEN
    RAISE EXCEPTION 'Belum ada penawaran harga aktual yang menunggu persetujuan.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  UPDATE public.orders
  SET buyer_price_approved_at = now(),
      buyer_price_approved_by = auth.uid(),
      dp_status = CASE WHEN actual_product_subtotal > 30000 THEN 'awaiting_payment' ELSE 'not_required' END,
      status = CASE WHEN actual_product_subtotal > 30000 THEN 'awaiting_dp_payment' ELSE 'purchasing' END,
      purchasing_at = CASE WHEN actual_product_subtotal <= 30000 THEN COALESCE(purchasing_at, now()) ELSE purchasing_at END
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'jastip_price_approved',
    'awaiting_price_confirmation',
    v_updated.status,
    CASE
      WHEN v_updated.dp_required THEN
        'Pembeli menyetujui harga aktual Rp' || v_updated.actual_product_subtotal || '. Menunggu pembayaran DP 70% sebesar Rp' || v_updated.dp_amount || '.'
      ELSE
        'Pembeli menyetujui harga aktual Rp' || v_updated.actual_product_subtotal || ' (tanpa DP). Driver dapat melanjutkan pembelian.'
    END,
    auth.uid()
  );

  IF v_order.driver_id IS NOT NULL THEN
    INSERT INTO public.driver_notifications (driver_id, order_id, title, body)
    VALUES (
      v_order.driver_id,
      p_order_id,
      'Harga Disetujui Pembeli: ' || v_order.order_code,
      CASE
        WHEN v_updated.dp_required THEN
          'Pembeli menyetujui harga Rp' || v_updated.actual_product_subtotal || '. Tunggu verifikasi DP 70% sebelum membeli barang.'
        ELSE
          'Pembeli menyetujui harga Rp' || v_updated.actual_product_subtotal || ' (tanpa DP). Silakan beli barang.'
      END
    );
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.buyer_approve_jastip_price(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.buyer_approve_jastip_price(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 14. RPC: Driver attaches purchase receipt photo (jastip-assets bucket)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_upload_jastip_receipt(
  p_order_id uuid,
  p_storage_path text,
  p_file_name text,
  p_mime_type text
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  IF NULLIF(trim(p_storage_path), '') IS NULL
     OR p_storage_path LIKE '%..%'
     OR split_part(p_storage_path, '/', 1) <> auth.uid()::text THEN
    RAISE EXCEPTION 'Lokasi berkas bukti pembelian tidak valid.';
  END IF;

  IF p_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') THEN
    RAISE EXCEPTION 'Format bukti pembelian harus berupa JPEG, PNG, WebP, atau PDF.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF v_order.driver_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya driver yang ditugaskan yang dapat mengunggah bukti pembelian.';
  END IF;

  IF v_order.dp_required = true AND v_order.dp_status <> 'verified' THEN
    RAISE EXCEPTION 'Bukti pembelian baru dapat diunggah setelah DP 70%% diverifikasi.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  UPDATE public.orders
  SET purchase_receipt_storage_path = trim(p_storage_path),
      purchase_receipt_file_name = left(COALESCE(NULLIF(trim(p_file_name), ''), 'struk-pembelian'), 180),
      purchase_receipt_mime_type = p_mime_type,
      purchase_receipt_uploaded_at = now()
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'receipt_uploaded',
    NULL,
    v_updated.status,
    'Driver mengunggah bukti pembelian barang.',
    auth.uid()
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_upload_jastip_receipt(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.driver_upload_jastip_receipt(uuid, text, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 15. Update submit_order_dp_proof() to enforce buyer price approval on Jastip
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_order_dp_proof(
  p_order_id uuid,
  p_proof_storage_path text,
  p_proof_file_name text,
  p_proof_mime_type text,
  p_payment_method text,
  p_buyer_note text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
  v_is_resubmit boolean;
  v_prev_dp_status text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  IF p_payment_method NOT IN ('bank_transfer', 'qris') THEN
    RAISE EXCEPTION 'Metode pembayaran DP tidak valid.';
  END IF;

  IF NULLIF(trim(p_proof_storage_path), '') IS NULL
     OR p_proof_storage_path LIKE '%..%'
     OR split_part(p_proof_storage_path, '/', 1) <> auth.uid()::text THEN
    RAISE EXCEPTION 'Lokasi berkas bukti DP tidak valid.';
  END IF;

  IF p_proof_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') THEN
    RAISE EXCEPTION 'Format bukti DP harus berupa JPEG, PNG, WebP, atau PDF.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF v_order.customer_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Hanya pembeli pemilik pesanan yang dapat mengunggah bukti DP.';
  END IF;

  IF NOT COALESCE(v_order.dp_required, false) THEN
    RAISE EXCEPTION 'Pesanan ini tidak mewajibkan pembayaran DP.';
  END IF;

  IF v_order.order_type = 'custom_jastip' THEN
    IF v_order.products_availability_status NOT IN ('available', 'partial')
       OR v_order.buyer_price_approved_at IS NULL THEN
      RAISE EXCEPTION 'Setujui harga aktual dari driver terlebih dahulu sebelum mengunggah bukti DP.';
    END IF;
  ELSIF v_order.products_availability_status <> 'available' THEN
    RAISE EXCEPTION 'Pembayaran DP baru dibuka setelah driver memastikan produk tersedia di UMKM.';
  END IF;

  IF v_order.dp_status = 'pending_verification' THEN
    RAISE EXCEPTION 'Bukti DP Anda sedang menunggu verifikasi Admin.';
  END IF;

  IF v_order.dp_status = 'verified' THEN
    RAISE EXCEPTION 'Pembayaran DP untuk pesanan ini sudah terverifikasi.';
  END IF;

  IF v_order.dp_status NOT IN ('awaiting_payment', 'rejected') THEN
    RAISE EXCEPTION 'Pembayaran DP tidak dapat dikirim pada status saat ini.';
  END IF;

  v_prev_dp_status := v_order.dp_status;
  v_is_resubmit := (v_order.dp_status = 'rejected');

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  UPDATE public.orders
  SET dp_status = 'pending_verification',
      dp_payment_method = p_payment_method,
      dp_amount_submitted = v_order.dp_amount,
      dp_paid_at = now(),
      dp_proof_storage_path = trim(p_proof_storage_path),
      dp_proof_file_name = left(COALESCE(NULLIF(trim(p_proof_file_name), ''), 'bukti-dp'), 180),
      dp_proof_mime_type = p_proof_mime_type,
      dp_proof_uploaded_at = now(),
      dp_buyer_note = NULLIF(trim(p_buyer_note), ''),
      dp_rejection_reason = NULL,
      status = 'dp_pending_verification'
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_dp_verification_logs (
    order_id, event_type, payment_method, amount, proof_storage_path, previous_status, new_status, notes, actor_id
  ) VALUES (
    p_order_id,
    CASE WHEN v_is_resubmit THEN 'dp_resubmitted' ELSE 'dp_proof_submitted' END,
    p_payment_method,
    v_order.dp_amount,
    trim(p_proof_storage_path),
    v_prev_dp_status,
    'pending_verification',
    COALESCE(NULLIF(trim(p_buyer_note), ''), 'Pembeli mengunggah bukti pembayaran DP 70%.'),
    auth.uid()
  );

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'dp_proof_submitted',
    v_order.status,
    'dp_pending_verification',
    'Pembeli mengunggah bukti DP 70% sebesar Rp' || v_order.dp_amount ||
      ' (' || CASE WHEN p_payment_method = 'qris' THEN 'QRIS' ELSE 'Transfer Bank' END || '). Menunggu verifikasi Admin.',
    auth.uid()
  );

  INSERT INTO public.admin_notifications (order_id, category, title, body)
  VALUES (
    p_order_id,
    'dp_pending_verification',
    'Verifikasi DP 70%: ' || v_order.order_code,
    v_order.customer_name || ' mengunggah bukti DP Rp' || v_order.dp_amount ||
      ' (' || CASE WHEN p_payment_method = 'qris' THEN 'QRIS' ELSE 'Transfer Bank' END || '). Mohon periksa dan verifikasi.'
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_order_dp_proof(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_order_dp_proof(uuid, text, text, text, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 16. Expand resolve_order_issue_as_admin() allowed target statuses
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_order_issue_as_admin(
  p_order_id uuid,
  p_next_status text,
  p_note text
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat menyelesaikan kendala pesanan.';
  END IF;

  IF p_next_status NOT IN (
    'waiting_driver',
    'awaiting_area_approval',
    'driver_assigned',
    'checking_availability',
    'awaiting_price_confirmation',
    'awaiting_dp_payment',
    'cancelled'
  ) THEN
    RAISE EXCEPTION 'Status penyelesaian kendala tidak valid.';
  END IF;

  IF NULLIF(trim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'Catatan penyelesaian wajib diisi.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  UPDATE public.orders
  SET status = p_next_status,
      issue_resolved_at = now(),
      issue_category = NULL,
      issue_description = NULL,
      driver_id = CASE WHEN p_next_status IN ('waiting_driver', 'awaiting_area_approval') THEN NULL ELSE driver_id END,
      driver_accepted_at = CASE WHEN p_next_status IN ('waiting_driver', 'awaiting_area_approval') THEN NULL ELSE driver_accepted_at END,
      dispatch_status = CASE WHEN p_next_status = 'waiting_driver' THEN 'searching' ELSE dispatch_status END
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'issue_resolved',
    v_order.status,
    p_next_status,
    'Kendala diselesaikan Admin: ' || trim(p_note),
    auth.uid()
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_order_issue_as_admin(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_order_issue_as_admin(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 17. Admin RPC: Manage Jastip settings & driver offer timeout
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_jastip_settings_as_admin(
  p_is_configured boolean,
  p_jastip_service_fee integer,
  p_offer_timeout_seconds integer,
  p_notes text DEFAULT NULL
)
RETURNS public.jastip_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.jastip_settings%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat memperbarui konfigurasi Jastip & timeout driver.';
  END IF;

  IF p_offer_timeout_seconds IS NULL OR p_offer_timeout_seconds < 30 OR p_offer_timeout_seconds > 600 THEN
    RAISE EXCEPTION 'Waktu respons driver harus antara 30 hingga 600 detik.';
  END IF;

  IF p_is_configured = true AND (p_jastip_service_fee IS NULL OR p_jastip_service_fee < 0) THEN
    RAISE EXCEPTION 'Nominal biaya layanan Jastip wajib diisi jika status tarif diaktifkan.';
  END IF;

  INSERT INTO public.jastip_settings (
    id, is_configured, jastip_service_fee, offer_timeout_seconds, notes, updated_at, updated_by
  )
  VALUES (
    1,
    COALESCE(p_is_configured, false),
    CASE WHEN COALESCE(p_is_configured, false) THEN p_jastip_service_fee ELSE NULL END,
    p_offer_timeout_seconds,
    NULLIF(trim(p_notes), ''),
    now(),
    auth.uid()
  )
  ON CONFLICT (id) DO UPDATE
  SET is_configured = EXCLUDED.is_configured,
      jastip_service_fee = EXCLUDED.jastip_service_fee,
      offer_timeout_seconds = EXCLUDED.offer_timeout_seconds,
      notes = EXCLUDED.notes,
      updated_at = now(),
      updated_by = auth.uid()
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_jastip_settings_as_admin(boolean, integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_jastip_settings_as_admin(boolean, integer, integer, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 18. RLS & least-privilege GRANTs for NEW tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.service_areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jastip_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_jastip_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.service_areas FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.service_areas TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON TABLE public.service_areas TO authenticated;

REVOKE ALL ON TABLE public.jastip_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.jastip_settings TO anon, authenticated;
GRANT UPDATE ON TABLE public.jastip_settings TO authenticated;

REVOKE ALL ON TABLE public.custom_jastip_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.custom_jastip_items TO authenticated;

DROP POLICY IF EXISTS "service_areas_select_all" ON public.service_areas;
CREATE POLICY "service_areas_select_all"
  ON public.service_areas
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "service_areas_admin_write" ON public.service_areas;
CREATE POLICY "service_areas_admin_write"
  ON public.service_areas
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "jastip_settings_select_all" ON public.jastip_settings;
CREATE POLICY "jastip_settings_select_all"
  ON public.jastip_settings
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "jastip_settings_admin_update" ON public.jastip_settings;
CREATE POLICY "jastip_settings_admin_update"
  ON public.jastip_settings
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "custom_jastip_items_select_scoped" ON public.custom_jastip_items;
CREATE POLICY "custom_jastip_items_select_scoped"
  ON public.custom_jastip_items
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = custom_jastip_items.order_id
        AND (o.customer_id = auth.uid() OR o.driver_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS "custom_jastip_items_insert_owner" ON public.custom_jastip_items;
CREATE POLICY "custom_jastip_items_insert_owner"
  ON public.custom_jastip_items
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = custom_jastip_items.order_id
        AND o.customer_id = auth.uid()
        AND o.order_type = 'custom_jastip'
    )
  );

-- ----------------------------------------------------------------------------
-- 19. Add new tables to Supabase Realtime publication idempotently
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_table text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_table IN ARRAY ARRAY[
      'orders',
      'driver_notifications',
      'order_activity_logs',
      'order_dp_verification_logs',
      'admin_notifications',
      'order_assignments',
      'custom_jastip_items',
      'service_areas',
      'jastip_settings'
    ]
    LOOP
      IF to_regclass('public.' || v_table) IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
           FROM pg_publication_tables
           WHERE pubname = 'supabase_realtime'
             AND schemaname = 'public'
             AND tablename = v_table
         ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
      END IF;
    END LOOP;
  END IF;
END
$$;

COMMIT;
