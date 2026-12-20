-- ============================================================================
-- JEKIY — Migration 007: WhatsApp Communication Status & Activity History
-- (Strictly Additive & Safe for Re-execution)
--
-- Prerequisites:
--   - Migration 005_fix_profiles_grants_and_rls.sql (provides public.is_admin())
--   - Migration 006_shipping_and_orders.sql (creates public.orders and
--     public.compute_order_shipping_fields())
--
-- Scope audited from 006_shipping_and_orders.sql:
--   - Target table: public.orders
--     Existing columns referenced: id (uuid PK), order_code, customer_id,
--     driver_id, customer_phone, routing_status, route_distance_km,
--     product_subtotal, shipping_confirmed, shipping_confirmed_at,
--     shipping_confirmed_by, status, payment_status, settlement_status,
--     settled_at, created_at, updated_at, and snapshot_* columns.
--   - Referenced table: public.profiles (id uuid PK)
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Strictly additive: ONLY ADD COLUMN IF NOT EXISTS on public.orders and
--     CREATE TABLE IF NOT EXISTS public.order_communication_logs
--   - Does NOT delete, drop, rename, or alter any existing data
--   - Does NOT modify ANY existing RLS policy on public.orders,
--     public.order_stops, public.order_items, public.shipping_settings,
--     public.profiles, public.umkm, public.locations, public.categories,
--     public.business_hours, or public.menus
--   - Does NOT alter the shipping calculation formula
--   - Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Additive WhatsApp communication status columns on public.orders
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS whatsapp_confirmation_status text NOT NULL DEFAULT 'not_sent',
  ADD COLUMN IF NOT EXISTS whatsapp_opened_at timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_sent_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS whatsapp_sent_confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_send_count integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_orders_wa_confirmation_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_wa_confirmation_status
      CHECK (whatsapp_confirmation_status IN ('not_sent', 'whatsapp_opened', 'sent_confirmed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_orders_wa_send_count_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_wa_send_count_non_negative
      CHECK (whatsapp_send_count >= 0);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_orders_wa_status
  ON public.orders(whatsapp_confirmation_status);

-- ----------------------------------------------------------------------------
-- 2. New append-only table for communication & resend activity history
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_communication_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  channel text NOT NULL DEFAULT 'whatsapp'
    CHECK (channel IN ('whatsapp')),
  event_type text NOT NULL
    CHECK (event_type IN ('whatsapp_opened', 'whatsapp_resent', 'sent_confirmed', 'invalid_phone_warning')),
  communication_status text NOT NULL
    CHECK (communication_status IN ('not_sent', 'whatsapp_opened', 'sent_confirmed')),
  recipient_phone text,
  notes text,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_comm_logs_order_id_created
  ON public.order_communication_logs(order_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_comm_logs_actor_id
  ON public.order_communication_logs(actor_id);

-- ----------------------------------------------------------------------------
-- 3. Server-side audit trigger for the new log table (forces actor_id & time)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_order_communication_log_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.actor_id := auth.uid();
  END IF;
  NEW.created_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_order_communication_log_audit() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_order_comm_logs_audit ON public.order_communication_logs;
CREATE TRIGGER trg_order_comm_logs_audit
  BEFORE INSERT ON public.order_communication_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.set_order_communication_log_audit();

-- ----------------------------------------------------------------------------
-- 4. Keep existing shipping formula untouched & guard new WhatsApp columns
--    inside public.compute_order_shipping_fields() (does NOT change RLS)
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
  v_is_admin boolean;
BEGIN
  v_is_admin := public.is_admin();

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

    IF NOT v_is_admin THEN
      NEW.driver_id := NULL;
      NEW.shipping_confirmed := false;
      NEW.shipping_confirmed_at := NULL;
      NEW.shipping_confirmed_by := NULL;
      NEW.status := 'awaiting_admin_confirmation';
      NEW.payment_status := 'unpaid';
      NEW.settlement_status := 'pending';
      NEW.settled_at := NULL;
      NEW.whatsapp_confirmation_status := 'not_sent';
      NEW.whatsapp_opened_at := NULL;
      NEW.whatsapp_sent_confirmed_at := NULL;
      NEW.whatsapp_sent_confirmed_by := NULL;
      NEW.whatsapp_send_count := 0;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    NEW.snapshot_base_distance_km := OLD.snapshot_base_distance_km;
    NEW.snapshot_base_fee := OLD.snapshot_base_fee;
    NEW.snapshot_extra_fee_per_km := OLD.snapshot_extra_fee_per_km;
    NEW.snapshot_extra_umkm_fee := OLD.snapshot_extra_umkm_fee;
    NEW.snapshot_jekiy_share_percent := OLD.snapshot_jekiy_share_percent;
    NEW.snapshot_driver_share_percent := OLD.snapshot_driver_share_percent;
    NEW.customer_id := OLD.customer_id;
    NEW.order_code := OLD.order_code;
    NEW.created_at := OLD.created_at;

    IF NOT v_is_admin THEN
      IF OLD.driver_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Hanya admin atau driver yang ditugaskan yang dapat memperbarui pesanan ini.';
      END IF;
      NEW.driver_id := OLD.driver_id;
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
      NEW.whatsapp_confirmation_status := OLD.whatsapp_confirmation_status;
      NEW.whatsapp_opened_at := OLD.whatsapp_opened_at;
      NEW.whatsapp_sent_confirmed_at := OLD.whatsapp_sent_confirmed_at;
      NEW.whatsapp_sent_confirmed_by := OLD.whatsapp_sent_confirmed_by;
      NEW.whatsapp_send_count := OLD.whatsapp_send_count;
      IF NEW.status NOT IN ('picking_up', 'delivering', 'completed') THEN
        RAISE EXCEPTION 'Driver hanya dapat memperbarui status menjadi picking_up, delivering, atau completed.';
      END IF;
    END IF;
  END IF;

  -- Exact JEKIY shipping formula preserved unchanged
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
  ELSE
    NEW.additional_distance_km := NULL;
    NEW.additional_km_billed := NULL;
    NEW.distance_fee := NULL;
    NEW.umkm_extra_fee := NULL;
    NEW.total_shipping_fee := NULL;
    NEW.jekiy_share := NULL;
    NEW.driver_share := NULL;
    NEW.total_estimated_payment := NULL;
    IF NOT v_is_admin THEN
      NEW.shipping_confirmed := false;
    END IF;
  END IF;

  -- Preserve original admin confirmation timestamp & identity once confirmed
  IF NEW.shipping_confirmed = true AND (TG_OP = 'INSERT' OR COALESCE(OLD.shipping_confirmed, false) = false) THEN
    NEW.shipping_confirmed_at := now();
    NEW.shipping_confirmed_by := auth.uid();
  ELSIF TG_OP = 'UPDATE' AND COALESCE(OLD.shipping_confirmed, false) = true AND NEW.shipping_confirmed = true THEN
    NEW.shipping_confirmed_at := OLD.shipping_confirmed_at;
    NEW.shipping_confirmed_by := OLD.shipping_confirmed_by;
  END IF;

  -- Server-side audit timestamps for WhatsApp communication status (admin only)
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
  END IF;

  IF NEW.settlement_status = 'settled' AND (TG_OP = 'INSERT' OR OLD.settlement_status <> 'settled') THEN
    NEW.settled_at := now();
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_order_shipping_fields() FROM PUBLIC;

-- ----------------------------------------------------------------------------
-- 5. RLS & least-privilege GRANTs ONLY on the NEW table
--    public.order_communication_logs (existing table policies are UNTOUCHED)
-- ----------------------------------------------------------------------------
ALTER TABLE public.order_communication_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_communication_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.order_communication_logs TO authenticated;

DROP POLICY IF EXISTS "order_comm_logs_select_admin" ON public.order_communication_logs;
CREATE POLICY "order_comm_logs_select_admin"
  ON public.order_communication_logs
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "order_comm_logs_insert_admin" ON public.order_communication_logs;
CREATE POLICY "order_comm_logs_insert_admin"
  ON public.order_communication_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

COMMIT;
