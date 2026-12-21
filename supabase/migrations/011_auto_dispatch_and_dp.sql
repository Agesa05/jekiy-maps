-- ============================================================================
-- JEKIY — Migration 011: Automatic Order Intake, Nearest-Driver Auto-Dispatch,
-- 9-Step Driver Fulfillment Workflow, 70% DP Rule & Exception Notifications
--
-- Prerequisites:
--   - Migrations 001–010 already applied (especially 006 shipping/orders,
--     008 driver assignment/tracking, 009 commission settings/deposits, and
--     010 static QRIS configuration).
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Strictly additive; does NOT drop tables or delete/alter existing data
--   - Does NOT modify existing shipping fee or 10%/90% revenue split formulas
--   - Does NOT modify existing driver commission (009) or QRIS deposit (010)
--     tables/formulas
--   - Does NOT modify existing RLS policies on profiles, umkm, locations,
--     categories, business_hours, menus, shipping_settings, orders,
--     order_stops, order_items, order_communication_logs, commission_settings,
--     driver_daily_deposits, or driver_commission_entries
--   - Server-side authoritative triggers & SECURITY DEFINER RPCs with FOR UPDATE
--     row locking prevent double-dispatch, double-DP-verification, and bypassed
--     DP gates before purchasing/pickup/delivery
--   - Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extend public.driver_availability with GPS coordinates (nearest dispatch)
-- ----------------------------------------------------------------------------
ALTER TABLE public.driver_availability
  ADD COLUMN IF NOT EXISTS last_latitude double precision,
  ADD COLUMN IF NOT EXISTS last_longitude double precision,
  ADD COLUMN IF NOT EXISTS location_updated_at timestamptz;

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
END
$$;

-- ----------------------------------------------------------------------------
-- 2. Extend public.orders with DP 70%, availability, dispatch & issue columns
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  -- DP 70% calculation snapshot (product_subtotal ONLY, excludes shipping)
  ADD COLUMN IF NOT EXISTS dp_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS dp_percent numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dp_amount integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS remaining_product_amount integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS final_payment_due integer,
  ADD COLUMN IF NOT EXISTS final_payment_collected_at timestamptz,

  -- DP payment & manual Admin verification lifecycle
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

  -- Driver product availability confirmation step
  ADD COLUMN IF NOT EXISTS products_availability_status text NOT NULL DEFAULT 'unchecked',
  ADD COLUMN IF NOT EXISTS products_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS products_checked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS products_availability_note text,

  -- Automatic nearest-driver dispatch metadata
  ADD COLUMN IF NOT EXISTS dispatch_status text NOT NULL DEFAULT 'searching',
  ADD COLUMN IF NOT EXISTS dispatch_offer_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispatch_attempt_count integer NOT NULL DEFAULT 0,

  -- Exception / issue reporting
  ADD COLUMN IF NOT EXISTS issue_category text,
  ADD COLUMN IF NOT EXISTS issue_description text,
  ADD COLUMN IF NOT EXISTS issue_reported_at timestamptz,
  ADD COLUMN IF NOT EXISTS issue_reported_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS issue_resolved_at timestamptz,

  -- Additional fulfillment stage timestamps
  ADD COLUMN IF NOT EXISTS checking_availability_at timestamptz,
  ADD COLUMN IF NOT EXISTS purchasing_at timestamptz;

-- Backfill DP snapshot fields safely for existing orders (no data deleted)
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
        END) + total_shipping_fee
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
  WHERE dp_amount = 0
    AND remaining_product_amount = 0
    AND product_subtotal > 0
    AND dp_status = 'not_required';

  IF v_was_enabled THEN
    ALTER TABLE public.orders ENABLE TRIGGER trg_orders_compute_shipping;
  END IF;
END
$$;

-- Expand lifecycle status CHECK + add new column CHECK constraints idempotently
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  -- Drop any existing status CHECK constraint so we can extend it safely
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
        -- New automatic intake & dispatch lifecycle
        'waiting_driver',
        'awaiting_driver_acceptance',
        'heading_to_umkm',
        'checking_availability',
        'awaiting_dp_payment',
        'dp_pending_verification',
        'dp_verified',
        'purchasing',
        'picked_up',
        'delivering',
        'completed',
        'issue_reported',
        'cancelled',
        -- Legacy statuses kept strictly for backward compatibility
        'awaiting_admin_confirmation',
        'confirmed',
        'driver_assigned',
        'picking_up'
      )
    );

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
    WHERE conname = 'chk_orders_products_availability'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_products_availability
      CHECK (products_availability_status IN ('unchecked', 'available', 'unavailable'));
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
-- 3. Extend public.order_assignments for offer/accept/reject/expiry history
--    (Reuses existing idx_order_assignments_one_active partial UNIQUE index!)
-- ----------------------------------------------------------------------------
ALTER TABLE public.order_assignments
  ADD COLUMN IF NOT EXISTS offer_status text NOT NULL DEFAULT 'accepted',
  ADD COLUMN IF NOT EXISTS offer_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS responded_at timestamptz,
  ADD COLUMN IF NOT EXISTS distance_to_pickup_km numeric(8,3),
  ADD COLUMN IF NOT EXISTS rejection_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_order_assignments_offer_status'
      AND conrelid = 'public.order_assignments'::regclass
  ) THEN
    ALTER TABLE public.order_assignments
      ADD CONSTRAINT chk_order_assignments_offer_status
      CHECK (offer_status IN ('offered', 'accepted', 'rejected', 'expired', 'reassigned', 'cancelled', 'completed'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_order_assignments_offer_expiry
  ON public.order_assignments(offer_status, offer_expires_at)
  WHERE is_active = true;

-- ----------------------------------------------------------------------------
-- 4. Expand public.order_activity_logs.activity_type CHECK constraint
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_act_constraint text;
BEGIN
  IF to_regclass('public.order_activity_logs') IS NOT NULL THEN
    FOR v_act_constraint IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = 'public.order_activity_logs'::regclass
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%activity_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.order_activity_logs DROP CONSTRAINT %I', v_act_constraint);
    END LOOP;

    ALTER TABLE public.order_activity_logs
      ADD CONSTRAINT chk_order_activity_logs_type
      CHECK (
        activity_type IN (
          'order_confirmed',
          'order_auto_created',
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
          'dp_proof_submitted',
          'dp_verified',
          'dp_rejected',
          'issue_reported',
          'issue_resolved',
          'final_payment_collected',
          'status_changed',
          'order_completed',
          'whatsapp_notification'
        )
      );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 5. New table: public.order_dp_verification_logs (append-only DP audit trail)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_dp_verification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN ('dp_required', 'dp_proof_submitted', 'dp_verified', 'dp_rejected', 'dp_resubmitted')
  ),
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

-- ----------------------------------------------------------------------------
-- 6. New table: public.admin_notifications (exception & operational alerts)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (
    category IN (
      'no_driver',
      'driver_rejected_timeout',
      'product_unavailable',
      'dp_pending_verification',
      'dp_payment_issue',
      'address_issue',
      'other'
    )
  ),
  title text NOT NULL,
  body text NOT NULL,
  is_read boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_notifications_unread
  ON public.admin_notifications(is_read, created_at DESC);

-- Guard updates so only read flags can change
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

-- ----------------------------------------------------------------------------
-- 7. Private Storage bucket: dp-proofs (buyer DP transfer/QRIS proof uploads)
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'dp-proofs',
  'dp-proofs',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

DROP POLICY IF EXISTS "dp_proofs_insert_owner" ON storage.objects;
CREATE POLICY "dp_proofs_insert_owner"
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'dp-proofs'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "dp_proofs_select_owner_or_admin" ON storage.objects;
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

DROP POLICY IF EXISTS "dp_proofs_delete_admin" ON storage.objects;
CREATE POLICY "dp_proofs_delete_admin"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'dp-proofs'
    AND public.is_admin()
  );

