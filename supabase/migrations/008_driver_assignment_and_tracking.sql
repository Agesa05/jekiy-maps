-- ============================================================================
-- JEKIY — Migration 008: Driver Assignment, Availability, In-App Driver
-- Notifications, Activity History & Real-Time Status Tracking
--
-- Prerequisites:
--   - Migrations 001–007 already applied.
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Strictly additive; does NOT drop tables or delete/alter existing data
--   - Does NOT modify existing RLS policies on profiles, umkm, locations,
--     categories, business_hours, menus, shipping_settings, orders,
--     order_stops, order_items, or order_communication_logs
--   - Does NOT alter the shipping calculation formula or revenue split
--   - Enforces at most ONE active driver assignment per order via partial
--     UNIQUE index
--   - Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Extend public.orders with lifecycle timestamps & driver-info WA status
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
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
  ADD COLUMN IF NOT EXISTS driver_wa_send_count integer NOT NULL DEFAULT 0;

-- Expand status CHECK constraint to include the full requested lifecycle
-- (keeps legacy 'picking_up' valid for existing rows)
DO $$
DECLARE
  v_constraint_name text;
BEGIN
  FOR v_constraint_name IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.orders'::regclass
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%awaiting_admin_confirmation%'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_constraint_name);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_orders_lifecycle_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_lifecycle_status
      CHECK (
        status IN (
          'awaiting_admin_confirmation',
          'confirmed',
          'driver_assigned',
          'heading_to_umkm',
          'picking_up',
          'picked_up',
          'delivering',
          'completed',
          'cancelled'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_orders_driver_wa_status'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_driver_wa_status
      CHECK (driver_wa_notification_status IN ('not_sent', 'whatsapp_opened', 'sent_confirmed'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_orders_driver_wa_count_non_negative'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_driver_wa_count_non_negative
      CHECK (driver_wa_send_count >= 0);
  END IF;
END
$$;

-- Extend migration 007's order_communication_logs.event_type constraint
-- to also record driver-info WhatsApp notifications (reuses same table!)
DO $$
DECLARE
  v_comm_constraint text;
BEGIN
  IF to_regclass('public.order_communication_logs') IS NOT NULL THEN
    FOR v_comm_constraint IN
      SELECT con.conname
      FROM pg_constraint con
      WHERE con.conrelid = 'public.order_communication_logs'::regclass
        AND con.contype = 'c'
        AND pg_get_constraintdef(con.oid) ILIKE '%event_type%'
    LOOP
      EXECUTE format('ALTER TABLE public.order_communication_logs DROP CONSTRAINT %I', v_comm_constraint);
    END LOOP;

    ALTER TABLE public.order_communication_logs
      ADD CONSTRAINT chk_order_comm_logs_event_type
      CHECK (
        event_type IN (
          'whatsapp_opened',
          'whatsapp_resent',
          'sent_confirmed',
          'invalid_phone_warning',
          'driver_info_opened',
          'driver_info_resent',
          'driver_info_sent_confirmed'
        )
      );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. Driver availability status table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.driver_availability (
  driver_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  availability_status text NOT NULL DEFAULT 'available'
    CHECK (availability_status IN ('available', 'busy', 'offline')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Seed existing driver accounts as available (idempotent, never overwrites)
INSERT INTO public.driver_availability (driver_id, availability_status)
SELECT id, 'available'
FROM public.profiles
WHERE role = 'driver'
ON CONFLICT (driver_id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. Order assignment history table (enforces max 1 active driver per order)
-- ----------------------------------------------------------------------------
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

-- CRITICAL: database-level guard preventing duplicate active assignments
CREATE UNIQUE INDEX IF NOT EXISTS idx_order_assignments_one_active
  ON public.order_assignments(order_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_order_assignments_order_id
  ON public.order_assignments(order_id, assigned_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_assignments_driver_id
  ON public.order_assignments(driver_id, is_active);

-- ----------------------------------------------------------------------------
-- 4. Order activity timeline table (append-only audit history)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_activity_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  activity_type text NOT NULL
    CHECK (
      activity_type IN (
        'order_confirmed',
        'driver_assigned',
        'driver_changed',
        'driver_unassigned',
        'status_changed',
        'order_completed',
        'whatsapp_notification'
      )
    ),
  from_value text,
  to_value text,
  notes text,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_activity_logs_order_id_created
  ON public.order_activity_logs(order_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. In-app driver notifications table (unread badge + Realtime alerts)
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 6. Helper triggers for driver_availability & driver_notifications
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.touch_driver_availability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.touch_driver_availability() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_driver_availability_touch ON public.driver_availability;
CREATE TRIGGER trg_driver_availability_touch
  BEFORE INSERT OR UPDATE ON public.driver_availability
  FOR EACH ROW
  EXECUTE FUNCTION public.touch_driver_availability();

CREATE OR REPLACE FUNCTION public.guard_driver_notification_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    NEW.driver_id := OLD.driver_id;
    NEW.order_id := OLD.order_id;
    NEW.title := OLD.title;
    NEW.body := OLD.body;
    NEW.created_at := OLD.created_at;
  END IF;
  IF NEW.is_read = true AND COALESCE(OLD.is_read, false) = false THEN
    NEW.read_at := now();
  ELSIF NEW.is_read = false THEN
    NEW.read_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_driver_notification_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_driver_notifications_guard ON public.driver_notifications;
CREATE TRIGGER trg_driver_notifications_guard
  BEFORE UPDATE ON public.driver_notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_driver_notification_update();

-- ----------------------------------------------------------------------------
-- 7. Atomic SECURITY DEFINER RPC for Admin driver assignment / reassignment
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

  IF NOT COALESCE(v_order.shipping_confirmed, false)
     AND v_order.status = 'awaiting_admin_confirmation' THEN
    RAISE EXCEPTION 'Ongkir final pesanan harus dikonfirmasi sebelum menugaskan driver.';
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Tidak dapat mengubah driver pada pesanan yang sudah selesai atau dibatalkan.';
  END IF;

  v_prev_driver_id := v_order.driver_id;

  -- Unassign case
  IF p_driver_id IS NULL THEN
    UPDATE public.order_assignments
    SET is_active = false,
        unassigned_at = now(),
        change_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Penugasan dikosongkan oleh Admin')
    WHERE order_id = p_order_id
      AND is_active = true;

    UPDATE public.orders
    SET driver_id = NULL,
        driver_assigned_at = NULL,
        driver_assigned_by = NULL,
        driver_accepted_at = NULL,
        status = CASE WHEN status = 'driver_assigned' THEN 'confirmed' ELSE status END
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    IF v_prev_driver_id IS NOT NULL THEN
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

    RETURN v_updated;
  END IF;

  -- Validate target profile is a driver
  SELECT role, full_name INTO v_driver_role, v_driver_name
  FROM public.profiles
  WHERE id = p_driver_id;

  IF NOT FOUND OR v_driver_role <> 'driver' THEN
    RAISE EXCEPTION 'Pengguna yang dipilih bukan akun Mitra Driver yang valid.';
  END IF;

  -- Enforce availability rules (must be 'available' unless already assigned to THIS order)
  SELECT availability_status INTO v_availability
  FROM public.driver_availability
  WHERE driver_id = p_driver_id;

  v_availability := COALESCE(v_availability, 'available');

  IF v_prev_driver_id IS DISTINCT FROM p_driver_id AND v_availability <> 'available' THEN
    RAISE EXCEPTION 'Driver % sedang tidak tersedia (status: %). Pilih driver berstatus Tersedia.', v_driver_name, v_availability;
  END IF;

  -- No-op idempotent return if same driver already actively assigned
  IF v_prev_driver_id = p_driver_id AND EXISTS (
    SELECT 1 FROM public.order_assignments
    WHERE order_id = p_order_id AND driver_id = p_driver_id AND is_active = true
  ) THEN
    RETURN v_order;
  END IF;

  v_is_reassignment := (v_prev_driver_id IS NOT NULL AND v_prev_driver_id <> p_driver_id);
  v_activity_type := CASE WHEN v_is_reassignment THEN 'driver_changed' ELSE 'driver_assigned' END;

  -- Close previous active assignment atomically
  UPDATE public.order_assignments
  SET is_active = false,
      unassigned_at = now(),
      change_reason = COALESCE(NULLIF(trim(p_reason), ''), 'Diganti oleh Admin')
  WHERE order_id = p_order_id
    AND is_active = true;

  -- Insert new active assignment (unique partial index prevents duplicates)
  INSERT INTO public.order_assignments (order_id, driver_id, assigned_by, is_active, change_reason)
  VALUES (
    p_order_id,
    p_driver_id,
    auth.uid(),
    true,
    NULLIF(trim(p_reason), '')
  );

  v_next_status := CASE
    WHEN v_order.status = 'confirmed' THEN 'driver_assigned'
    ELSE v_order.status
  END;

  UPDATE public.orders
  SET driver_id = p_driver_id,
      driver_assigned_at = now(),
      driver_assigned_by = auth.uid(),
      driver_accepted_at = CASE WHEN v_is_reassignment THEN NULL ELSE driver_accepted_at END,
      status = v_next_status
  WHERE id = p_order_id
  RETURNING * INTO v_updated;

  -- Ensure driver availability row exists & mark busy
  INSERT INTO public.driver_availability (driver_id, availability_status)
  VALUES (p_driver_id, 'busy')
  ON CONFLICT (driver_id) DO UPDATE
    SET availability_status = 'busy', updated_at = now();

  -- If reassigned, free previous driver only if they have no other active orders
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
        WHEN v_is_reassignment THEN 'Driver diganti ke ' || v_driver_name || '.'
        ELSE 'Driver ' || v_driver_name || ' ditugaskan oleh Admin.'
      END
    ),
    auth.uid()
  );

  -- Create unread in-app notification for the newly assigned driver
  INSERT INTO public.driver_notifications (driver_id, order_id, title, body)
  VALUES (
    p_driver_id,
    p_order_id,
    'Tugas Pengantaran Baru: ' || v_order.order_code,
    'Anda ditugaskan mengantar pesanan untuk ' || v_order.customer_name || ' ke ' || v_order.delivery_address || '.'
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.assign_driver_to_order(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assign_driver_to_order(uuid, uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 8. Extend compute_order_shipping_fields() (shipping formula 100% UNCHANGED)
--    Validates driver transitions, protects financial fields & records logs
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
      NEW.driver_assigned_at := NULL;
      NEW.driver_assigned_by := NULL;
      NEW.driver_accepted_at := NULL;
      NEW.heading_to_umkm_at := NULL;
      NEW.picked_up_at := NULL;
      NEW.delivering_at := NULL;
      NEW.completed_at := NULL;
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

    IF NOT v_is_admin THEN
      IF OLD.driver_id IS DISTINCT FROM auth.uid() THEN
        RAISE EXCEPTION 'Hanya admin atau driver yang ditugaskan yang dapat memperbarui pesanan ini.';
      END IF;

      -- Drivers can NEVER alter financial, assignment, or WhatsApp confirmation fields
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

      -- Allow accepting task (setting driver_accepted_at while staying driver_assigned)
      IF NEW.driver_accepted_at IS NOT NULL AND OLD.driver_accepted_at IS NULL THEN
        NEW.driver_accepted_at := now();
      ELSE
        NEW.driver_accepted_at := OLD.driver_accepted_at;
      END IF;

      -- Validate driver fulfillment status transitions
      IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NOT (
          (OLD.status IN ('confirmed', 'driver_assigned') AND NEW.status IN ('heading_to_umkm', 'picking_up')) OR
          (OLD.status IN ('heading_to_umkm', 'picking_up') AND NEW.status IN ('picked_up', 'delivering')) OR
          (OLD.status = 'picked_up' AND NEW.status = 'delivering') OR
          (OLD.status = 'delivering' AND NEW.status = 'completed')
        ) THEN
          RAISE EXCEPTION 'Perubahan status dari % ke % tidak diizinkan untuk driver.', OLD.status, NEW.status;
        END IF;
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

  -- Server-side timestamps for confirmation & fulfillment stages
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
    IF NEW.status = 'picked_up' AND OLD.picked_up_at IS NULL THEN
      NEW.picked_up_at := now();
    END IF;
    IF NEW.status = 'delivering' AND OLD.delivering_at IS NULL THEN
      NEW.delivering_at := now();
    END IF;
    IF NEW.status = 'completed' AND OLD.completed_at IS NULL THEN
      NEW.completed_at := now();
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

-- AFTER UPDATE trigger to record status/confirmation/completion activity logs
-- and release driver availability automatically when order completes/cancels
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
      'status_changed',
      OLD.status,
      NEW.status,
      'Driver menerima tugas pengantaran.',
      auth.uid()
    );
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status NOT IN ('driver_assigned') THEN
    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      NEW.id,
      CASE WHEN NEW.status = 'completed' THEN 'order_completed' ELSE 'status_changed' END,
      OLD.status,
      NEW.status,
      CASE
        WHEN NEW.status = 'completed' THEN 'Pesanan selesai diantarkan.'
        ELSE 'Status pesanan diperbarui menjadi ' || NEW.status || '.'
      END,
      auth.uid()
    );
  END IF;

  -- Automatically set driver back to available when they have no remaining active orders
  IF NEW.driver_id IS NOT NULL
     AND NEW.status IN ('completed', 'cancelled')
     AND OLD.status NOT IN ('completed', 'cancelled') THEN
    UPDATE public.order_assignments
    SET is_active = false,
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

DROP TRIGGER IF EXISTS trg_orders_log_lifecycle ON public.orders;
CREATE TRIGGER trg_orders_log_lifecycle
  AFTER UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.log_order_lifecycle_activity();

-- ----------------------------------------------------------------------------
-- 9. RLS & least-privilege GRANTs ONLY on the NEW tables
--    (Existing table RLS policies remain completely untouched)
-- ----------------------------------------------------------------------------
ALTER TABLE public.driver_availability ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_activity_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.driver_availability FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.driver_availability TO authenticated;

REVOKE ALL ON TABLE public.order_assignments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.order_assignments TO authenticated;

REVOKE ALL ON TABLE public.order_activity_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.order_activity_logs TO authenticated;

REVOKE ALL ON TABLE public.driver_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.driver_notifications TO authenticated;
GRANT UPDATE (is_read, read_at) ON TABLE public.driver_notifications TO authenticated;

-- driver_availability policies
DROP POLICY IF EXISTS "driver_availability_select_self_or_admin" ON public.driver_availability;
CREATE POLICY "driver_availability_select_self_or_admin"
  ON public.driver_availability
  FOR SELECT
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "driver_availability_insert_self_or_admin" ON public.driver_availability;
CREATE POLICY "driver_availability_insert_self_or_admin"
  ON public.driver_availability
  FOR INSERT
  TO authenticated
  WITH CHECK (driver_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "driver_availability_update_self_or_admin" ON public.driver_availability;
CREATE POLICY "driver_availability_update_self_or_admin"
  ON public.driver_availability
  FOR UPDATE
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin())
  WITH CHECK (driver_id = auth.uid() OR public.is_admin());

-- order_assignments policies
DROP POLICY IF EXISTS "order_assignments_select_party_or_admin" ON public.order_assignments;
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

DROP POLICY IF EXISTS "order_assignments_write_admin" ON public.order_assignments;
CREATE POLICY "order_assignments_write_admin"
  ON public.order_assignments
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "order_assignments_update_admin" ON public.order_assignments;
CREATE POLICY "order_assignments_update_admin"
  ON public.order_assignments
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- order_activity_logs policies (append-only)
DROP POLICY IF EXISTS "order_activity_logs_select_party_or_admin" ON public.order_activity_logs;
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

DROP POLICY IF EXISTS "order_activity_logs_insert_admin" ON public.order_activity_logs;
CREATE POLICY "order_activity_logs_insert_admin"
  ON public.order_activity_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

-- driver_notifications policies
DROP POLICY IF EXISTS "driver_notifications_select_self_or_admin" ON public.driver_notifications;
CREATE POLICY "driver_notifications_select_self_or_admin"
  ON public.driver_notifications
  FOR SELECT
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "driver_notifications_insert_admin" ON public.driver_notifications;
CREATE POLICY "driver_notifications_insert_admin"
  ON public.driver_notifications
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "driver_notifications_update_self_or_admin" ON public.driver_notifications;
CREATE POLICY "driver_notifications_update_self_or_admin"
  ON public.driver_notifications
  FOR UPDATE
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin())
  WITH CHECK (driver_id = auth.uid() OR public.is_admin());

-- ----------------------------------------------------------------------------
-- 10. Enable Supabase Realtime publication idempotently
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.driver_notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.order_activity_logs;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END
$$;

COMMIT;