-- ----------------------------------------------------------------------------
-- 8. Pure Haversine GPS distance helper (kilometers)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.haversine_distance_km(
  p_lat1 double precision,
  p_lng1 double precision,
  p_lat2 double precision,
  p_lng2 double precision
)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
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

-- ----------------------------------------------------------------------------
-- 9. Update compute_order_shipping_fields()
--    - Exact JEKIY shipping fee & 10%/90% revenue split 100% UNCHANGED
--    - Authoritative DP 70% calculation (product_subtotal > 30000)
--    - Automatic initial status 'waiting_driver' on non-admin INSERT
--    - Strict DP gate blocking purchasing/picked_up/delivering/completed
--      until Admin verifies DP when dp_required = true
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_order_shipping_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_settings public.shipping_settings%ROWTYPE;
  v_additional_dist numeric(8,3);
  v_additional_km integer;
  v_distance_fee integer;
  v_umkm_extra_fee integer;
  v_total_shipping integer;
  v_jekiy_share integer;
  v_driver_share integer;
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

    NEW.snapshot_base_distance_km := v_settings.base_distance_km;
    NEW.snapshot_base_fee := v_settings.base_fee;
    NEW.snapshot_extra_fee_per_km := v_settings.extra_fee_per_km;
    NEW.snapshot_extra_umkm_fee := v_settings.extra_umkm_fee;
    NEW.snapshot_jekiy_share_percent := v_settings.jekiy_share_percent;
    NEW.snapshot_driver_share_percent := v_settings.driver_share_percent;

    -- Non-admins always enter automatic intake (waiting_driver), never self-assigned or pre-verified
    IF NOT v_is_admin THEN
      IF COALESCE(NEW.product_subtotal, 0) <= 0 THEN
        RAISE EXCEPTION 'Total harga produk wajib lebih dari Rp0 untuk membuat pesanan.';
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
      NEW.status := 'waiting_driver';
      NEW.dispatch_status := 'searching';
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
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Immutable tariff snapshots and identifiers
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

      -- Drivers can NEVER alter financial, DP, dispatch, issue, assignment, or WA fields directly
      NEW.driver_id := OLD.driver_id;
      NEW.driver_assigned_at := OLD.driver_assigned_at;
      NEW.driver_assigned_by := OLD.driver_assigned_by;
      NEW.route_distance_km := OLD.route_distance_km;
      NEW.route_duration_minutes := OLD.route_duration_minutes;
      NEW.routing_status := OLD.routing_status;
      NEW.routing_provider := OLD.routing_provider;
      NEW.total_umkm := OLD.total_umkm;
      NEW.product_subtotal := OLD.product_subtotal;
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

      -- Require driver acceptance before direct status updates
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

  -- Authoritative DP 70% calculation (product_subtotal ONLY, excluding shipping)
  v_dp_required := (COALESCE(NEW.product_subtotal, 0) > 30000);
  IF v_dp_required THEN
    v_dp_amount := ROUND(NEW.product_subtotal * 0.70)::integer;
    v_remaining_product := NEW.product_subtotal - v_dp_amount;
  ELSE
    v_dp_amount := 0;
    v_remaining_product := COALESCE(NEW.product_subtotal, 0);
  END IF;

  NEW.dp_required := v_dp_required;
  NEW.dp_percent := CASE WHEN v_dp_required THEN 70.00 ELSE 0.00 END;
  NEW.dp_amount := v_dp_amount;
  NEW.remaining_product_amount := v_remaining_product;

  IF TG_OP = 'INSERT' THEN
    NEW.dp_status := CASE WHEN v_dp_required THEN 'waiting_availability' ELSE 'not_required' END;
  ELSIF NOT v_dp_required THEN
    NEW.dp_status := 'not_required';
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
    NEW.total_estimated_payment := NEW.product_subtotal + v_total_shipping;
    NEW.final_payment_due := v_remaining_product + v_total_shipping;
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

  -- Server-side audit timestamps for WhatsApp statuses (admin only)
  IF v_is_admin THEN
    IF NEW.whatsapp_confirmation_status = 'whatsapp_opened'
       AND (TG_OP = 'INSERT'
            OR OLD.whatsapp_confirmation_status IS DISTINCT FROM 'whatsapp_opened'
            OR NEW.whatsapp_send_count > OLD.whatsapp_send_count) THEN
      NEW.whatsapp_opened_at := now();
    END IF;

    IF NEW.whatsapp_confirmation_status = 'sent_confirmed'
       AND (TG_OP = 'INSERT' OR OLD.whatsapp_confirmation_status IS DISTINCT FROM 'sent_confirmed') THEN
      NEW.whatsapp_sent_confirmed_at := now();
      NEW.whatsapp_sent_confirmed_by := auth.uid();
    ELSIF TG_OP = 'UPDATE'
       AND OLD.whatsapp_confirmation_status = 'sent_confirmed'
       AND NEW.whatsapp_confirmation_status = 'sent_confirmed' THEN
      NEW.whatsapp_sent_confirmed_at := OLD.whatsapp_sent_confirmed_at;
      NEW.whatsapp_sent_confirmed_by := OLD.whatsapp_sent_confirmed_by;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.whatsapp_send_count < OLD.whatsapp_send_count THEN
      NEW.whatsapp_send_count := OLD.whatsapp_send_count;
    END IF;

    IF NEW.driver_wa_notification_status = 'whatsapp_opened'
       AND (TG_OP = 'INSERT'
            OR OLD.driver_wa_notification_status IS DISTINCT FROM 'whatsapp_opened'
            OR NEW.driver_wa_send_count > OLD.driver_wa_send_count) THEN
      NEW.driver_wa_opened_at := now();
    END IF;

    IF NEW.driver_wa_notification_status = 'sent_confirmed'
       AND (TG_OP = 'INSERT' OR OLD.driver_wa_notification_status IS DISTINCT FROM 'sent_confirmed') THEN
      NEW.driver_wa_sent_confirmed_at := now();
      NEW.driver_wa_sent_confirmed_by := auth.uid();
    ELSIF TG_OP = 'UPDATE'
       AND OLD.driver_wa_notification_status = 'sent_confirmed'
       AND NEW.driver_wa_notification_status = 'sent_confirmed' THEN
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

-- Log auto-created orders cleanly
CREATE OR REPLACE FUNCTION public.log_order_auto_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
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

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.log_order_auto_created() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_orders_log_auto_created ON public.orders;
CREATE TRIGGER trg_orders_log_auto_created
  AFTER INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.log_order_auto_created();

-- Update lifecycle activity & driver release trigger
CREATE OR REPLACE FUNCTION public.log_order_lifecycle_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF COALESCE(OLD.shipping_confirmed, false) = false AND NEW.shipping_confirmed = true THEN
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      'order_confirmed',
      OLD.status,
      NEW.status,
      'Ongkir final dan pesanan dikonfirmasi oleh Admin.',
      auth.uid()
    );
  END IF;

  IF OLD.driver_accepted_at IS NULL AND NEW.driver_accepted_at IS NOT NULL THEN
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      'driver_accepted',
      OLD.status,
      NEW.status,
      'Driver menerima tugas pengantaran.',
      auth.uid()
    );
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status NOT IN ('driver_assigned', 'awaiting_driver_acceptance', 'issue_reported') THEN
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      CASE WHEN NEW.status = 'completed' THEN 'order_completed' ELSE 'status_changed' END,
      OLD.status,
      NEW.status,
      CASE
        WHEN NEW.status = 'completed' THEN 'Pesanan selesai diantarkan.'
        WHEN NEW.status = 'heading_to_umkm' THEN 'Driver menuju lokasi UMKM.'
        WHEN NEW.status = 'checking_availability' THEN 'Driver sedang memeriksa ketersediaan produk di UMKM.'
        WHEN NEW.status = 'purchasing' THEN 'Driver mulai membeli produk pesanan.'
        WHEN NEW.status = 'picked_up' THEN 'Seluruh produk sudah diperoleh driver.'
        WHEN NEW.status = 'delivering' THEN 'Driver sedang mengantarkan pesanan ke pembeli.'
        ELSE 'Status pesanan diperbarui menjadi ' || NEW.status || '.'
      END,
      auth.uid()
    );
  END IF;

  IF NEW.status = 'completed' AND OLD.final_payment_collected_at IS NULL AND NEW.final_payment_collected_at IS NOT NULL THEN
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      'final_payment_collected',
      'unpaid',
      'paid',
      'Pembayaran akhir saat terima dicatat: Rp' || COALESCE(NEW.final_payment_due, 0) || '.',
      auth.uid()
    );
  END IF;

  -- Automatically close active assignment & free driver on completion or cancellation
  IF NEW.driver_id IS NOT NULL
     AND NEW.status IN ('completed', 'cancelled')
     AND OLD.status NOT IN ('completed', 'cancelled') THEN
    UPDATE public.order_assignments
    SET is_active = false,
        offer_status = CASE WHEN NEW.status = 'completed' THEN 'completed' ELSE 'cancelled' END,
        unassigned_at = now(),
        change_reason = CASE WHEN NEW.status = 'completed' THEN 'Pesanan selesai' ELSE 'Pesanan dibatalkan' END
    WHERE order_id = NEW.id
      AND driver_id = NEW.driver_id
      AND is_active = true;

    IF NOT EXISTS (
      SELECT 1 FROM public.orders
      WHERE driver_id = NEW.driver_id
        AND status NOT IN ('completed', 'cancelled')
        AND id <> NEW.id
    ) THEN
      INSERT INTO public.driver_availability (driver_id, availability_status)
      VALUES (NEW.driver_id, 'available')
      ON CONFLICT (driver_id) DO UPDATE
        SET availability_status = 'available', updated_at = now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.log_order_lifecycle_activity() FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 10. RPC: Driver updates live GPS coordinates & availability status
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_driver_location_and_availability(
  p_availability_status text,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL
)
RETURNS public.driver_availability
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role text;
  v_has_active_order boolean;
  v_row public.driver_availability%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role <> 'driver' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya akun Mitra Driver yang dapat memperbarui lokasi dan ketersediaan.';
  END IF;

  IF p_availability_status NOT IN ('available', 'busy', 'offline') THEN
    RAISE EXCEPTION 'Status ketersediaan tidak valid.';
  END IF;

  IF (p_latitude IS NOT NULL AND (p_latitude < -90 OR p_latitude > 90))
     OR (p_longitude IS NOT NULL AND (p_longitude < -180 OR p_longitude > 180)) THEN
    RAISE EXCEPTION 'Koordinat GPS tidak valid.';
  END IF;

  -- Prevent a driver with an active order/offer from flipping themselves to available
  IF p_availability_status = 'available' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.driver_id = auth.uid()
        AND o.status NOT IN ('completed', 'cancelled')
    ) INTO v_has_active_order;

    IF v_has_active_order THEN
      RAISE EXCEPTION 'Anda masih memiliki pesanan aktif. Selesaikan tugas sebelum kembali ke status Tersedia.';
    END IF;
  END IF;

  INSERT INTO public.driver_availability (
    driver_id,
    availability_status,
    last_latitude,
    last_longitude,
    location_updated_at,
    updated_at
  )
  VALUES (
    auth.uid(),
    p_availability_status,
    p_latitude,
    p_longitude,
    CASE WHEN p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN now() ELSE NULL END,
    now()
  )
  ON CONFLICT (driver_id) DO UPDATE
  SET availability_status = EXCLUDED.availability_status,
      last_latitude = COALESCE(EXCLUDED.last_latitude, driver_availability.last_latitude),
      last_longitude = COALESCE(EXCLUDED.last_longitude, driver_availability.last_longitude),
      location_updated_at = CASE
        WHEN EXCLUDED.last_latitude IS NOT NULL AND EXCLUDED.last_longitude IS NOT NULL THEN now()
        ELSE driver_availability.location_updated_at
      END,
      updated_at = now()
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.update_driver_location_and_availability(text, double precision, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_driver_location_and_availability(text, double precision, double precision) TO authenticated;

-- ----------------------------------------------------------------------------
-- 11. RPC: Nearest-driver automatic dispatch (multi-stop GPS Haversine)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dispatch_order_to_nearest_driver(
  p_order_id uuid,
  p_offer_timeout_seconds integer DEFAULT 90
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_is_admin boolean;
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
  v_timeout := GREATEST(30, LEAST(600, COALESCE(p_offer_timeout_seconds, 90)));

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  -- Only buyer owner, currently offered/assigned driver, or admin may trigger dispatch check
  IF NOT v_is_admin
     AND v_order.customer_id IS DISTINCT FROM auth.uid()
     AND v_order.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda tidak memiliki akses untuk memproses pencarian driver pada pesanan ini.';
  END IF;

  -- Do not dispatch terminal, already accepted, or issue orders
  IF v_order.status IN ('completed', 'cancelled', 'issue_reported') THEN
    RETURN v_order;
  END IF;

  IF v_order.driver_id IS NOT NULL AND v_order.driver_accepted_at IS NOT NULL THEN
    RETURN v_order;
  END IF;

  -- If there is already a live unexpired offer, keep it (prevents double-offering)
  IF v_order.status = 'awaiting_driver_acceptance'
     AND v_order.driver_id IS NOT NULL
     AND v_order.dispatch_offer_expires_at IS NOT NULL
     AND v_order.dispatch_offer_expires_at > now() THEN
    RETURN v_order;
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  -- Expire any previous stale offer row atomically before choosing next candidate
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

    -- Free previous driver if they hold no other active orders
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

  -- Select nearest available driver factoring in ALL UMKM stops on the order:
  -- score = distance from driver GPS to first stop + average distance across all stops
  -- (Orders without GPS coords fall back cleanly to freshest online driver.)
  FOR v_candidate_id, v_candidate_name, v_candidate_dist IN
    WITH stop_coords AS (
      SELECT
        pickup_order,
        location_lat_snapshot AS lat,
        location_lng_snapshot AS lng
      FROM public.order_stops
      WHERE order_id = p_order_id
        AND location_lat_snapshot IS NOT NULL
        AND location_lng_snapshot IS NOT NULL
    )
    SELECT
      p.id AS driver_id,
      p.full_name,
      ROUND(
        CASE
          WHEN da.last_latitude IS NOT NULL
               AND da.last_longitude IS NOT NULL
               AND EXISTS (SELECT 1 FROM stop_coords)
          THEN (
            COALESCE((
              SELECT public.haversine_distance_km(da.last_latitude, da.last_longitude, sc.lat, sc.lng)
              FROM stop_coords sc
              ORDER BY sc.pickup_order ASC
              LIMIT 1
            ), 0)
            +
            COALESCE((
              SELECT AVG(public.haversine_distance_km(da.last_latitude, da.last_longitude, sc.lat, sc.lng))
              FROM stop_coords sc
            ), 0)
          ) / 2.0
          ELSE NULL
        END::numeric,
        3
      ) AS score_km
    FROM public.profiles p
    INNER JOIN public.driver_availability da ON da.driver_id = p.id
    WHERE p.role = 'driver'
      AND da.availability_status = 'available'
      -- Must NOT have any active offer or active unfinished order
      AND NOT EXISTS (
        SELECT 1 FROM public.orders o2
        WHERE o2.driver_id = p.id
          AND o2.status NOT IN ('completed', 'cancelled')
          AND o2.id <> p_order_id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.order_assignments oa_active
        WHERE oa_active.driver_id = p.id
          AND oa_active.is_active = true
          AND oa_active.order_id <> p_order_id
      )
      -- Exclude drivers who already rejected or timed out on this order
      AND NOT EXISTS (
        SELECT 1 FROM public.order_assignments oa_prev
        WHERE oa_prev.order_id = p_order_id
          AND oa_prev.driver_id = p.id
          AND oa_prev.offer_status IN ('rejected', 'expired')
      )
    ORDER BY
      (da.last_latitude IS NOT NULL AND da.last_longitude IS NOT NULL) DESC,
      score_km ASC NULLS LAST,
      da.updated_at DESC
  LOOP
    -- Lock the candidate row safely; skip if another concurrent transaction took them
    PERFORM 1
    FROM public.driver_availability da_lock
    WHERE da_lock.driver_id = v_candidate_id
      AND da_lock.availability_status = 'available'
    FOR UPDATE SKIP LOCKED;

    IF FOUND THEN
      EXIT;
    END IF;

    v_candidate_id := NULL;
    v_candidate_name := NULL;
    v_candidate_dist := NULL;
  END LOOP;

  IF v_candidate_id IS NULL THEN
    -- No driver currently available: mark waiting_driver and alert Admin
    UPDATE public.orders
    SET driver_id = NULL,
        driver_assigned_at = NULL,
        driver_accepted_at = NULL,
        status = 'waiting_driver',
        dispatch_status = 'waiting_driver',
        dispatch_offer_expires_at = NULL,
        issue_category = 'no_driver',
        issue_description = COALESCE(
          issue_description,
          'Belum ada driver tersedia untuk menerima pesanan ini.'
        )
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'no_driver_available',
      v_order.status,
      'waiting_driver',
      'Tidak ada driver online yang tersedia saat ini. Admin telah diberitahu.',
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
        'Pesanan dari ' || v_order.customer_name || ' (' || v_order.total_umkm || ' UMKM) menunggu driver. Silakan pantau atau tugaskan secara manual.'
      );
    END IF;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN v_updated;
  END IF;

  -- Offer the order to the selected nearest driver atomically
  v_expires_at := now() + make_interval(secs => v_timeout);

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
    'Penawaran otomatis ke driver terdekat.'
  );

  -- Reserve driver briefly so another simultaneous order cannot offer them too
  UPDATE public.driver_availability
  SET availability_status = 'busy', updated_at = now()
  WHERE driver_id = v_candidate_id;

  UPDATE public.orders
  SET driver_id = v_candidate_id,
      driver_assigned_at = now(),
      driver_assigned_by = NULL,
      driver_accepted_at = NULL,
      status = 'awaiting_driver_acceptance',
      dispatch_status = 'offered',
      dispatch_offer_expires_at = v_expires_at,
      dispatch_attempt_count = COALESCE(dispatch_attempt_count, 0) + 1,
      issue_category = CASE WHEN issue_category IN ('no_driver', 'driver_rejected_timeout') THEN NULL ELSE issue_category END,
      issue_description = CASE WHEN issue_category IN ('no_driver', 'driver_rejected_timeout') THEN NULL ELSE issue_description END
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'driver_offered',
    v_order.status,
    'awaiting_driver_acceptance',
    'Tugas ditawarkan ke ' || v_candidate_name ||
      CASE WHEN v_candidate_dist IS NOT NULL THEN ' (~' || v_candidate_dist::text || ' km dari titik UMKM).' ELSE ' (lokasi GPS driver belum tercatat).' END,
    auth.uid()
  );

  INSERT INTO public.driver_notifications (driver_id, order_id, title, body)
  VALUES (
    v_candidate_id,
    p_order_id,
    'Penawaran Tugas Baru: ' || v_order.order_code,
    'Pesanan ' || v_order.total_umkm || ' UMKM ke ' || v_order.delivery_address ||
      CASE WHEN v_candidate_dist IS NOT NULL THEN ' (~' || v_candidate_dist::text || ' km).' ELSE '.' END ||
      ' Mohon terima atau tolak sebelum batas waktu habis.'
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_order_to_nearest_driver(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dispatch_order_to_nearest_driver(uuid, integer) TO authenticated;

-- ----------------------------------------------------------------------------
-- 12. RPC: Driver accepts or rejects an incoming task offer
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
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  IF p_decision NOT IN ('accept', 'reject') THEN
    RAISE EXCEPTION 'Keputusan penawaran tidak valid.';
  END IF;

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

  -- Check offer expiration before accepting
  IF p_decision = 'accept'
     AND v_order.dispatch_offer_expires_at IS NOT NULL
     AND v_order.dispatch_offer_expires_at < now() THEN
    -- Automatically expire and re-dispatch next driver
    RETURN public.dispatch_order_to_nearest_driver(p_order_id, 90);
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  IF p_decision = 'accept' THEN
    UPDATE public.order_assignments
    SET offer_status = 'accepted',
        responded_at = now()
    WHERE order_id = p_order_id
      AND driver_id = auth.uid()
      AND is_active = true;

    UPDATE public.orders
    SET driver_accepted_at = now(),
        status = 'driver_assigned',
        dispatch_status = 'accepted',
        dispatch_offer_expires_at = NULL
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    UPDATE public.driver_availability
    SET availability_status = 'busy', updated_at = now()
    WHERE driver_id = auth.uid();

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN v_updated;
  END IF;

  -- Reject path: release driver, record rejection, alert Admin & re-dispatch next nearest driver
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

  -- Release rejecting driver back to available if no other active orders
  IF NOT EXISTS (
    SELECT 1 FROM public.orders
    WHERE driver_id = auth.uid()
      AND status NOT IN ('completed', 'cancelled')
      AND id <> p_order_id
  ) THEN
    UPDATE public.driver_availability
    SET availability_status = 'available', updated_at = now()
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

  -- Immediately search & offer to the next nearest available driver
  RETURN public.dispatch_order_to_nearest_driver(p_order_id, 90);
END;
$$;

REVOKE ALL ON FUNCTION public.respond_to_driver_offer(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.respond_to_driver_offer(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 13. RPC: Expire stale offer & auto-dispatch next driver (safe to call from UI)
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

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF NOT public.is_admin()
     AND v_order.customer_id IS DISTINCT FROM auth.uid()
     AND v_order.driver_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Anda tidak memiliki akses untuk pesanan ini.';
  END IF;

  IF v_order.status = 'awaiting_driver_acceptance'
     AND v_order.dispatch_offer_expires_at IS NOT NULL
     AND v_order.dispatch_offer_expires_at <= now() THEN
    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id,
      'driver_rejected_timeout',
      'Penawaran Driver Kedaluwarsa: ' || v_order.order_code,
      'Driver tidak merespons tepat waktu. Sistem otomatis mencari driver terdekat berikutnya.'
    );
    RETURN public.dispatch_order_to_nearest_driver(p_order_id, 90);
  END IF;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_stale_driver_offer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.expire_stale_driver_offer(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 14. RPC: Driver confirms product availability at UMKM
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_confirm_products_availability(
  p_order_id uuid,
  p_available boolean,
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

  IF v_order.driver_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya driver yang ditugaskan yang dapat memperbarui ketersediaan produk.';
  END IF;

  IF v_order.status NOT IN ('driver_assigned', 'heading_to_umkm', 'checking_availability', 'picking_up') THEN
    RAISE EXCEPTION 'Pemeriksaan ketersediaan produk tidak dapat dilakukan pada status %.', v_order.status;
  END IF;

  IF NOT p_available AND NULLIF(trim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'Alasan wajib diisi saat melaporkan produk tidak tersedia.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  IF p_available THEN
    UPDATE public.orders
    SET products_availability_status = 'available',
        products_checked_at = now(),
        products_checked_by = auth.uid(),
        products_availability_note = NULLIF(trim(p_note), ''),
        checking_availability_at = COALESCE(checking_availability_at, now()),
        dp_status = CASE WHEN dp_required THEN 'awaiting_payment' ELSE 'not_required' END,
        status = CASE WHEN dp_required THEN 'awaiting_dp_payment' ELSE 'purchasing' END,
        purchasing_at = CASE WHEN NOT dp_required THEN COALESCE(purchasing_at, now()) ELSE purchasing_at END
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'products_available',
      v_order.status,
      v_updated.status,
      CASE
        WHEN v_updated.dp_required THEN
          'Produk tersedia di UMKM. Menunggu pembeli membayar DP 70% sebesar Rp' || v_updated.dp_amount || '.'
        ELSE
          'Produk tersedia di UMKM (tanpa DP). Driver dapat langsung membeli produk.'
      END,
      auth.uid()
    );
  ELSE
    UPDATE public.orders
    SET products_availability_status = 'unavailable',
        products_checked_at = now(),
        products_checked_by = auth.uid(),
        products_availability_note = trim(p_note),
        checking_availability_at = COALESCE(checking_availability_at, now()),
        status = 'issue_reported',
        issue_category = 'product_unavailable',
        issue_description = trim(p_note),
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
      'Produk tidak tersedia: ' || trim(p_note),
      auth.uid()
    );

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id,
      'product_unavailable',
      'Produk Tidak Tersedia: ' || v_order.order_code,
      'Driver melaporkan kendala ketersediaan produk: ' || trim(p_note)
    );
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_confirm_products_availability(uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.driver_confirm_products_availability(uuid, boolean, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 15. RPC: Driver reports an operational issue on an active order
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_report_order_issue(
  p_order_id uuid,
  p_category text,
  p_description text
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

  IF p_category NOT IN ('product_unavailable', 'dp_payment_issue', 'address_issue', 'other') THEN
    RAISE EXCEPTION 'Kategori kendala tidak valid.';
  END IF;

  IF NULLIF(trim(p_description), '') IS NULL OR char_length(trim(p_description)) < 5 THEN
    RAISE EXCEPTION 'Mohon tulis keterangan kendala minimal 5 karakter.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF v_order.driver_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya driver yang ditugaskan yang dapat melaporkan kendala pesanan ini.';
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Tidak dapat melaporkan kendala pada pesanan yang sudah selesai atau dibatalkan.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  UPDATE public.orders
  SET status = 'issue_reported',
      issue_category = p_category,
      issue_description = trim(p_description),
      issue_reported_at = now(),
      issue_reported_by = auth.uid()
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'issue_reported',
    v_order.status,
    'issue_reported',
    'Kendala dilaporkan (' || p_category || '): ' || trim(p_description),
    auth.uid()
  );

  INSERT INTO public.admin_notifications (order_id, category, title, body)
  VALUES (
    p_order_id,
    p_category,
    'Kendala Pesanan: ' || v_order.order_code,
    trim(p_description)
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_report_order_issue(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.driver_report_order_issue(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 16. RPC: Buyer submits DP 70% payment proof (NEVER auto-verifies!)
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

  IF v_order.products_availability_status <> 'available' THEN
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
-- 17. RPC: Admin verifies or rejects DP 70% proof (anti-double-verification)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_order_dp_as_admin(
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
    RAISE EXCEPTION 'Hanya Admin yang dapat memverifikasi pembayaran DP.';
  END IF;

  IF p_decision NOT IN ('verify', 'reject') THEN
    RAISE EXCEPTION 'Keputusan verifikasi DP tidak valid.';
  END IF;

  IF p_decision = 'reject' AND NULLIF(trim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'Alasan penolakan DP wajib diisi agar pembeli dapat memperbaikinya.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF NOT COALESCE(v_order.dp_required, false) THEN
    RAISE EXCEPTION 'Pesanan ini tidak mewajibkan pembayaran DP.';
  END IF;

  IF v_order.dp_status = 'verified' THEN
    RAISE EXCEPTION 'Pembayaran DP pesanan ini sudah terverifikasi sebelumnya.';
  END IF;

  IF v_order.dp_status <> 'pending_verification' THEN
    RAISE EXCEPTION 'Belum ada bukti DP yang menunggu verifikasi.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  IF p_decision = 'verify' THEN
    UPDATE public.orders
    SET dp_status = 'verified',
        dp_verified_at = now(),
        dp_verified_by = auth.uid(),
        dp_rejection_reason = NULL,
        status = 'dp_verified'
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_dp_verification_logs (
      order_id, event_type, payment_method, amount, proof_storage_path, previous_status, new_status, notes, actor_id
    ) VALUES (
      p_order_id,
      'dp_verified',
      v_order.dp_payment_method,
      v_order.dp_amount,
      v_order.dp_proof_storage_path,
      'pending_verification',
      'verified',
      COALESCE(NULLIF(trim(p_note), ''), 'DP 70% terverifikasi oleh Admin.'),
      auth.uid()
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'dp_verified',
      v_order.status,
      'dp_verified',
      'DP 70% telah diverifikasi oleh Admin. Driver dapat mulai membeli produk.',
      auth.uid()
    );

    IF v_order.driver_id IS NOT NULL THEN
      INSERT INTO public.driver_notifications (driver_id, order_id, title, body)
      VALUES (
        v_order.driver_id,
        p_order_id,
        'DP Terverifikasi: ' || v_order.order_code,
        'DP 70% sebesar Rp' || v_order.dp_amount || ' telah terverifikasi. Silakan lanjutkan pembelian produk di UMKM.'
      );
    END IF;
  ELSE
    UPDATE public.orders
    SET dp_status = 'rejected',
        dp_rejected_at = now(),
        dp_rejection_reason = trim(p_note),
        status = 'awaiting_dp_payment'
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    INSERT INTO public.order_dp_verification_logs (
      order_id, event_type, payment_method, amount, proof_storage_path, previous_status, new_status, notes, actor_id
    ) VALUES (
      p_order_id,
      'dp_rejected',
      v_order.dp_payment_method,
      v_order.dp_amount,
      v_order.dp_proof_storage_path,
      'pending_verification',
      'rejected',
      trim(p_note),
      auth.uid()
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      'dp_rejected',
      v_order.status,
      'awaiting_dp_payment',
      'Bukti DP ditolak oleh Admin: ' || trim(p_note),
      auth.uid()
    );
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_order_dp_as_admin(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_order_dp_as_admin(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 18. RPC: Driver advances active fulfillment step (enforces DP gate!)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.driver_advance_order_step(
  p_order_id uuid,
  p_next_status text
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

  IF v_order.driver_id IS DISTINCT FROM auth.uid() AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya driver yang ditugaskan yang dapat memperbarui tahap pesanan ini.';
  END IF;

  IF v_order.status = 'awaiting_driver_acceptance' THEN
    RAISE EXCEPTION 'Terima penawaran tugas terlebih dahulu.';
  END IF;

  -- Enforce DP gate before purchasing/pickup/delivery/completion
  IF v_order.dp_required = true
     AND v_order.dp_status <> 'verified'
     AND p_next_status IN ('purchasing', 'picked_up', 'delivering', 'completed') THEN
    RAISE EXCEPTION 'DP 70%% belum diverifikasi oleh Admin. Pembelian dan pengantaran belum dapat dilanjutkan.';
  END IF;

  -- Validate allowed forward transitions
  IF NOT (
    (v_order.status IN ('driver_assigned', 'confirmed') AND p_next_status = 'heading_to_umkm') OR
    (v_order.status IN ('heading_to_umkm', 'picking_up') AND p_next_status = 'checking_availability') OR
    (v_order.status = 'dp_verified' AND p_next_status = 'purchasing') OR
    (v_order.status = 'purchasing' AND p_next_status = 'picked_up') OR
    (v_order.status IN ('picked_up', 'picking_up') AND p_next_status = 'delivering') OR
    (v_order.status = 'delivering' AND p_next_status = 'completed')
  ) THEN
    RAISE EXCEPTION 'Perpindahan tahap dari % ke % tidak diizinkan.', v_order.status, p_next_status;
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  UPDATE public.orders
  SET status = p_next_status,
      payment_status = CASE WHEN p_next_status = 'completed' THEN 'paid' ELSE payment_status END,
      final_payment_collected_at = CASE WHEN p_next_status = 'completed' THEN now() ELSE final_payment_collected_at END
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_advance_order_step(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.driver_advance_order_step(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 19. RPC: Admin resolves reported exception/issue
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

  IF p_next_status NOT IN ('waiting_driver', 'driver_assigned', 'checking_availability', 'awaiting_dp_payment', 'cancelled') THEN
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
      driver_id = CASE WHEN p_next_status = 'waiting_driver' THEN NULL ELSE driver_id END,
      driver_accepted_at = CASE WHEN p_next_status = 'waiting_driver' THEN NULL ELSE driver_accepted_at END,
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
-- 20. Update assign_driver_to_order (manual Admin override works with new flow)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_driver_to_order(
  p_order_id uuid,
  p_driver_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_prev_driver_id uuid;
  v_driver_role text;
  v_driver_name text;
  v_availability text;
  v_is_reassignment boolean;
  v_activity_type text;
  v_next_status text;
  v_updated public.orders%ROWTYPE;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat menugaskan driver.';
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Tidak dapat mengubah driver pada pesanan yang sudah selesai atau dibatalkan.';
  END IF;

  PERFORM set_config('jekiy.system_rpc', 'on', true);

  v_prev_driver_id := v_order.driver_id;

  IF p_driver_id IS NULL THEN
    UPDATE public.order_assignments
    SET is_active = false,
        offer_status = 'reassigned',
        unassigned_at = now(),
        change_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Penugasan dikosongkan oleh Admin')
    WHERE order_id = p_order_id
      AND is_active = true;

    UPDATE public.orders
    SET driver_id = NULL,
        driver_assigned_at = NULL,
        driver_assigned_by = NULL,
        driver_accepted_at = NULL,
        dispatch_status = 'waiting_driver',
        dispatch_offer_expires_at = NULL,
        status = CASE WHEN status IN ('driver_assigned', 'awaiting_driver_acceptance') THEN 'waiting_driver' ELSE status END
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    IF v_prev_driver_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.orders
        WHERE driver_id = v_prev_driver_id
          AND status NOT IN ('completed', 'cancelled')
          AND id <> p_order_id
      ) THEN
        UPDATE public.driver_availability
        SET availability_status = 'available', updated_at = now()
        WHERE driver_id = v_prev_driver_id;
      END IF;

      INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
      VALUES (
        p_order_id,
        'driver_unassigned',
        v_prev_driver_id::text,
        NULL,
        COALESCE(NULLIF(trim(p_reason), ''), 'Penugasan driver dikosongkan oleh Admin.'),
        auth.uid()
      );
    END IF;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RETURN v_updated;
  END IF;

  SELECT role, full_name INTO v_driver_role, v_driver_name
  FROM public.profiles
  WHERE id = p_driver_id;

  IF NOT FOUND OR v_driver_role <> 'driver' THEN
    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RAISE EXCEPTION 'Pengguna yang dipilih bukan akun Mitra Driver yang valid.';
  END IF;

  SELECT availability_status INTO v_availability
  FROM public.driver_availability
  WHERE driver_id = p_driver_id;

  v_availability := COALESCE(v_availability, 'available');

  IF v_prev_driver_id IS DISTINCT FROM p_driver_id AND v_availability <> 'available' THEN
    PERFORM set_config('jekiy.system_rpc', 'off', true);
    RAISE EXCEPTION 'Driver % sedang tidak tersedia (status: %). Pilih driver berstatus Tersedia.', v_driver_name, v_availability;
  END IF;

  v_is_reassignment := (v_prev_driver_id IS NOT NULL AND v_prev_driver_id <> p_driver_id);
  v_activity_type := CASE WHEN v_is_reassignment THEN 'driver_changed' ELSE 'driver_assigned' END;

  UPDATE public.order_assignments
  SET is_active = false,
      offer_status = 'reassigned',
      unassigned_at = now(),
      change_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Diganti oleh Admin')
  WHERE order_id = p_order_id
    AND is_active = true;

  INSERT INTO public.order_assignments (
    order_id, driver_id, assigned_by, is_active, offer_status, responded_at, change_reason
  ) VALUES (
    p_order_id,
    p_driver_id,
    auth.uid(),
    true,
    'accepted',
    now(),
    NULLIF(trim(p_reason), '')
  );

  v_next_status := CASE
    WHEN v_order.status IN ('waiting_driver', 'awaiting_driver_acceptance', 'confirmed', 'awaiting_admin_confirmation') THEN 'driver_assigned'
    ELSE v_order.status
  END;

  UPDATE public.orders
  SET driver_id = p_driver_id,
      driver_assigned_at = now(),
      driver_assigned_by = auth.uid(),
      driver_accepted_at = now(),
      dispatch_status = 'manual',
      dispatch_offer_expires_at = NULL,
      issue_category = CASE WHEN issue_category IN ('no_driver', 'driver_rejected_timeout') THEN NULL ELSE issue_category END,
      issue_description = CASE WHEN issue_category IN ('no_driver', 'driver_rejected_timeout') THEN NULL ELSE issue_description END,
      status = v_next_status
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  INSERT INTO public.driver_availability (driver_id, availability_status)
  VALUES (p_driver_id, 'busy')
  ON CONFLICT (driver_id) DO UPDATE
    SET availability_status = 'busy', updated_at = now();

  IF v_is_reassignment AND NOT EXISTS (
    SELECT 1 FROM public.orders
    WHERE driver_id = v_prev_driver_id
      AND status NOT IN ('completed', 'cancelled')
      AND id <> p_order_id
  ) THEN
    INSERT INTO public.driver_availability (driver_id, availability_status)
    VALUES (v_prev_driver_id, 'available')
    ON CONFLICT (driver_id) DO UPDATE
      SET availability_status = 'available', updated_at = now();
  END IF;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    v_activity_type,
    v_prev_driver_id::text,
    p_driver_id::text,
    COALESCE(
      NULLIF(trim(p_reason), ''),
      CASE
        WHEN v_is_reassignment THEN 'Driver diganti manual ke ' || v_driver_name || ' oleh Admin.'
        ELSE 'Driver ' || v_driver_name || ' ditugaskan manual oleh Admin.'
      END
    ),
    auth.uid()
  );

  INSERT INTO public.driver_notifications (driver_id, order_id, title, body)
  VALUES (
    p_driver_id,
    p_order_id,
    'Tugas Pengantaran Baru: ' || v_order.order_code,
    'Admin menugaskan Anda mengantar pesanan untuk ' || v_order.customer_name || ' ke ' || v_order.delivery_address || '.'
  );

  PERFORM set_config('jekiy.system_rpc', 'off', true);
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_driver_to_order(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assign_driver_to_order(uuid, uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 21. RLS & least-privilege GRANTs for NEW tables only
-- ----------------------------------------------------------------------------
ALTER TABLE public.order_dp_verification_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_dp_verification_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_dp_verification_logs TO authenticated;

REVOKE ALL ON TABLE public.admin_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_notifications TO authenticated;
GRANT UPDATE (is_read, read_at) ON TABLE public.admin_notifications TO authenticated;

DROP POLICY IF EXISTS "order_dp_logs_select_owner_or_admin" ON public.order_dp_verification_logs;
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

DROP POLICY IF EXISTS "admin_notifications_select_admin" ON public.admin_notifications;
CREATE POLICY "admin_notifications_select_admin"
  ON public.admin_notifications
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "admin_notifications_update_admin" ON public.admin_notifications;
CREATE POLICY "admin_notifications_update_admin"
  ON public.admin_notifications
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ----------------------------------------------------------------------------
-- 22. Add new tables to Supabase Realtime publication idempotently
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.order_dp_verification_logs;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.order_assignments;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$$;

COMMIT;
