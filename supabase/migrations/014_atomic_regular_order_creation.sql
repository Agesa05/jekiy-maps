-- ============================================================================
-- JEKIY — Migration 014: Atomic Regular Order Creation & Combined Driver +
--         Admin Service-Area / Address Verification
--
-- Business Flow (Regular Orders Only):
--   1. Buyer checkout (create_regular_order_atomic):
--      - Atomic single transaction: orders + order_stops + order_items.
--      - Authoritative DB lookup for UMKM (status = 'approved'), locations,
--        menus (is_available = true), and prices. product_subtotal computed
--        strictly on the server.
--      - Browser pin coordinates (p_delivery_latitude/longitude) are treated
--        ONLY as unverified hints (NEVER auto-marked service_area_status =
--        'inside'). Client-supplied route distance/duration and
--        routing_status = 'calculated' are ignored as final shipping proof.
--      - If any authoritative UMKM pickup (public.locations) OR the submitted
--        buyer pin falls outside all active service_areas -> marked 'outside',
--        service_area_review_status = 'pending', held at
--        status = 'awaiting_area_approval' / dispatch_status = 'waiting_driver'
--        (auto-dispatch blocked) and Admin notified.
--      - Otherwise -> service_area_status = 'unknown',
--        service_area_review_status = 'not_required' (does NOT flood Admin),
--        address_verification_status = 'unverified', status = 'waiting_driver',
--        dispatch_status = 'searching' so auto-dispatch assigns a driver for
--        initial stock, price, and address inspection.
--
--   2. Driver address verification & backend routing:
--      - driver_verify_regular_address(): ONLY accepts exception reports
--        ('out_of_area' | 'address_not_found'); rejects 'in_area' claims from
--        browsers. Clears any stale routing/shipping confirmation and logs
--        immutably to public.order_address_verification_logs.
--      - apply_verified_regular_order_address_from_backend(): service_role-only
--        RPC called by Edge Function `verify-regular-order-address`. Enforces
--        DB role, driver assignment, canonical audit outcomes, ALL order_stops
--        inside active service_areas, GPS proximity to delivery destination
--        (for driver 'in_area' / verified_in_area), and trusted backend OSRM
--        routing ('osrm_osm_backend'). Never overwrites buyer's original pin
--        and never fabricates shipping fee when routing fails.
--
--   3. Buyer price & shipping approval (buyer_approve_regular_order_pricing):
--      - Once products are available, address is verified, and final shipping
--        fee is calculated, regular order enters 'awaiting_price_confirmation'.
--      - Buyer reviews authoritative product_subtotal, verified route distance,
--        final shipping fee, and DP 70% breakdown (> Rp30.000, excluding
--        shipping), then approves. Only AFTER approval does the order advance
--        to 'awaiting_dp_payment' (if DP required) or 'purchasing' (if no DP).
--
--   4. Admin exception review (review_regular_order_area_as_admin):
--      - Strictly Admin-only for exceptions: 'approve_exception',
--        'update_service_area', or 'reject'.
--      - Records full audit logs and releases driver cleanly on 'reject'.
--      - Never alters custom_jastip, review_jastip_service_area_as_admin(),
--        DP 70% rules, revenue split, commissions, settlement, or old orders.
--
--   5. Legacy orders (address_verification_status IS NULL):
--      - Completely untouched and unaffected by the new Migration 014 gates.
--
-- Note:
--   This file is NOT executed automatically and has NOT been executed or tested
--   against Supabase. Review and run it manually in the Supabase SQL Editor
--   after migrations 001–013 are applied.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Pre-flight verification
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.orders') IS NULL
     OR to_regclass('public.order_stops') IS NULL
     OR to_regclass('public.order_items') IS NULL
     OR to_regclass('public.umkm') IS NULL
     OR to_regclass('public.locations') IS NULL
     OR to_regclass('public.menus') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.shipping_settings') IS NULL
     OR to_regclass('public.service_areas') IS NULL
     OR to_regclass('public.admin_notifications') IS NULL
     OR to_regclass('public.order_activity_logs') IS NULL
     OR to_regclass('public.order_assignments') IS NULL
     OR to_regclass('public.driver_availability') IS NULL THEN
    RAISE EXCEPTION 'Prasyarat migration 014 belum lengkap: pastikan migration 001–013 sudah dijalankan.';
  END IF;

  IF to_regprocedure('public.find_active_service_area(double precision, double precision)') IS NULL THEN
    RAISE EXCEPTION 'Fungsi public.find_active_service_area belum tersedia (pastikan migration 012 sudah dijalankan).';
  END IF;

  IF to_regprocedure('public.haversine_distance_km(double precision, double precision, double precision, double precision)') IS NULL THEN
    RAISE EXCEPTION 'Fungsi public.haversine_distance_km belum tersedia (pastikan migration 011–012 sudah dijalankan).';
  END IF;

  IF to_regprocedure('public.dispatch_order_to_nearest_driver(uuid, integer)') IS NULL THEN
    RAISE EXCEPTION 'Fungsi public.dispatch_order_to_nearest_driver belum tersedia (pastikan migration 011–013 sudah dijalankan).';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'order_type'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'dispatch_status'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'service_area_status'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'service_area_review_status'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'buyer_price_approved_at'
  ) THEN
    RAISE EXCEPTION 'Kolom wajib dari migration 011–012 pada public.orders tidak ditemukan.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.shipping_settings WHERE id = 1
  ) THEN
    RAISE EXCEPTION 'Data public.shipping_settings (id = 1) belum tersedia.';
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

  IF NOT EXISTS (
    SELECT 1
    FROM pg_trigger t
    WHERE t.tgrelid = 'public.order_items'::regclass
      AND t.tgname = 'trg_order_items_total'
      AND NOT t.tgisinternal
      AND t.tgenabled <> 'D'
  ) THEN
    RAISE EXCEPTION 'Trigger trg_order_items_total pada public.order_items tidak aktif.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('orders', 'order_stops', 'order_items')
      AND c.relrowsecurity = true
    HAVING count(*) = 3
  ) THEN
    RAISE EXCEPTION 'RLS harus aktif pada public.orders, public.order_stops, dan public.order_items sebelum migration 014 dijalankan.';
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. Additive columns on public.orders (NULL on legacy orders — zero backfill)
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS address_verification_status text,
  ADD COLUMN IF NOT EXISTS address_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS address_verified_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS address_verification_note text,
  ADD COLUMN IF NOT EXISTS address_verified_latitude double precision,
  ADD COLUMN IF NOT EXISTS address_verified_longitude double precision,
  ADD COLUMN IF NOT EXISTS driver_check_latitude double precision,
  ADD COLUMN IF NOT EXISTS driver_check_longitude double precision,
  ADD COLUMN IF NOT EXISTS driver_check_accuracy_m numeric(8,2),
  ADD COLUMN IF NOT EXISTS driver_check_captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS address_coord_mismatch_m numeric(10,2),
  ADD COLUMN IF NOT EXISTS address_verification_source text;

DO $$
DECLARE
  v_cname text;
BEGIN
  -- Idempotently refresh chk_orders_address_verification_status to include needs_confirmation
  FOR v_cname IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.orders'::regclass
      AND con.contype = 'c'
      AND con.conname = 'chk_orders_address_verification_status'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', v_cname);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT chk_orders_address_verification_status
    CHECK (
      address_verification_status IS NULL OR address_verification_status IN (
        'unverified',
        'verified_in_area',
        'out_of_area',
        'address_not_found',
        'needs_confirmation',
        'admin_approved',
        'admin_rejected'
      )
    );

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_driver_check_coords'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_driver_check_coords
      CHECK (
        (driver_check_latitude IS NULL OR (driver_check_latitude BETWEEN -90 AND 90))
        AND (driver_check_longitude IS NULL OR (driver_check_longitude BETWEEN -180 AND 180))
        AND (driver_check_accuracy_m IS NULL OR driver_check_accuracy_m >= 0)
        AND (address_coord_mismatch_m IS NULL OR address_coord_mismatch_m >= 0)
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_address_verification_source'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_address_verification_source
      CHECK (
        address_verification_source IS NULL OR address_verification_source IN (
          'backend_edge_fn',
          'driver_exception_report',
          'admin_review'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_orders_address_verified_coords'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT chk_orders_address_verified_coords
      CHECK (
        (address_verified_latitude IS NULL OR (address_verified_latitude BETWEEN -90 AND 90))
        AND (address_verified_longitude IS NULL OR (address_verified_longitude BETWEEN -180 AND 180))
      );
  END IF;

  -- Idempotently extend chk_order_activity_logs_type (preserving all Migration 012 values)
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
        'whatsapp_notification',
        -- Migration 014 additive activity types
        'address_verified_in_area',
        'address_routing_failed',
        'address_out_of_area',
        'address_not_found',
        'address_needs_confirmation',
        'address_backend_verified',
        'regular_price_shipping_approved',
        'regular_area_exception_approved',
        'regular_area_rejected',
        'regular_shipping_recalculated',
        'service_area_updated_for_order'
      )
    );
END
$$;

-- ----------------------------------------------------------------------------
-- 3. Immutable audit log table: public.order_address_verification_logs
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_address_verification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role text NOT NULL CHECK (actor_role IN ('driver', 'admin', 'system')),
  outcome text NOT NULL CHECK (
    outcome IN (
      'in_area',
      'out_of_area',
      'address_not_found',
      'coord_mismatch',
      'driver_gps_invalid',
      'needs_buyer_confirmation',
      'admin_approved_exception',
      'admin_rejected',
      'admin_area_updated',
      'routing_failed',
      'shipping_calculated'
    )
  ),
  previous_status text,
  new_status text,
  reported_latitude double precision
    CHECK (reported_latitude IS NULL OR (reported_latitude BETWEEN -90 AND 90)),
  reported_longitude double precision
    CHECK (reported_longitude IS NULL OR (reported_longitude BETWEEN -180 AND 180)),
  driver_gps_latitude double precision
    CHECK (driver_gps_latitude IS NULL OR (driver_gps_latitude BETWEEN -90 AND 90)),
  driver_gps_longitude double precision
    CHECK (driver_gps_longitude IS NULL OR (driver_gps_longitude BETWEEN -180 AND 180)),
  driver_gps_accuracy_m numeric(8,2)
    CHECK (driver_gps_accuracy_m IS NULL OR driver_gps_accuracy_m >= 0),
  driver_gps_captured_at timestamptz,
  buyer_pin_latitude double precision
    CHECK (buyer_pin_latitude IS NULL OR (buyer_pin_latitude BETWEEN -90 AND 90)),
  buyer_pin_longitude double precision
    CHECK (buyer_pin_longitude IS NULL OR (buyer_pin_longitude BETWEEN -180 AND 180)),
  pin_mismatch_meters numeric(10,2)
    CHECK (pin_mismatch_meters IS NULL OR pin_mismatch_meters >= 0),
  verification_source text,
  matched_service_area_id uuid REFERENCES public.service_areas(id) ON DELETE SET NULL,
  matched_service_area_name text,
  routing_provider text,
  route_distance_km numeric(8,3)
    CHECK (route_distance_km IS NULL OR route_distance_km >= 0),
  route_duration_minutes numeric(8,2)
    CHECK (route_duration_minutes IS NULL OR route_duration_minutes >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Additive columns if order_address_verification_logs was created by an earlier draft of Migration 014
ALTER TABLE public.order_address_verification_logs
  ADD COLUMN IF NOT EXISTS driver_gps_latitude double precision,
  ADD COLUMN IF NOT EXISTS driver_gps_longitude double precision,
  ADD COLUMN IF NOT EXISTS driver_gps_accuracy_m numeric(8,2),
  ADD COLUMN IF NOT EXISTS driver_gps_captured_at timestamptz,
  ADD COLUMN IF NOT EXISTS buyer_pin_latitude double precision,
  ADD COLUMN IF NOT EXISTS buyer_pin_longitude double precision,
  ADD COLUMN IF NOT EXISTS pin_mismatch_meters numeric(10,2),
  ADD COLUMN IF NOT EXISTS verification_source text;

DO $$
DECLARE
  v_cname text;
BEGIN
  FOR v_cname IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'public.order_address_verification_logs'::regclass
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%outcome%'
  LOOP
    EXECUTE format('ALTER TABLE public.order_address_verification_logs DROP CONSTRAINT %I', v_cname);
  END LOOP;

  ALTER TABLE public.order_address_verification_logs
    ADD CONSTRAINT chk_order_addr_verif_logs_outcome
    CHECK (
      outcome IN (
        'in_area',
        'out_of_area',
        'address_not_found',
        'coord_mismatch',
        'driver_gps_invalid',
        'needs_buyer_confirmation',
        'admin_approved_exception',
        'admin_rejected',
        'admin_area_updated',
        'routing_failed',
        'shipping_calculated'
      )
    );
END
$$;

CREATE INDEX IF NOT EXISTS idx_order_addr_verif_logs_order_created
  ON public.order_address_verification_logs(order_id, created_at DESC);

ALTER TABLE public.order_address_verification_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_address_verification_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.order_address_verification_logs TO authenticated;

DROP POLICY IF EXISTS "order_addr_verif_logs_select_authorized" ON public.order_address_verification_logs;
CREATE POLICY "order_addr_verif_logs_select_authorized"
  ON public.order_address_verification_logs
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = order_address_verification_logs.order_id
        AND (o.customer_id = auth.uid() OR o.driver_id = auth.uid())
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Additive BEFORE INSERT OR UPDATE guard trigger
--    Named trg_orders_z_* so PostgreSQL runs it AFTER trg_orders_compute_shipping.
--    Strictly scoped to order_type = 'regular'. Legacy rows
--    (address_verification_status IS NULL) and custom_jastip are untouched.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_unverified_regular_order_geo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_has_active_area boolean := false;
  v_delivery_outside boolean := false;
  v_is_admin boolean;
  v_is_system_rpc boolean;
  v_area_ok boolean;
BEGIN
  IF COALESCE(NEW.order_type, 'regular') <> 'regular' THEN
    RETURN NEW;
  END IF;

  v_is_admin := public.is_admin();
  v_is_system_rpc := (COALESCE(current_setting('jekiy.system_rpc', true), 'off') = 'on');

  IF TG_OP = 'INSERT' THEN
    -- Direct Admin INSERTs keep working; create_regular_order_atomic() applies
    -- the exact unverified-location rules explicitly for both buyers & Admin tests.
    IF v_is_admin THEN
      RETURN NEW;
    END IF;

    -- Never trust browser-computed route distance/duration as verified final shipping
    NEW.routing_status := CASE
      WHEN NEW.delivery_latitude IS NULL OR NEW.delivery_longitude IS NULL THEN 'missing_coordinates'
      ELSE 'pending_admin_review'
    END;
    NEW.routing_provider := NULL;
    NEW.route_distance_km := NULL;
    NEW.route_duration_minutes := NULL;

    NEW.additional_distance_km := NULL;
    NEW.additional_km_billed := NULL;
    NEW.distance_fee := NULL;
    NEW.umkm_extra_fee := NULL;
    NEW.total_shipping_fee := NULL;
    NEW.jekiy_share := NULL;
    NEW.driver_share := NULL;
    NEW.total_estimated_payment := NULL;
    NEW.final_payment_due := NULL;

    NEW.shipping_confirmed := false;
    NEW.shipping_confirmed_at := NULL;
    NEW.shipping_confirmed_by := NULL;

    NEW.buyer_price_approved_at := NULL;
    NEW.buyer_price_approved_by := NULL;

    NEW.address_verified_at := NULL;
    NEW.address_verified_by := NULL;
    NEW.address_verification_note := NULL;
    NEW.address_verified_latitude := NULL;
    NEW.address_verified_longitude := NULL;
    NEW.driver_check_latitude := NULL;
    NEW.driver_check_longitude := NULL;
    NEW.driver_check_accuracy_m := NULL;
    NEW.driver_check_captured_at := NULL;
    NEW.address_coord_mismatch_m := NULL;
    NEW.address_verification_source := NULL;

    -- Never auto-mark a regular order as verified 'inside' from browser coordinates
    NEW.service_area_id := NULL;
    NEW.service_area_name_snapshot := NULL;

    SELECT EXISTS (SELECT 1 FROM public.service_areas sa WHERE sa.is_active = true)
    INTO v_has_active_area;

    IF v_has_active_area
       AND NEW.delivery_latitude IS NOT NULL
       AND NEW.delivery_longitude IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.find_active_service_area(NEW.delivery_latitude, NEW.delivery_longitude)
       ) THEN
      v_delivery_outside := true;
    END IF;

    IF v_delivery_outside THEN
      NEW.address_verification_status := 'out_of_area';
      NEW.service_area_status := 'outside';
      NEW.service_area_review_status := 'pending';
      NEW.status := 'awaiting_area_approval';
      NEW.dispatch_status := 'waiting_driver';
    ELSE
      -- Unverified browser hint: wait for driver check without flooding Admin
      NEW.address_verification_status := 'unverified';
      NEW.service_area_status := 'unknown';
      NEW.service_area_review_status := 'not_required';
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': leave legacy regular orders (created before Migration 014) untouched
  IF OLD.address_verification_status IS NULL AND NEW.address_verification_status IS NULL THEN
    RETURN NEW;
  END IF;

  -- Non-admin direct UPDATEs cannot mutate address verification, driver GPS evidence,
  -- routing provider/distance/duration, or buyer approval fields
  IF NOT v_is_admin AND NOT v_is_system_rpc THEN
    NEW.address_verification_status := OLD.address_verification_status;
    NEW.address_verified_at := OLD.address_verified_at;
    NEW.address_verified_by := OLD.address_verified_by;
    NEW.address_verification_note := OLD.address_verification_note;
    NEW.address_verified_latitude := OLD.address_verified_latitude;
    NEW.address_verified_longitude := OLD.address_verified_longitude;
    NEW.driver_check_latitude := OLD.driver_check_latitude;
    NEW.driver_check_longitude := OLD.driver_check_longitude;
    NEW.driver_check_accuracy_m := OLD.driver_check_accuracy_m;
    NEW.driver_check_captured_at := OLD.driver_check_captured_at;
    NEW.address_coord_mismatch_m := OLD.address_coord_mismatch_m;
    NEW.address_verification_source := OLD.address_verification_source;
    NEW.service_area_status := OLD.service_area_status;
    NEW.service_area_id := OLD.service_area_id;
    NEW.service_area_name_snapshot := OLD.service_area_name_snapshot;
    NEW.service_area_review_status := OLD.service_area_review_status;
    NEW.routing_status := OLD.routing_status;
    NEW.routing_provider := OLD.routing_provider;
    NEW.route_distance_km := OLD.route_distance_km;
    NEW.route_duration_minutes := OLD.route_duration_minutes;
    NEW.delivery_latitude := OLD.delivery_latitude;
    NEW.delivery_longitude := OLD.delivery_longitude;
    NEW.delivery_address := OLD.delivery_address;
    NEW.buyer_price_approved_at := OLD.buyer_price_approved_at;
    NEW.buyer_price_approved_by := OLD.buyer_price_approved_by;
  END IF;

  -- Enforce address/area/backend-routing/buyer-approval gates on Migration 014+ regular orders
  v_area_ok := (
    NEW.service_area_status = 'inside'
    OR (NEW.service_area_review_status = 'approved' AND NEW.address_verification_status = 'admin_approved')
  );

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status = 'awaiting_price_confirmation' THEN
    IF NEW.address_verification_status NOT IN ('verified_in_area', 'admin_approved')
       OR NOT v_area_ok THEN
      RAISE EXCEPTION 'Konfirmasi harga belum dapat dibuka sebelum alamat tujuan terverifikasi dalam area layanan atau disetujui Admin.';
    END IF;

    IF NEW.routing_status <> 'calculated'
       OR COALESCE(NEW.routing_provider, '') NOT IN ('osrm_osm_backend', 'admin_verified')
       OR NEW.route_distance_km IS NULL
       OR NEW.total_shipping_fee IS NULL THEN
      RAISE EXCEPTION 'Konfirmasi harga belum dapat dibuka sebelum jarak rute OSRM backend atau jarak verifikasi Admin tersedia dan ongkir final terhitung.';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('awaiting_dp_payment', 'dp_pending_verification', 'dp_verified') THEN
    IF NEW.address_verification_status NOT IN ('verified_in_area', 'admin_approved')
       OR NOT v_area_ok THEN
      RAISE EXCEPTION 'DP tidak dapat diminta sebelum alamat tujuan terverifikasi dalam area layanan atau disetujui Admin.';
    END IF;

    IF NEW.routing_status <> 'calculated'
       OR COALESCE(NEW.routing_provider, '') NOT IN ('osrm_osm_backend', 'admin_verified')
       OR NEW.route_distance_km IS NULL
       OR NEW.total_shipping_fee IS NULL THEN
      RAISE EXCEPTION 'DP tidak dapat diminta sebelum jarak rute OSRM backend atau jarak verifikasi Admin tersedia dan ongkir final terhitung.';
    END IF;

    IF NEW.buyer_price_approved_at IS NULL THEN
      RAISE EXCEPTION 'DP tidak dapat diminta sebelum pembeli menyetujui rincian harga dan ongkir final.';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('purchasing', 'picked_up', 'delivering', 'completed') THEN
    IF NEW.address_verification_status NOT IN ('verified_in_area', 'admin_approved')
       OR NOT v_area_ok THEN
      RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: alamat tujuan belum terverifikasi dalam area layanan atau disetujui Admin.';
    END IF;

    IF NEW.routing_status <> 'calculated'
       OR COALESCE(NEW.routing_provider, '') NOT IN ('osrm_osm_backend', 'admin_verified')
       OR NEW.route_distance_km IS NULL
       OR NEW.total_shipping_fee IS NULL THEN
      RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: jarak rute OSRM backend atau jarak verifikasi Admin belum terverifikasi.';
    END IF;

    IF NEW.buyer_price_approved_at IS NULL THEN
      RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: pembeli belum menyetujui harga produk dan ongkir final.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_unverified_regular_order_geo() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_z_guard_unverified_regular_geo ON public.orders;
CREATE TRIGGER trg_orders_z_guard_unverified_regular_geo
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_unverified_regular_order_geo();

-- ----------------------------------------------------------------------------
-- 5. Atomic RPC: create_regular_order_atomic (same 12-param signature)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_regular_order_atomic(
  p_customer_name text,
  p_customer_phone text,
  p_delivery_address text,
  p_delivery_latitude double precision,
  p_delivery_longitude double precision,
  p_notes text,
  p_routing_status text,
  p_routing_provider text,
  p_route_distance_km numeric,
  p_route_duration_minutes numeric,
  p_stops jsonb,
  p_items jsonb
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  c_uuid_regex constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';

  v_uid uuid;
  v_customer_name text;
  v_customer_phone text;
  v_delivery_address text;
  v_notes text;
  v_safe_routing_status text;
  v_client_distance_hint text := NULL;

  v_has_active_area boolean := false;
  v_pickup_outside_area boolean := false;
  v_delivery_outside_area boolean := false;
  v_target_service_area_status text;
  v_target_review_status text;
  v_target_addr_verif_status text;
  v_target_status text;
  v_target_dispatch_status text;

  v_stop jsonb;
  v_item jsonb;
  v_stop_count integer;
  v_item_count integer;
  v_pickup_order integer;

  v_umkm_id_text text;
  v_umkm_id uuid;
  v_umkm_row RECORD;
  v_stop_umkm_ids uuid[] := ARRAY[]::uuid[];
  v_item_umkm_ids uuid[] := ARRAY[]::uuid[];
  v_validated_stops jsonb := '[]'::jsonb;

  v_item_umkm_id_text text;
  v_item_umkm_id uuid;
  v_menu_id_text text;
  v_menu_id uuid;
  v_seen_menu_ids uuid[] := ARRAY[]::uuid[];
  v_menu_row RECORD;
  v_quantity_text text;
  v_quantity integer;

  v_subtotal bigint := 0;
  v_db_items_total bigint := 0;
  v_validated_items jsonb := '[]'::jsonb;
  v_order public.orders%ROWTYPE;
  v_notif_title text;
  v_notif_body text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Anda harus masuk terlebih dahulu untuk membuat pesanan.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_uid) THEN
    RAISE EXCEPTION 'Profil pengguna tidak ditemukan. Silakan masuk ulang.';
  END IF;

  v_customer_name := trim(COALESCE(p_customer_name, ''));
  IF char_length(v_customer_name) < 2 OR char_length(v_customer_name) > 150 THEN
    RAISE EXCEPTION 'Nama penerima harus antara 2 hingga 150 karakter.';
  END IF;

  v_customer_phone := NULLIF(trim(COALESCE(p_customer_phone, '')), '');
  IF v_customer_phone IS NOT NULL AND char_length(v_customer_phone) > 40 THEN
    RAISE EXCEPTION 'Nomor telepon penerima terlalu panjang.';
  END IF;

  v_delivery_address := trim(COALESCE(p_delivery_address, ''));
  IF char_length(v_delivery_address) < 5 OR char_length(v_delivery_address) > 500 THEN
    RAISE EXCEPTION 'Alamat pengantaran harus antara 5 hingga 500 karakter.';
  END IF;

  v_notes := NULLIF(trim(COALESCE(p_notes, '')), '');
  IF v_notes IS NOT NULL AND char_length(v_notes) > 1000 THEN
    RAISE EXCEPTION 'Catatan pesanan maksimal 1000 karakter.';
  END IF;

  IF (p_delivery_latitude IS NULL) <> (p_delivery_longitude IS NULL) THEN
    RAISE EXCEPTION 'Koordinat pengantaran (latitude dan longitude) harus lengkap berpasangan.';
  END IF;

  IF p_delivery_latitude IS NOT NULL THEN
    IF NOT (p_delivery_latitude >= -90 AND p_delivery_latitude <= 90)
       OR NOT (p_delivery_longitude >= -180 AND p_delivery_longitude <= 180) THEN
      RAISE EXCEPTION 'Koordinat pengantaran di luar rentang yang valid.';
    END IF;
  END IF;

  v_safe_routing_status := CASE
    WHEN p_delivery_latitude IS NULL OR p_delivery_longitude IS NULL THEN 'missing_coordinates'
    ELSE 'pending_admin_review'
  END;

  IF p_route_distance_km IS NOT NULL
     AND p_route_distance_km >= 0
     AND p_route_distance_km <= 500 THEN
    v_client_distance_hint := ROUND(p_route_distance_km, 2)::text || ' km';
  END IF;

  IF p_stops IS NULL OR jsonb_typeof(p_stops) <> 'array' THEN
    RAISE EXCEPTION 'Daftar UMKM penjemputan harus berupa array JSON.';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Daftar produk pesanan harus berupa array JSON.';
  END IF;

  v_stop_count := jsonb_array_length(p_stops);
  v_item_count := jsonb_array_length(p_items);

  IF v_stop_count < 1 OR v_stop_count > 20 THEN
    RAISE EXCEPTION 'Jumlah Mitra UMKM penjemputan harus antara 1 hingga 20.';
  END IF;

  IF v_item_count < 1 OR v_item_count > 100 THEN
    RAISE EXCEPTION 'Jumlah item produk pesanan harus antara 1 hingga 100.';
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.service_areas sa WHERE sa.is_active = true)
  INTO v_has_active_area;

  -- Validate stops strictly from DB (public.umkm + public.locations)
  FOR v_stop IN SELECT * FROM jsonb_array_elements(p_stops)
  LOOP
    IF jsonb_typeof(v_stop) <> 'object' THEN
      RAISE EXCEPTION 'Format data UMKM penjemputan tidak valid.';
    END IF;

    v_umkm_id_text := trim(COALESCE(v_stop->>'umkm_id', ''));
    IF v_umkm_id_text !~ c_uuid_regex THEN
      RAISE EXCEPTION 'ID UMKM penjemputan tidak valid.';
    END IF;
    v_umkm_id := v_umkm_id_text::uuid;

    IF v_umkm_id = ANY(v_stop_umkm_ids) THEN
      RAISE EXCEPTION 'Duplikasi UMKM dalam urutan penjemputan tidak diperbolehkan.';
    END IF;

    SELECT
      u.id,
      u.business_name,
      u.status,
      l.address AS location_address,
      l.latitude AS location_lat,
      l.longitude AS location_lng
    INTO v_umkm_row
    FROM public.umkm u
    JOIN public.locations l ON l.id = u.location_id
    WHERE u.id = v_umkm_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'UMKM atau lokasi UMKM dengan ID % tidak ditemukan.', v_umkm_id;
    END IF;

    IF v_umkm_row.status <> 'approved' THEN
      RAISE EXCEPTION 'UMKM % belum aktif atau tidak dapat menerima pesanan.', v_umkm_row.business_name;
    END IF;

    IF v_has_active_area AND NOT EXISTS (
      SELECT 1 FROM public.find_active_service_area(v_umkm_row.location_lat, v_umkm_row.location_lng)
    ) THEN
      v_pickup_outside_area := true;
    END IF;

    v_stop_umkm_ids := array_append(v_stop_umkm_ids, v_umkm_id);

    v_validated_stops := v_validated_stops || jsonb_build_array(
      jsonb_build_object(
        'umkm_id', v_umkm_row.id,
        'umkm_name_snapshot', v_umkm_row.business_name,
        'location_address_snapshot', v_umkm_row.location_address,
        'location_lat_snapshot', v_umkm_row.location_lat,
        'location_lng_snapshot', v_umkm_row.location_lng
      )
    );
  END LOOP;

  -- Check if submitted buyer pin itself falls outside active areas
  IF v_has_active_area
     AND p_delivery_latitude IS NOT NULL
     AND p_delivery_longitude IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.find_active_service_area(p_delivery_latitude, p_delivery_longitude)
     ) THEN
    v_delivery_outside_area := true;
  END IF;

  IF v_pickup_outside_area OR v_delivery_outside_area THEN
    v_target_service_area_status := 'outside';
    v_target_review_status := 'pending';
    v_target_addr_verif_status := 'out_of_area';
    v_target_status := 'awaiting_area_approval';
    v_target_dispatch_status := 'waiting_driver';
  ELSE
    -- Eligible for auto-dispatch so a driver performs initial stock/price/address check.
    -- Admin is NOT notified here (Admin only handles exceptions).
    v_target_service_area_status := 'unknown';
    v_target_review_status := 'not_required';
    v_target_addr_verif_status := 'unverified';
    v_target_status := 'waiting_driver';
    v_target_dispatch_status := 'searching';
  END IF;

  -- Validate every line item strictly against public.menus
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Format data item produk tidak valid.';
    END IF;

    v_item_umkm_id_text := trim(COALESCE(v_item->>'umkm_id', ''));
    IF v_item_umkm_id_text !~ c_uuid_regex THEN
      RAISE EXCEPTION 'Item produk tidak memiliki ID UMKM yang valid.';
    END IF;
    v_item_umkm_id := v_item_umkm_id_text::uuid;

    IF NOT (v_item_umkm_id = ANY(v_stop_umkm_ids)) THEN
      RAISE EXCEPTION 'Item produk harus berasal dari UMKM yang dipilih pada urutan penjemputan.';
    END IF;

    v_menu_id_text := trim(COALESCE(v_item->>'menu_id', ''));
    IF v_menu_id_text = '' OR v_menu_id_text !~ c_uuid_regex THEN
      RAISE EXCEPTION 'Setiap produk pada pesanan reguler wajib memiliki menu_id katalog yang valid.';
    END IF;
    v_menu_id := v_menu_id_text::uuid;

    IF v_menu_id = ANY(v_seen_menu_ids) THEN
      RAISE EXCEPTION 'Duplikasi item menu dalam satu pesanan tidak diperbolehkan.';
    END IF;

    IF COALESCE(jsonb_typeof(v_item->'quantity'), '') <> 'number' THEN
      RAISE EXCEPTION 'Kuantitas produk harus berupa angka bulat positif.';
    END IF;

    v_quantity_text := v_item->>'quantity';
    IF v_quantity_text !~ '^[0-9]{1,3}$' THEN
      RAISE EXCEPTION 'Kuantitas produk harus berupa bilangan bulat antara 1 hingga 999.';
    END IF;
    v_quantity := v_quantity_text::integer;
    IF v_quantity < 1 OR v_quantity > 999 THEN
      RAISE EXCEPTION 'Kuantitas produk harus antara 1 hingga 999.';
    END IF;

    SELECT m.id, m.umkm_id, m.name, m.price, m.is_available
    INTO v_menu_row
    FROM public.menus m
    WHERE m.id = v_menu_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Menu dengan ID % tidak ditemukan.', v_menu_id;
    END IF;

    IF v_menu_row.umkm_id <> v_item_umkm_id THEN
      RAISE EXCEPTION 'Menu % tidak sesuai dengan UMKM yang dipilih.', v_menu_row.name;
    END IF;

    IF NOT COALESCE(v_menu_row.is_available, false) THEN
      RAISE EXCEPTION 'Menu % sedang tidak tersedia.', v_menu_row.name;
    END IF;

    IF v_menu_row.price IS NULL OR v_menu_row.price < 0 THEN
      RAISE EXCEPTION 'Harga menu % di katalog tidak valid.', v_menu_row.name;
    END IF;

    v_seen_menu_ids := array_append(v_seen_menu_ids, v_menu_id);
    IF NOT (v_item_umkm_id = ANY(v_item_umkm_ids)) THEN
      v_item_umkm_ids := array_append(v_item_umkm_ids, v_item_umkm_id);
    END IF;

    v_subtotal := v_subtotal + (v_menu_row.price::bigint * v_quantity::bigint);
    IF v_subtotal > 2147483647 THEN
      RAISE EXCEPTION 'Total harga produk melebihi batas maksimum yang didukung.';
    END IF;

    v_validated_items := v_validated_items || jsonb_build_array(
      jsonb_build_object(
        'umkm_id', v_item_umkm_id,
        'menu_id', v_menu_row.id,
        'item_name_snapshot', v_menu_row.name,
        'unit_price_snapshot', v_menu_row.price,
        'quantity', v_quantity
      )
    );
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM unnest(v_stop_umkm_ids) AS s_id
    WHERE NOT (s_id = ANY(v_item_umkm_ids))
  ) THEN
    RAISE EXCEPTION 'Setiap UMKM pada urutan penjemputan wajib memiliki minimal satu item produk yang dipesan.';
  END IF;

  IF v_subtotal <= 0 THEN
    RAISE EXCEPTION 'Total harga produk pesanan reguler wajib lebih dari Rp0.';
  END IF;

  INSERT INTO public.orders (
    customer_id,
    customer_name,
    customer_phone,
    delivery_address,
    delivery_latitude,
    delivery_longitude,
    notes,
    order_type,
    routing_status,
    routing_provider,
    route_distance_km,
    route_duration_minutes,
    total_umkm,
    product_subtotal,
    service_area_status,
    service_area_review_status,
    address_verification_status,
    status,
    dispatch_status,
    shipping_confirmed,
    payment_status,
    settlement_status
  )
  VALUES (
    v_uid,
    v_customer_name,
    v_customer_phone,
    v_delivery_address,
    p_delivery_latitude,
    p_delivery_longitude,
    v_notes,
    'regular',
    v_safe_routing_status,
    NULL,
    NULL,
    NULL,
    v_stop_count,
    v_subtotal::integer,
    v_target_service_area_status,
    v_target_review_status,
    v_target_addr_verif_status,
    v_target_status,
    v_target_dispatch_status,
    false,
    'unpaid',
    'pending'
  )
  RETURNING * INTO v_order;

  -- Reconcile authoritative state if trg_orders_compute_shipping reset
  -- service_area_status / status (e.g. out-of-area UMKM pickup or Admin test order)
  IF v_order.service_area_status IS DISTINCT FROM v_target_service_area_status
     OR v_order.service_area_review_status IS DISTINCT FROM v_target_review_status
     OR v_order.address_verification_status IS DISTINCT FROM v_target_addr_verif_status
     OR v_order.status IS DISTINCT FROM v_target_status
     OR v_order.dispatch_status IS DISTINCT FROM v_target_dispatch_status
     OR v_order.service_area_id IS NOT NULL
     OR v_order.service_area_name_snapshot IS NOT NULL THEN
    BEGIN
      PERFORM set_config('jekiy.system_rpc', 'on', true);

      UPDATE public.orders
      SET service_area_status = v_target_service_area_status,
          service_area_review_status = v_target_review_status,
          service_area_id = NULL,
          service_area_name_snapshot = NULL,
          address_verification_status = v_target_addr_verif_status,
          status = v_target_status,
          dispatch_status = v_target_dispatch_status
      WHERE id = v_order.id
      RETURNING * INTO v_order;

      PERFORM set_config('jekiy.system_rpc', 'off', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('jekiy.system_rpc', 'off', true);
        RAISE;
    END;
  END IF;

  -- Insert authoritative pickup stops
  v_pickup_order := 0;
  FOR v_stop IN SELECT * FROM jsonb_array_elements(v_validated_stops)
  LOOP
    v_pickup_order := v_pickup_order + 1;
    INSERT INTO public.order_stops (
      order_id,
      umkm_id,
      pickup_order,
      umkm_name_snapshot,
      location_address_snapshot,
      location_lat_snapshot,
      location_lng_snapshot
    )
    VALUES (
      v_order.id,
      (v_stop->>'umkm_id')::uuid,
      v_pickup_order,
      v_stop->>'umkm_name_snapshot',
      v_stop->>'location_address_snapshot',
      (v_stop->>'location_lat_snapshot')::double precision,
      (v_stop->>'location_lng_snapshot')::double precision
    );
  END LOOP;

  -- Insert authoritative line items
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_validated_items)
  LOOP
    INSERT INTO public.order_items (
      order_id,
      umkm_id,
      menu_id,
      item_name_snapshot,
      unit_price_snapshot,
      quantity
    )
    VALUES (
      v_order.id,
      (v_item->>'umkm_id')::uuid,
      (v_item->>'menu_id')::uuid,
      v_item->>'item_name_snapshot',
      (v_item->>'unit_price_snapshot')::integer,
      (v_item->>'quantity')::integer
    );
  END LOOP;

  -- Atomic integrity assertions inside the same transaction
  IF v_order.order_type <> 'regular' THEN
    RAISE EXCEPTION 'Integritas pesanan gagal: jenis pesanan bukan regular.';
  END IF;

  IF v_order.shipping_confirmed = true OR v_order.total_shipping_fee IS NOT NULL OR v_order.route_distance_km IS NOT NULL THEN
    RAISE EXCEPTION 'Integritas pesanan gagal: ongkir/jarak dari client tidak boleh langsung menjadi nilai final.';
  END IF;

  IF v_order.service_area_status = 'inside' OR v_order.address_verification_status IS NULL THEN
    RAISE EXCEPTION 'Integritas pesanan gagal: area pengantaran dari client tidak boleh otomatis terverifikasi inside.';
  END IF;

  IF (SELECT count(*) FROM public.order_stops os WHERE os.order_id = v_order.id) <> v_stop_count THEN
    RAISE EXCEPTION 'Integritas pesanan gagal: jumlah titik jemput UMKM tidak sesuai.';
  END IF;

  SELECT COALESCE(SUM(oi.line_total), 0)::bigint
  INTO v_db_items_total
  FROM public.order_items oi
  WHERE oi.order_id = v_order.id;

  IF (SELECT count(*) FROM public.order_items oi WHERE oi.order_id = v_order.id) <> v_item_count THEN
    RAISE EXCEPTION 'Integritas pesanan gagal: jumlah item produk tersimpan tidak sesuai.';
  END IF;

  IF v_db_items_total <= 0 OR v_db_items_total <> v_order.product_subtotal::bigint THEN
    RAISE EXCEPTION 'Integritas pesanan gagal: total item produk tidak cocok dengan subtotal pesanan.';
  END IF;

  -- Notify Admin ONLY for genuine exceptions (outside active service area).
  -- Normal regular orders proceed directly to auto-dispatch for driver verification.
  IF v_target_service_area_status = 'outside' THEN
    v_notif_title := 'Area Pesanan Reguler di Luar Layanan: ' || v_order.order_code;
    v_notif_body := 'Pesanan reguler ' || v_order.order_code ||
      CASE
        WHEN v_pickup_outside_area AND v_delivery_outside_area THEN ' memiliki titik UMKM dan pin alamat antar di luar wilayah layanan aktif.'
        WHEN v_pickup_outside_area THEN ' memiliki titik UMKM di luar wilayah layanan aktif.'
        ELSE ' memiliki pin alamat antar di luar wilayah layanan aktif.'
      END ||
      ' Auto-dispatch ditahan (awaiting_area_approval) dan ongkir final belum ditetapkan.' ||
      CASE WHEN v_client_distance_hint IS NOT NULL THEN ' Estimasi browser (belum terverifikasi): ' || v_client_distance_hint || '.' ELSE '' END;

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (v_order.id, 'address_issue', v_notif_title, v_notif_body);

    INSERT INTO public.order_address_verification_logs (
      order_id, actor_id, actor_role, outcome, previous_status, new_status,
      reported_latitude, reported_longitude, notes
    )
    VALUES (
      v_order.id, v_uid, 'system', 'out_of_area', 'unverified', 'out_of_area',
      p_delivery_latitude, p_delivery_longitude,
      CASE
        WHEN v_pickup_outside_area THEN 'Lokasi UMKM resmi berada di luar wilayah layanan aktif.'
        ELSE 'Pin koordinat pengantaran awal berada di luar wilayah layanan aktif.'
      END
    );
  END IF;

  RETURN v_order;
END;
$$;

REVOKE ALL ON FUNCTION public.create_regular_order_atomic(
  text, text, text, double precision, double precision, text, text, text, numeric, numeric, jsonb, jsonb
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_regular_order_atomic(
  text, text, text, double precision, double precision, text, text, text, numeric, numeric, jsonb, jsonb
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. RPC: Driver reports regular delivery address verification
--    ('in_area' | 'out_of_area' | 'address_not_found')
-- ----------------------------------------------------------------------------
--    Hardened: browser CANNOT claim 'in_area' or pass routing_provider/distance.
--    Old 8-parameter overload is explicitly dropped so no bypass remains.
--    'in_area' verification + OSRM routing MUST pass through the trusted
--    Supabase Edge Function `verify-regular-order-address`, which invokes
--    `apply_verified_regular_order_address_from_backend()` via service_role.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.driver_verify_regular_address(
  uuid, text, text, double precision, double precision, numeric, numeric, text
);

CREATE OR REPLACE FUNCTION public.driver_verify_regular_address(
  p_order_id uuid,
  p_outcome text,
  p_note text DEFAULT NULL,
  p_reported_latitude double precision DEFAULT NULL,
  p_reported_longitude double precision DEFAULT NULL,
  p_driver_gps_latitude double precision DEFAULT NULL,
  p_driver_gps_longitude double precision DEFAULT NULL,
  p_driver_gps_accuracy_m numeric DEFAULT NULL,
  p_driver_gps_captured_at timestamptz DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
  v_uid uuid;
  v_db_role text;
  v_is_admin boolean;
  v_note text;
  v_lat double precision;
  v_lng double precision;
  v_actor_role text;
  v_safe_accuracy numeric(8,2) := NULL;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Silakan masuk terlebih dahulu.';
  END IF;

  SELECT role INTO v_db_role
  FROM public.profiles
  WHERE id = v_uid;

  IF NOT FOUND OR v_db_role NOT IN ('admin', 'driver') THEN
    RAISE EXCEPTION 'Hanya akun driver yang ditugaskan atau Admin yang dapat melaporkan kendala alamat.';
  END IF;

  v_is_admin := (v_db_role = 'admin');
  v_actor_role := CASE WHEN v_is_admin THEN 'admin' ELSE 'driver' END;

  IF p_outcome = 'in_area' THEN
    RAISE EXCEPTION 'Verifikasi "Dalam Area" dan perhitungan ongkir OSRM hanya dapat dilakukan melalui backend tepercaya (Edge Function verify-regular-order-address).';
  END IF;

  IF p_outcome IS NULL OR p_outcome NOT IN ('out_of_area', 'address_not_found') THEN
    RAISE EXCEPTION 'Hasil laporan kendala alamat tidak valid.';
  END IF;

  v_note := NULLIF(trim(COALESCE(p_note, '')), '');
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'Catatan/alasan wajib diisi saat melaporkan alamat di luar area atau tidak ditemukan.';
  END IF;
  IF char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'Catatan verifikasi maksimal 1000 karakter.';
  END IF;

  IF (p_reported_latitude IS NULL) <> (p_reported_longitude IS NULL) THEN
    RAISE EXCEPTION 'Koordinat laporan (latitude dan longitude) harus lengkap berpasangan.';
  END IF;
  IF (p_driver_gps_latitude IS NULL) <> (p_driver_gps_longitude IS NULL) THEN
    RAISE EXCEPTION 'Koordinat GPS perangkat driver harus lengkap berpasangan.';
  END IF;
  IF p_driver_gps_latitude IS NOT NULL
     AND (NOT (p_driver_gps_latitude BETWEEN -90 AND 90) OR NOT (p_driver_gps_longitude BETWEEN -180 AND 180)) THEN
    RAISE EXCEPTION 'Koordinat GPS perangkat driver di luar rentang valid.';
  END IF;
  IF p_driver_gps_accuracy_m IS NOT NULL THEN
    IF p_driver_gps_accuracy_m = 'NaN'::numeric OR p_driver_gps_accuracy_m < 0 THEN
      RAISE EXCEPTION 'Nilai akurasi GPS tidak valid.';
    END IF;
    v_safe_accuracy := LEAST(ROUND(p_driver_gps_accuracy_m, 2), 999999.99);
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF COALESCE(v_order.order_type, 'regular') <> 'regular' THEN
    RAISE EXCEPTION 'Laporan kendala alamat reguler hanya berlaku untuk pesanan reguler.';
  END IF;

  IF v_order.driver_id IS DISTINCT FROM v_uid AND NOT v_is_admin THEN
    RAISE EXCEPTION 'Hanya driver yang ditugaskan yang dapat melaporkan alamat pesanan ini.';
  END IF;

  IF v_order.status NOT IN ('driver_assigned', 'heading_to_umkm', 'checking_availability', 'picking_up') THEN
    RAISE EXCEPTION 'Laporan alamat tidak dapat dilakukan pada status %.', v_order.status;
  END IF;

  IF v_order.buyer_price_approved_at IS NOT NULL OR COALESCE(v_order.dp_status, '') IN ('pending_verification', 'verified') THEN
    RAISE EXCEPTION 'Alamat tidak dapat diubah karena pembeli sudah menyetujui harga atau proses DP sudah berjalan.';
  END IF;

  v_lat := COALESCE(p_reported_latitude, v_order.delivery_latitude);
  v_lng := COALESCE(p_reported_longitude, v_order.delivery_longitude);

  IF v_lat IS NOT NULL
     AND (NOT (v_lat BETWEEN -90 AND 90) OR NOT (v_lng BETWEEN -180 AND 180)) THEN
    RAISE EXCEPTION 'Koordinat laporan di luar rentang valid.';
  END IF;

  BEGIN
    PERFORM set_config('jekiy.system_rpc', 'on', true);

    UPDATE public.orders
    SET address_verification_status = p_outcome,
        address_verified_at = now(),
        address_verified_by = v_uid,
        address_verification_note = v_note,
        address_verified_latitude = v_lat,
        address_verified_longitude = v_lng,
        driver_check_latitude = p_driver_gps_latitude,
        driver_check_longitude = p_driver_gps_longitude,
        driver_check_accuracy_m = v_safe_accuracy,
        driver_check_captured_at = p_driver_gps_captured_at,
        address_verification_source = 'driver_exception_report',
        service_area_status = CASE WHEN p_outcome = 'out_of_area' THEN 'outside' ELSE 'unknown' END,
        service_area_id = NULL,
        service_area_name_snapshot = NULL,
        service_area_review_status = 'pending',
        routing_status = 'failed',
        routing_provider = NULL,
        route_distance_km = NULL,
        route_duration_minutes = NULL,
        total_shipping_fee = NULL,
        shipping_confirmed = false,
        shipping_confirmed_at = NULL,
        shipping_confirmed_by = NULL,
        status = 'awaiting_area_approval',
        dispatch_status = 'waiting_driver',
        issue_category = 'address_issue',
        issue_description = v_note,
        issue_reported_at = now(),
        issue_reported_by = v_uid
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE;
  END;

  INSERT INTO public.order_address_verification_logs (
    order_id, actor_id, actor_role, outcome, previous_status, new_status,
    reported_latitude, reported_longitude,
    driver_gps_latitude, driver_gps_longitude, driver_gps_accuracy_m, driver_gps_captured_at,
    buyer_pin_latitude, buyer_pin_longitude, verification_source, notes
  )
  VALUES (
    p_order_id, v_uid, v_actor_role, p_outcome,
    COALESCE(v_order.address_verification_status, 'unverified'),
    p_outcome,
    v_lat, v_lng,
    p_driver_gps_latitude, p_driver_gps_longitude, v_safe_accuracy,
    p_driver_gps_captured_at,
    v_order.delivery_latitude, v_order.delivery_longitude,
    'driver_exception_report', v_note
  );

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    CASE WHEN p_outcome = 'out_of_area' THEN 'address_out_of_area' ELSE 'address_not_found' END,
    v_order.status,
    'awaiting_area_approval',
    CASE
      WHEN p_outcome = 'out_of_area' THEN 'Driver melaporkan alamat di luar area layanan: ' || v_note
      ELSE 'Driver melaporkan alamat tidak ditemukan / butuh bantuan Admin: ' || v_note
    END,
    v_uid
  );

  INSERT INTO public.admin_notifications (order_id, category, title, body)
  VALUES (
    p_order_id,
    'address_issue',
    CASE
      WHEN p_outcome = 'out_of_area' THEN 'Alamat Luar Area: ' || v_order.order_code
      ELSE 'Alamat Tidak Ditemukan: ' || v_order.order_code
    END,
    'Driver melaporkan kendala alamat pada pesanan ' || v_order.order_code || ': ' || v_note ||
      ' Pembelian & DP dihentikan menunggu keputusan Admin.'
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_verify_regular_address(
  uuid, text, text, double precision, double precision, double precision, double precision, numeric, timestamptz
) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.driver_verify_regular_address(
  uuid, text, text, double precision, double precision, double precision, double precision, numeric, timestamptz
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6b. TRUSTED BACKEND-ONLY RPC: apply_verified_regular_order_address_from_backend
--     Callable ONLY by service_role (from Supabase Edge Function
--     `verify-regular-order-address`). Never exposed to browser clients.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_verified_regular_order_address_from_backend(
  p_order_id uuid,
  p_actor_id uuid,
  p_actor_role text,
  p_verification_result text, -- 'verified_in_area' | 'out_of_area' | 'needs_confirmation'
  p_note text DEFAULT NULL,
  p_target_latitude double precision DEFAULT NULL,
  p_target_longitude double precision DEFAULT NULL,
  p_driver_gps_latitude double precision DEFAULT NULL,
  p_driver_gps_longitude double precision DEFAULT NULL,
  p_driver_gps_accuracy_m numeric DEFAULT NULL,
  p_driver_gps_captured_at timestamptz DEFAULT NULL,
  p_pin_mismatch_meters numeric DEFAULT NULL,
  p_audit_outcome text DEFAULT NULL,
  p_backend_route_ok boolean DEFAULT false,
  p_backend_route_distance_km numeric DEFAULT NULL,
  p_backend_route_duration_minutes numeric DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
  v_note text;
  v_area RECORD;
  v_stop_area RECORD;
  v_has_active_area boolean := false;
  v_stop RECORD;
  v_total_stops integer := 0;
  v_valid_stops integer := 0;
  v_out_of_area_stop_name text := NULL;
  v_prev_lat double precision := NULL;
  v_prev_lng double precision := NULL;
  v_chain_haversine_km numeric := 0;
  v_route_valid boolean := false;
  v_route_dist numeric(8,3) := NULL;
  v_route_dur numeric(8,2) := NULL;
  v_next_status text;
  v_effective_status text;
  v_effective_outcome text;
  v_db_role text;
  v_role text;
  v_pin_mismatch numeric;
  v_safe_accuracy numeric(8,2) := NULL;
  v_safe_mismatch numeric(10,2) := NULL;
  v_gps_age_seconds numeric;
BEGIN
  IF p_order_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'order_id dan actor_id wajib diisi.';
  END IF;

  -- Sanitize optional numeric audit fields so escalations never fail with numeric overflow/NaN
  IF p_driver_gps_accuracy_m IS NOT NULL
     AND p_driver_gps_accuracy_m <> 'NaN'::numeric
     AND p_driver_gps_accuracy_m >= 0 THEN
    v_safe_accuracy := LEAST(ROUND(p_driver_gps_accuracy_m, 2), 999999.99);
  END IF;

  IF p_pin_mismatch_meters IS NOT NULL
     AND p_pin_mismatch_meters <> 'NaN'::numeric
     AND p_pin_mismatch_meters >= 0 THEN
    v_safe_mismatch := LEAST(ROUND(p_pin_mismatch_meters, 2), 99999999.99);
  END IF;

  -- Strictly verify authoritative actor role from public.profiles: ONLY 'admin' or 'driver' allowed
  SELECT role INTO v_db_role
  FROM public.profiles
  WHERE id = p_actor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil aktor tidak ditemukan.';
  END IF;

  IF v_db_role NOT IN ('admin', 'driver') THEN
    RAISE EXCEPTION 'Aktor dengan peran "%" tidak diizinkan memverifikasi alamat pesanan.', COALESCE(v_db_role, 'unknown');
  END IF;

  IF p_actor_role IS NOT NULL AND p_actor_role <> v_db_role THEN
    RAISE EXCEPTION 'Peran aktor (%) tidak sesuai dengan database (%).', p_actor_role, v_db_role;
  END IF;

  v_role := v_db_role;

  IF p_verification_result NOT IN ('verified_in_area', 'out_of_area', 'needs_confirmation') THEN
    RAISE EXCEPTION 'Status verifikasi backend tidak valid: %', p_verification_result;
  END IF;

  -- Canonical allowlist of audit outcomes accepted by this backend RPC
  IF p_audit_outcome IS NOT NULL AND p_audit_outcome NOT IN (
    'in_area',
    'out_of_area',
    'coord_mismatch',
    'driver_gps_invalid',
    'needs_buyer_confirmation',
    'routing_failed'
  ) THEN
    RAISE EXCEPTION 'Nilai p_audit_outcome tidak valid untuk RPC backend: %', p_audit_outcome;
  END IF;

  v_note := NULLIF(trim(COALESCE(p_note, '')), '');

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF COALESCE(v_order.order_type, 'regular') <> 'regular' THEN
    RAISE EXCEPTION 'Verifikasi backend ini hanya berlaku untuk pesanan reguler.';
  END IF;

  IF v_role = 'driver' AND v_order.driver_id IS DISTINCT FROM p_actor_id THEN
    RAISE EXCEPTION 'Driver bukan pemegang tugas aktif untuk pesanan ini.';
  END IF;

  IF v_order.status NOT IN ('driver_assigned', 'heading_to_umkm', 'checking_availability', 'picking_up') THEN
    RAISE EXCEPTION 'Verifikasi alamat tidak dapat dilakukan pada status %.', v_order.status;
  END IF;

  IF v_order.buyer_price_approved_at IS NOT NULL OR COALESCE(v_order.dp_status, '') IN ('pending_verification', 'verified') THEN
    RAISE EXCEPTION 'Alamat tidak dapat diubah karena pembeli sudah menyetujui harga atau proses DP sudah berjalan.';
  END IF;

  IF (p_target_latitude IS NULL) <> (p_target_longitude IS NULL)
     OR (p_target_latitude IS NOT NULL AND (p_target_latitude < -90 OR p_target_latitude > 90 OR p_target_longitude < -180 OR p_target_longitude > 180)) THEN
    RAISE EXCEPTION 'Koordinat target tidak valid.';
  END IF;

  IF (p_driver_gps_latitude IS NULL) <> (p_driver_gps_longitude IS NULL)
     OR (p_driver_gps_latitude IS NOT NULL AND (p_driver_gps_latitude < -90 OR p_driver_gps_latitude > 90 OR p_driver_gps_longitude < -180 OR p_driver_gps_longitude > 180)) THEN
    RAISE EXCEPTION 'Koordinat GPS perangkat driver tidak valid.';
  END IF;

  -- Escalation paths: out_of_area or needs_confirmation
  -- NOTE: Driver GPS completeness/freshness/accuracy/distance checks MUST NOT run here,
  -- so escalations (`driver_gps_invalid`, `needs_buyer_confirmation`, `coord_mismatch`,
  -- `out_of_area`) always persist safely even when GPS fields are NULL or invalid.
  IF p_verification_result IN ('out_of_area', 'needs_confirmation') THEN
    IF p_verification_result = 'out_of_area' THEN
      IF p_audit_outcome IS NOT NULL AND p_audit_outcome <> 'out_of_area' THEN
        RAISE EXCEPTION 'Outcome audit (%) tidak konsisten dengan hasil out_of_area.', p_audit_outcome;
      END IF;
      v_effective_outcome := 'out_of_area';
    ELSE
      IF p_audit_outcome IS NOT NULL AND p_audit_outcome NOT IN ('coord_mismatch', 'driver_gps_invalid', 'needs_buyer_confirmation') THEN
        RAISE EXCEPTION 'Outcome audit (%) tidak konsisten dengan hasil needs_confirmation.', p_audit_outcome;
      END IF;
      v_effective_outcome := COALESCE(p_audit_outcome, 'needs_buyer_confirmation');
    END IF;

    -- Recompute mismatch authoritatively if both buyer pin and target coords exist
    IF v_order.delivery_latitude IS NOT NULL AND v_order.delivery_longitude IS NOT NULL
       AND p_target_latitude IS NOT NULL AND p_target_longitude IS NOT NULL THEN
      v_safe_mismatch := LEAST(
        ROUND((public.haversine_distance_km(
          v_order.delivery_latitude, v_order.delivery_longitude,
          p_target_latitude, p_target_longitude
        ) * 1000)::numeric, 2),
        99999999.99
      );
    END IF;

    BEGIN
      PERFORM set_config('jekiy.system_rpc', 'on', true);

      UPDATE public.orders
      SET address_verification_status = p_verification_result,
          address_verified_at = now(),
          address_verified_by = p_actor_id,
          address_verification_note = COALESCE(v_note, 'Verifikasi otomatis ditahan untuk tinjauan Admin/konfirmasi pembeli.'),
          address_verified_latitude = p_target_latitude,
          address_verified_longitude = p_target_longitude,
          driver_check_latitude = p_driver_gps_latitude,
          driver_check_longitude = p_driver_gps_longitude,
          driver_check_accuracy_m = v_safe_accuracy,
          driver_check_captured_at = p_driver_gps_captured_at,
          address_coord_mismatch_m = v_safe_mismatch,
          address_verification_source = 'backend_edge_fn',
          service_area_status = CASE WHEN p_verification_result = 'out_of_area' THEN 'outside' ELSE 'unknown' END,
          service_area_id = NULL,
          service_area_name_snapshot = NULL,
          service_area_review_status = 'pending',
          routing_status = 'failed',
          routing_provider = NULL,
          route_distance_km = NULL,
          route_duration_minutes = NULL,
          total_shipping_fee = NULL,
          shipping_confirmed = false,
          shipping_confirmed_at = NULL,
          shipping_confirmed_by = NULL,
          status = 'awaiting_area_approval',
          dispatch_status = 'waiting_driver',
          issue_category = 'address_issue',
          issue_description = COALESCE(v_note, 'Lokasi tidak dapat dipastikan otomatis oleh backend.'),
          issue_reported_at = now(),
          issue_reported_by = p_actor_id
      WHERE id = p_order_id
      RETURNING * INTO v_updated;

      PERFORM set_config('jekiy.system_rpc', 'off', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('jekiy.system_rpc', 'off', true);
        RAISE;
    END;

    INSERT INTO public.order_address_verification_logs (
      order_id, actor_id, actor_role, outcome, previous_status, new_status,
      reported_latitude, reported_longitude,
      driver_gps_latitude, driver_gps_longitude, driver_gps_accuracy_m, driver_gps_captured_at,
      buyer_pin_latitude, buyer_pin_longitude, pin_mismatch_meters, verification_source, notes
    )
    VALUES (
      p_order_id, p_actor_id, v_role, v_effective_outcome,
      COALESCE(v_order.address_verification_status, 'unverified'),
      p_verification_result,
      p_target_latitude, p_target_longitude,
      p_driver_gps_latitude, p_driver_gps_longitude, v_safe_accuracy, p_driver_gps_captured_at,
      v_order.delivery_latitude, v_order.delivery_longitude, v_safe_mismatch,
      'backend_edge_fn', v_note
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id,
      CASE WHEN p_verification_result = 'out_of_area' THEN 'address_out_of_area' ELSE 'address_needs_confirmation' END,
      v_order.status,
      'awaiting_area_approval',
      COALESCE(v_note, 'Verifikasi alamat ditahan oleh backend dan diteruskan ke Admin.'),
      p_actor_id
    );

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id, 'address_issue',
      CASE
        WHEN p_verification_result = 'out_of_area' THEN 'Alamat Luar Area: ' || v_order.order_code
        ELSE 'Perlu Konfirmasi Alamat/GPS: ' || v_order.order_code
      END,
      'Backend menahan verifikasi alamat ' || v_order.order_code || ': ' ||
        COALESCE(v_note, 'Diperlukan konfirmasi pembeli atau tinjauan Admin.') ||
        ' Ongkir dikosongkan dan pembelian dikunci.'
    );

    RETURN v_updated;
  END IF;

  -- verified_in_area path: validate outcome consistency in BOTH directions
  IF p_audit_outcome IS NOT NULL AND p_audit_outcome NOT IN ('in_area', 'routing_failed') THEN
    RAISE EXCEPTION 'Outcome audit (%) tidak konsisten dengan hasil verified_in_area.', p_audit_outcome;
  END IF;
  IF p_audit_outcome = 'in_area' AND p_backend_route_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Outcome audit in_area mewajibkan p_backend_route_ok = true.';
  END IF;
  IF p_audit_outcome = 'routing_failed' AND p_backend_route_ok = true THEN
    RAISE EXCEPTION 'Outcome audit routing_failed tidak konsisten dengan p_backend_route_ok = true.';
  END IF;

  -- Require original buyer pin and explicit target coordinates
  IF v_order.delivery_latitude IS NULL OR v_order.delivery_longitude IS NULL THEN
    RAISE EXCEPTION 'Pin awal pembeli wajib tersedia sebelum verifikasi otomatis dalam area.';
  END IF;

  IF p_target_latitude IS NULL OR p_target_longitude IS NULL THEN
    RAISE EXCEPTION 'Koordinat tujuan hasil pemeriksaan wajib tersedia untuk verifikasi backend.';
  END IF;

  v_pin_mismatch := ROUND((public.haversine_distance_km(
    v_order.delivery_latitude, v_order.delivery_longitude,
    p_target_latitude, p_target_longitude
  ) * 1000)::numeric, 2);

  IF v_pin_mismatch > 300 THEN
    RAISE EXCEPTION 'Selisih koordinat (%) m melebihi batas 300 m dari pin awal pembeli.', v_pin_mismatch;
  END IF;

  -- Defense in depth for driver verification: require complete fresh GPS evidence near delivery address
  IF v_role = 'driver' THEN
    IF p_driver_gps_latitude IS NULL
       OR p_driver_gps_longitude IS NULL
       OR p_driver_gps_accuracy_m IS NULL
       OR p_driver_gps_accuracy_m = 'NaN'::numeric
       OR p_driver_gps_captured_at IS NULL THEN
      RAISE EXCEPTION 'Bukti GPS perangkat driver tidak lengkap untuk verifikasi dalam area.';
    END IF;
    IF p_driver_gps_accuracy_m < 0 OR p_driver_gps_accuracy_m > 250 THEN
      RAISE EXCEPTION 'Akurasi GPS perangkat driver tidak memenuhi batas maksimal 250 m.';
    END IF;
    v_gps_age_seconds := EXTRACT(EPOCH FROM (now() - p_driver_gps_captured_at));
    IF v_gps_age_seconds > 600 OR v_gps_age_seconds < -120 THEN
      RAISE EXCEPTION 'Timestamp GPS perangkat driver kedaluwarsa atau tidak valid.';
    END IF;
    IF (public.haversine_distance_km(
          p_driver_gps_latitude, p_driver_gps_longitude,
          p_target_latitude, p_target_longitude
        ) * 1000) > 1500 THEN
      RAISE EXCEPTION 'GPS perangkat driver terlalu jauh dari alamat tujuan pembeli (> 1500 m).';
    END IF;
  END IF;

  -- Re-validate service_areas authoritatively in PostgreSQL
  SELECT EXISTS (SELECT 1 FROM public.service_areas sa WHERE sa.is_active = true)
  INTO v_has_active_area;

  IF NOT v_has_active_area THEN
    BEGIN
      PERFORM set_config('jekiy.system_rpc', 'on', true);
      UPDATE public.orders
      SET address_verification_status = 'needs_confirmation',
          address_verified_at = now(),
          address_verified_by = p_actor_id,
          address_verification_note = 'Belum ada konfigurasi wilayah layanan aktif di database. Menunggu tinjauan Admin.',
          address_verified_latitude = p_target_latitude,
          address_verified_longitude = p_target_longitude,
          driver_check_latitude = p_driver_gps_latitude,
          driver_check_longitude = p_driver_gps_longitude,
          driver_check_accuracy_m = v_safe_accuracy,
          driver_check_captured_at = p_driver_gps_captured_at,
          address_coord_mismatch_m = v_pin_mismatch,
          address_verification_source = 'backend_edge_fn',
          service_area_status = 'unknown',
          service_area_id = NULL,
          service_area_name_snapshot = NULL,
          service_area_review_status = 'pending',
          routing_status = 'failed',
          routing_provider = NULL,
          route_distance_km = NULL,
          route_duration_minutes = NULL,
          total_shipping_fee = NULL,
          shipping_confirmed = false,
          shipping_confirmed_at = NULL,
          shipping_confirmed_by = NULL,
          status = 'awaiting_area_approval',
          dispatch_status = 'waiting_driver',
          issue_category = 'address_issue',
          issue_description = 'Tidak ada wilayah layanan aktif di database.',
          issue_reported_at = now(),
          issue_reported_by = p_actor_id
      WHERE id = p_order_id
      RETURNING * INTO v_updated;
      PERFORM set_config('jekiy.system_rpc', 'off', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('jekiy.system_rpc', 'off', true);
        RAISE;
    END;

    INSERT INTO public.order_address_verification_logs (
      order_id, actor_id, actor_role, outcome, previous_status, new_status,
      reported_latitude, reported_longitude,
      driver_gps_latitude, driver_gps_longitude, driver_gps_accuracy_m, driver_gps_captured_at,
      buyer_pin_latitude, buyer_pin_longitude, pin_mismatch_meters, verification_source, notes
    )
    VALUES (
      p_order_id, p_actor_id, v_role, 'needs_buyer_confirmation',
      COALESCE(v_order.address_verification_status, 'unverified'), 'needs_confirmation',
      p_target_latitude, p_target_longitude,
      p_driver_gps_latitude, p_driver_gps_longitude, v_safe_accuracy, p_driver_gps_captured_at,
      v_order.delivery_latitude, v_order.delivery_longitude, v_pin_mismatch,
      'backend_edge_fn', 'Tidak ada wilayah layanan aktif di database (validasi ulang DB).'
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id, 'address_needs_confirmation', v_order.status, 'awaiting_area_approval',
      'Tidak ada wilayah layanan aktif di database. Ongkir dikosongkan dan diteruskan ke Admin.',
      p_actor_id
    );

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id, 'address_issue',
      'Area Layanan Belum Tersedia: ' || v_order.order_code,
      'Tidak ada konfigurasi wilayah layanan aktif di database untuk memverifikasi pesanan ' || v_order.order_code || '.'
    );

    RETURN v_updated;
  END IF;

  -- Require ALL order_stops to exist, have valid coordinates, AND lie inside active service_areas
  SELECT COUNT(*) INTO v_total_stops
  FROM public.order_stops os
  WHERE os.order_id = p_order_id;

  FOR v_stop IN
    SELECT os.umkm_name_snapshot AS umkm_name,
           os.pickup_order,
           os.location_lat_snapshot AS lat,
           os.location_lng_snapshot AS lng
    FROM public.order_stops os
    WHERE os.order_id = p_order_id
    ORDER BY os.pickup_order ASC
  LOOP
    IF v_stop.lat IS NOT NULL
       AND v_stop.lng IS NOT NULL
       AND v_stop.lat >= -90 AND v_stop.lat <= 90
       AND v_stop.lng >= -180 AND v_stop.lng <= 180 THEN
      v_valid_stops := v_valid_stops + 1;

      SELECT sa.area_id INTO v_stop_area
      FROM public.find_active_service_area(v_stop.lat, v_stop.lng) sa;

      IF NOT FOUND AND v_out_of_area_stop_name IS NULL THEN
        v_out_of_area_stop_name := COALESCE(v_stop.umkm_name, 'Titik Jemput #' || v_stop.pickup_order);
      END IF;

      IF v_prev_lat IS NOT NULL THEN
        v_chain_haversine_km := v_chain_haversine_km +
          public.haversine_distance_km(v_prev_lat, v_prev_lng, v_stop.lat, v_stop.lng)::numeric;
      END IF;
      v_prev_lat := v_stop.lat;
      v_prev_lng := v_stop.lng;
    END IF;
  END LOOP;

  IF v_total_stops = 0 OR v_valid_stops <> v_total_stops THEN
    BEGIN
      PERFORM set_config('jekiy.system_rpc', 'on', true);
      UPDATE public.orders
      SET address_verification_status = 'needs_confirmation',
          address_verified_at = now(),
          address_verified_by = p_actor_id,
          address_verification_note = 'Validasi ulang database: sebagian/seluruh koordinat titik jemput UMKM hilang atau tidak valid.',
          address_verified_latitude = p_target_latitude,
          address_verified_longitude = p_target_longitude,
          driver_check_latitude = p_driver_gps_latitude,
          driver_check_longitude = p_driver_gps_longitude,
          driver_check_accuracy_m = p_driver_gps_accuracy_m,
          driver_check_captured_at = p_driver_gps_captured_at,
          address_coord_mismatch_m = v_pin_mismatch,
          address_verification_source = 'backend_edge_fn',
          service_area_status = 'unknown',
          service_area_id = NULL,
          service_area_name_snapshot = NULL,
          service_area_review_status = 'pending',
          routing_status = 'failed',
          routing_provider = NULL,
          route_distance_km = NULL,
          route_duration_minutes = NULL,
          total_shipping_fee = NULL,
          shipping_confirmed = false,
          shipping_confirmed_at = NULL,
          shipping_confirmed_by = NULL,
          status = 'awaiting_area_approval',
          dispatch_status = 'waiting_driver',
          issue_category = 'address_issue',
          issue_description = 'Koordinat titik jemput UMKM tidak lengkap (validasi ulang DB).',
          issue_reported_at = now(),
          issue_reported_by = p_actor_id
      WHERE id = p_order_id
      RETURNING * INTO v_updated;
      PERFORM set_config('jekiy.system_rpc', 'off', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('jekiy.system_rpc', 'off', true);
        RAISE;
    END;

    INSERT INTO public.order_address_verification_logs (
      order_id, actor_id, actor_role, outcome, previous_status, new_status,
      reported_latitude, reported_longitude,
      driver_gps_latitude, driver_gps_longitude, driver_gps_accuracy_m, driver_gps_captured_at,
      buyer_pin_latitude, buyer_pin_longitude, pin_mismatch_meters, verification_source, notes
    )
    VALUES (
      p_order_id, p_actor_id, v_role, 'needs_buyer_confirmation',
      COALESCE(v_order.address_verification_status, 'unverified'), 'needs_confirmation',
      p_target_latitude, p_target_longitude,
      p_driver_gps_latitude, p_driver_gps_longitude, p_driver_gps_accuracy_m, p_driver_gps_captured_at,
      v_order.delivery_latitude, v_order.delivery_longitude, v_pin_mismatch,
      'backend_edge_fn', 'Koordinat titik jemput UMKM hilang atau tidak valid (validasi ulang DB).'
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id, 'address_needs_confirmation', v_order.status, 'awaiting_area_approval',
      'Koordinat titik jemput UMKM hilang atau tidak valid (validasi ulang DB).',
      p_actor_id
    );

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id, 'address_issue',
      'Titik Jemput Tidak Lengkap: ' || v_order.order_code,
      'Validasi ulang database menemukan titik jemput UMKM yang hilang atau koordinatnya tidak valid.'
    );

    RETURN v_updated;
  END IF;

  SELECT a.area_id, a.area_name
  INTO v_area
  FROM public.find_active_service_area(p_target_latitude, p_target_longitude) a;

  IF v_out_of_area_stop_name IS NOT NULL OR NOT FOUND THEN
    BEGIN
      PERFORM set_config('jekiy.system_rpc', 'on', true);

      UPDATE public.orders
      SET address_verification_status = 'out_of_area',
          address_verified_at = now(),
          address_verified_by = p_actor_id,
          address_verification_note = CASE
            WHEN v_out_of_area_stop_name IS NOT NULL THEN
              'Ditolak PostgreSQL: titik jemput "' || v_out_of_area_stop_name || '" berada di luar seluruh service_areas aktif.'
            ELSE
              'Ditolak PostgreSQL: koordinat tujuan berada di luar seluruh service_areas aktif.'
          END,
          address_verified_latitude = p_target_latitude,
          address_verified_longitude = p_target_longitude,
          driver_check_latitude = p_driver_gps_latitude,
          driver_check_longitude = p_driver_gps_longitude,
          driver_check_accuracy_m = p_driver_gps_accuracy_m,
          driver_check_captured_at = p_driver_gps_captured_at,
          address_coord_mismatch_m = v_pin_mismatch,
          address_verification_source = 'backend_edge_fn',
          service_area_status = 'outside',
          service_area_id = NULL,
          service_area_name_snapshot = NULL,
          service_area_review_status = 'pending',
          routing_status = 'failed',
          routing_provider = NULL,
          route_distance_km = NULL,
          route_duration_minutes = NULL,
          total_shipping_fee = NULL,
          shipping_confirmed = false,
          shipping_confirmed_at = NULL,
          shipping_confirmed_by = NULL,
          status = 'awaiting_area_approval',
          dispatch_status = 'waiting_driver',
          issue_category = 'address_issue',
          issue_description = CASE
            WHEN v_out_of_area_stop_name IS NOT NULL THEN
              'Titik jemput di luar wilayah layanan aktif (validasi ulang DB).'
            ELSE
              'Koordinat tujuan di luar wilayah layanan aktif (validasi ulang DB).'
          END,
          issue_reported_at = now(),
          issue_reported_by = p_actor_id
      WHERE id = p_order_id
      RETURNING * INTO v_updated;

      PERFORM set_config('jekiy.system_rpc', 'off', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('jekiy.system_rpc', 'off', true);
        RAISE;
    END;

    INSERT INTO public.order_address_verification_logs (
      order_id, actor_id, actor_role, outcome, previous_status, new_status,
      reported_latitude, reported_longitude,
      driver_gps_latitude, driver_gps_longitude, driver_gps_accuracy_m, driver_gps_captured_at,
      buyer_pin_latitude, buyer_pin_longitude, pin_mismatch_meters, verification_source, notes
    )
    VALUES (
      p_order_id, p_actor_id, v_role, 'out_of_area',
      COALESCE(v_order.address_verification_status, 'unverified'), 'out_of_area',
      p_target_latitude, p_target_longitude,
      p_driver_gps_latitude, p_driver_gps_longitude, p_driver_gps_accuracy_m, p_driver_gps_captured_at,
      v_order.delivery_latitude, v_order.delivery_longitude, v_pin_mismatch,
      'backend_edge_fn',
      CASE
        WHEN v_out_of_area_stop_name IS NOT NULL THEN
          'Validasi ulang PostgreSQL mendeteksi titik jemput "' || v_out_of_area_stop_name || '" di luar area aktif.'
        ELSE
          'Validasi ulang PostgreSQL mendeteksi koordinat tujuan di luar area aktif.'
      END
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id, 'address_out_of_area', v_order.status, 'awaiting_area_approval',
      CASE
        WHEN v_out_of_area_stop_name IS NOT NULL THEN
          'Validasi ulang database menolak titik jemput "' || v_out_of_area_stop_name || '" di luar wilayah layanan aktif.'
        ELSE
          'Validasi ulang database menolak koordinat tujuan di luar wilayah layanan aktif.'
      END,
      p_actor_id
    );

    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id, 'address_issue',
      'Alamat / Titik Jemput Luar Area (DB Guard): ' || v_order.order_code,
      'Validasi ulang database menolak titik jemput atau koordinat tujuan di luar wilayah layanan aktif.'
    );

    RETURN v_updated;
  END IF;

  IF v_prev_lat IS NOT NULL THEN
    v_chain_haversine_km := v_chain_haversine_km +
      public.haversine_distance_km(v_prev_lat, v_prev_lng, p_target_latitude, p_target_longitude)::numeric;
  END IF;

  -- Strictly require valid distance, NON-NULL valid duration, and complete valid order_stops
  IF p_backend_route_ok = true
     AND p_backend_route_distance_km IS NOT NULL
     AND p_backend_route_distance_km > 0
     AND p_backend_route_distance_km <= 500
     AND p_backend_route_duration_minutes IS NOT NULL
     AND p_backend_route_duration_minutes >= 0
     AND p_backend_route_duration_minutes <= 1440
     AND p_backend_route_distance_km >= (v_chain_haversine_km * 0.85)
     AND p_backend_route_distance_km <= GREATEST(5.0, (v_chain_haversine_km * 5.0) + 5.0) THEN
    v_route_valid := true;
    v_route_dist := ROUND(p_backend_route_distance_km, 3);
    v_route_dur := ROUND(p_backend_route_duration_minutes, 2);
  END IF;

  v_effective_status := 'verified_in_area';
  v_effective_outcome := CASE WHEN v_route_valid THEN 'in_area' ELSE 'routing_failed' END;
  v_next_status := CASE
    WHEN v_route_valid AND v_order.products_availability_status = 'available' THEN 'awaiting_price_confirmation'
    ELSE v_order.status
  END;

  BEGIN
    PERFORM set_config('jekiy.system_rpc', 'on', true);

    UPDATE public.orders
    SET address_verification_status = v_effective_status,
        address_verified_at = now(),
        address_verified_by = p_actor_id,
        address_verification_note = v_note,
        address_verified_latitude = p_target_latitude,
        address_verified_longitude = p_target_longitude,
        -- Preserve buyer's original pin (orders.delivery_latitude/longitude) to prevent cumulative 300m pin-drift
        driver_check_latitude = p_driver_gps_latitude,
        driver_check_longitude = p_driver_gps_longitude,
        driver_check_accuracy_m = v_safe_accuracy,
        driver_check_captured_at = p_driver_gps_captured_at,
        address_coord_mismatch_m = v_pin_mismatch,
        address_verification_source = 'backend_edge_fn',
        service_area_status = 'inside',
        service_area_id = v_area.area_id,
        service_area_name_snapshot = v_area.area_name,
        service_area_review_status = CASE WHEN v_route_valid THEN 'not_required' ELSE 'pending' END,
        issue_category = CASE
          WHEN NOT v_route_valid THEN 'address_issue'
          WHEN issue_category = 'address_issue' THEN NULL
          ELSE issue_category
        END,
        issue_description = CASE
          WHEN NOT v_route_valid THEN COALESCE(v_note, 'Routing OSRM backend gagal; mohon penetapan jarak terverifikasi Admin.')
          WHEN issue_category = 'address_issue' THEN NULL
          ELSE issue_description
        END,
        issue_reported_at = CASE WHEN NOT v_route_valid THEN now() ELSE issue_reported_at END,
        issue_reported_by = CASE WHEN NOT v_route_valid THEN p_actor_id ELSE issue_reported_by END,
        routing_status = CASE WHEN v_route_valid THEN 'calculated' ELSE 'failed' END,
        routing_provider = CASE WHEN v_route_valid THEN 'osrm_osm_backend' ELSE NULL END,
        route_distance_km = CASE WHEN v_route_valid THEN v_route_dist ELSE NULL END,
        route_duration_minutes = CASE WHEN v_route_valid THEN v_route_dur ELSE NULL END,
        total_shipping_fee = CASE WHEN v_route_valid THEN total_shipping_fee ELSE NULL END,
        shipping_confirmed = CASE WHEN v_route_valid THEN shipping_confirmed ELSE false END,
        shipping_confirmed_at = CASE WHEN v_route_valid THEN shipping_confirmed_at ELSE NULL END,
        shipping_confirmed_by = CASE WHEN v_route_valid THEN shipping_confirmed_by ELSE NULL END,
        status = v_next_status
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE;
  END;

  INSERT INTO public.order_address_verification_logs (
    order_id, actor_id, actor_role, outcome, previous_status, new_status,
    reported_latitude, reported_longitude,
    driver_gps_latitude, driver_gps_longitude, driver_gps_accuracy_m, driver_gps_captured_at,
    buyer_pin_latitude, buyer_pin_longitude, pin_mismatch_meters, verification_source,
    matched_service_area_id, matched_service_area_name,
    routing_provider, route_distance_km, route_duration_minutes, notes
  )
  VALUES (
    p_order_id, p_actor_id, v_role,
    v_effective_outcome,
    COALESCE(v_order.address_verification_status, 'unverified'),
    v_effective_status,
    p_target_latitude, p_target_longitude,
    p_driver_gps_latitude, p_driver_gps_longitude, p_driver_gps_accuracy_m, p_driver_gps_captured_at,
    v_order.delivery_latitude, v_order.delivery_longitude, v_pin_mismatch,
    'backend_edge_fn',
    v_area.area_id, v_area.area_name,
    CASE WHEN v_route_valid THEN 'osrm_osm_backend' ELSE NULL END,
    v_route_dist, v_route_dur,
    CASE
      WHEN v_route_valid THEN COALESCE(v_note, 'Terverifikasi backend dalam area "' || v_area.area_name || '" dengan rute OSRM backend.')
      ELSE 'Seluruh titik jemput & alamat valid dalam area "' || v_area.area_name || '", tetapi routing OSRM backend gagal/tidak valid — ongkir dikosongkan. ' || COALESCE(v_note, '')
    END
  );

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    CASE WHEN v_route_valid THEN 'address_backend_verified' ELSE 'address_routing_failed' END,
    v_order.status, v_updated.status,
    CASE
      WHEN v_route_valid THEN
        'Backend memverifikasi seluruh titik jemput & alamat dalam area "' || v_area.area_name || '" & rute OSRM ' || v_route_dist || ' km (ongkir Rp' || COALESCE(v_updated.total_shipping_fee, 0) || ').'
      ELSE
        'Seluruh titik jemput & alamat valid dalam area "' || v_area.area_name || '", namun routing OSRM backend gagal. Ongkir dikosongkan & dialihkan ke Admin.'
    END,
    p_actor_id
  );

  IF NOT v_route_valid THEN
    INSERT INTO public.admin_notifications (order_id, category, title, body)
    VALUES (
      p_order_id, 'address_issue',
      'Routing Backend Gagal: ' || v_order.order_code,
      'Alamat & titik jemput pesanan ' || v_order.order_code || ' valid dalam area aktif, tetapi backend gagal memperoleh rute OSRM yang valid. Ongkir tidak dikarang — mohon tetapkan jarak terverifikasi Admin.'
    );
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_verified_regular_order_address_from_backend(
  uuid, uuid, text, text, text, double precision, double precision,
  double precision, double precision, numeric, timestamptz, numeric, text,
  boolean, numeric, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_verified_regular_order_address_from_backend(
  uuid, uuid, text, text, text, double precision, double precision,
  double precision, double precision, numeric, timestamptz, numeric, text,
  boolean, numeric, numeric
) TO service_role;

-- ----------------------------------------------------------------------------
-- 7. RPC: Buyer approves regular order verified price + final shipping fee
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.buyer_approve_regular_order_pricing(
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

  IF COALESCE(v_order.order_type, 'regular') <> 'regular' THEN
    RAISE EXCEPTION 'Gunakan persetujuan harga Jastip Custom untuk pesanan ini.';
  END IF;

  IF v_order.customer_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Hanya pembeli pemilik pesanan yang dapat menyetujui harga dan ongkir.';
  END IF;

  IF v_order.address_verification_status NOT IN ('verified_in_area', 'admin_approved')
     OR NOT (
       v_order.service_area_status = 'inside'
       OR (v_order.service_area_review_status = 'approved' AND v_order.address_verification_status = 'admin_approved')
     ) THEN
    RAISE EXCEPTION 'Alamat tujuan belum terverifikasi dalam area layanan atau disetujui Admin.';
  END IF;

  IF v_order.products_availability_status <> 'available' THEN
    RAISE EXCEPTION 'Ketersediaan produk belum dikonfirmasi oleh driver.';
  END IF;

  IF v_order.routing_status <> 'calculated'
     OR COALESCE(v_order.routing_provider, '') NOT IN ('osrm_osm_backend', 'admin_verified')
     OR v_order.route_distance_km IS NULL
     OR v_order.total_shipping_fee IS NULL THEN
    RAISE EXCEPTION 'Ongkir final belum tersedia atau belum terverifikasi dari backend OSRM / Admin.';
  END IF;

  IF v_order.status <> 'awaiting_price_confirmation' THEN
    RAISE EXCEPTION 'Pesanan tidak berada pada tahap persetujuan harga dan ongkir (status saat ini: %).', v_order.status;
  END IF;

  BEGIN
    PERFORM set_config('jekiy.system_rpc', 'on', true);

    UPDATE public.orders
    SET buyer_price_approved_at = now(),
        buyer_price_approved_by = auth.uid(),
        dp_status = CASE WHEN dp_required THEN 'awaiting_payment' ELSE 'not_required' END,
        status = CASE WHEN dp_required THEN 'awaiting_dp_payment' ELSE 'purchasing' END,
        purchasing_at = CASE WHEN NOT dp_required THEN COALESCE(purchasing_at, now()) ELSE purchasing_at END
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE;
  END;

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    'regular_price_shipping_approved',
    'awaiting_price_confirmation',
    v_updated.status,
    CASE
      WHEN v_updated.dp_required THEN
        'Pembeli menyetujui harga produk Rp' || v_updated.product_subtotal || ' & ongkir Rp' || v_updated.total_shipping_fee || '. Menunggu DP 70% sebesar Rp' || v_updated.dp_amount || '.'
      ELSE
        'Pembeli menyetujui harga produk Rp' || v_updated.product_subtotal || ' & ongkir Rp' || v_updated.total_shipping_fee || ' (tanpa DP). Driver dapat membeli produk.'
    END,
    auth.uid()
  );

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.buyer_approve_regular_order_pricing(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.buyer_approve_regular_order_pricing(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 8. Update driver_confirm_products_availability() — enforce verification gate
--    for Migration 014+ regular orders; legacy & Jastip Custom preserved 100%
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
  v_addr_verified boolean := false;
  v_shipping_ready boolean := false;
  v_is_m14_regular boolean := false;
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

  v_is_m14_regular := (
    COALESCE(v_order.order_type, 'regular') = 'regular'
    AND v_order.address_verification_status IS NOT NULL
  );

  v_addr_verified := (
    v_order.address_verification_status IN ('verified_in_area', 'admin_approved')
    AND (
      v_order.service_area_status = 'inside'
      OR (v_order.service_area_review_status = 'approved' AND v_order.address_verification_status = 'admin_approved')
    )
  );

  v_shipping_ready := (
    v_order.routing_status = 'calculated'
    AND COALESCE(v_order.routing_provider, '') IN ('osrm_osm_backend', 'admin_verified')
    AND v_order.route_distance_km IS NOT NULL
    AND v_order.total_shipping_fee IS NOT NULL
  );

  BEGIN
    PERFORM set_config('jekiy.system_rpc', 'on', true);

    IF p_available THEN
      IF v_is_m14_regular AND (NOT v_addr_verified OR NOT v_shipping_ready) THEN
        -- Record availability, but DO NOT request DP or allow purchasing yet
        UPDATE public.orders
        SET products_availability_status = 'available',
            products_checked_at = now(),
            products_checked_by = auth.uid(),
            products_availability_note = NULLIF(trim(p_note), ''),
            checking_availability_at = COALESCE(checking_availability_at, now()),
            status = 'checking_availability'
        WHERE id = p_order_id
        RETURNING * INTO v_updated;

        INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
        VALUES (
          p_order_id, 'products_available', v_order.status, 'checking_availability',
          'Produk tersedia di UMKM. Menunggu verifikasi alamat tujuan dan ongkir final sebelum persetujuan pembeli.',
          auth.uid()
        );
      ELSIF v_is_m14_regular AND v_order.buyer_price_approved_at IS NULL THEN
        UPDATE public.orders
        SET products_availability_status = 'available',
            products_checked_at = now(),
            products_checked_by = auth.uid(),
            products_availability_note = NULLIF(trim(p_note), ''),
            checking_availability_at = COALESCE(checking_availability_at, now()),
            status = 'awaiting_price_confirmation'
        WHERE id = p_order_id
        RETURNING * INTO v_updated;

        INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
        VALUES (
          p_order_id, 'products_available', v_order.status, 'awaiting_price_confirmation',
          'Produk tersedia dan alamat/ongkir terverifikasi. Menunggu persetujuan harga & ongkir oleh pembeli.',
          auth.uid()
        );
      ELSE
        -- Legacy regular orders (address_verification_status IS NULL) or already buyer-approved orders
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
      END IF;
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
        p_order_id, 'products_unavailable', v_order.status, 'issue_reported',
        'Produk tidak tersedia: ' || trim(p_note), auth.uid()
      );

      INSERT INTO public.admin_notifications (order_id, category, title, body)
      VALUES (
        p_order_id, 'product_unavailable',
        'Produk Tidak Tersedia: ' || v_order.order_code,
        'Driver melaporkan kendala ketersediaan produk: ' || trim(p_note)
      );
    END IF;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE;
  END;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_confirm_products_availability(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_confirm_products_availability(uuid, boolean, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 9. Update driver_advance_order_step() — enforce address, shipping, buyer
--    approval & DP gates for Migration 014+ regular orders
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

  -- Enforce combined verification gates for Migration 014+ regular orders
  IF COALESCE(v_order.order_type, 'regular') = 'regular'
     AND v_order.address_verification_status IS NOT NULL
     AND p_next_status IN ('purchasing', 'picked_up', 'delivering', 'completed') THEN
    IF v_order.address_verification_status NOT IN ('verified_in_area', 'admin_approved')
       OR NOT (
         v_order.service_area_status = 'inside'
         OR (v_order.service_area_review_status = 'approved' AND v_order.address_verification_status = 'admin_approved')
       ) THEN
      RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: alamat tujuan belum terverifikasi dalam area layanan atau disetujui Admin.';
    END IF;

    IF v_order.routing_status <> 'calculated'
       OR COALESCE(v_order.routing_provider, '') NOT IN ('osrm_osm_backend', 'admin_verified')
       OR v_order.route_distance_km IS NULL
       OR v_order.total_shipping_fee IS NULL THEN
      RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: jarak rute OSRM backend atau jarak verifikasi Admin belum terverifikasi.';
    END IF;

    IF v_order.buyer_price_approved_at IS NULL THEN
      RAISE EXCEPTION 'Pembelian dan pengantaran terkunci: pembeli belum menyetujui rincian harga dan ongkir final.';
    END IF;
  END IF;

  -- Enforce DP gate before purchasing/pickup/delivery/completion
  IF v_order.dp_required = true
     AND v_order.dp_status <> 'verified'
     AND p_next_status IN ('purchasing', 'picked_up', 'delivering', 'completed') THEN
    RAISE EXCEPTION 'DP 70%% belum diverifikasi oleh Admin. Pembelian dan pengantaran belum dapat dilanjutkan.';
  END IF;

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

  BEGIN
    PERFORM set_config('jekiy.system_rpc', 'on', true);

    UPDATE public.orders
    SET status = p_next_status,
        payment_status = CASE WHEN p_next_status = 'completed' THEN 'paid' ELSE payment_status END,
        final_payment_collected_at = CASE WHEN p_next_status = 'completed' THEN now() ELSE final_payment_collected_at END
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE;
  END;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_advance_order_step(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_advance_order_step(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 10. RPC: Admin reviews regular order address/service-area exception
--     ('approve_exception' | 'update_service_area' | 'reject')
--     Separate from review_jastip_service_area_as_admin() (untouched).
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_regular_order_area_as_admin(
  p_order_id uuid,
  p_decision text,
  p_note text,
  p_verified_distance_km numeric DEFAULT NULL,
  p_service_area_id uuid DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_updated public.orders%ROWTYPE;
  v_area RECORD;
  v_note text;
  v_has_verified_dist boolean := false;
  v_dist numeric(8,3) := NULL;
  v_next_status text;
  v_next_dispatch text;
  v_next_dp_status text;
  v_should_redispatch boolean := false;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Hanya Admin yang dapat meninjau pengecualian area pesanan reguler.';
  END IF;

  IF p_decision IS NULL OR p_decision NOT IN ('approve_exception', 'update_service_area', 'reject') THEN
    RAISE EXCEPTION 'Keputusan Admin tidak valid.';
  END IF;

  v_note := NULLIF(trim(COALESCE(p_note, '')), '');
  IF p_decision IN ('reject', 'update_service_area') AND v_note IS NULL THEN
    RAISE EXCEPTION 'Catatan keputusan Admin wajib diisi.';
  END IF;

  IF p_verified_distance_km IS NOT NULL THEN
    IF NOT (p_verified_distance_km >= 0 AND p_verified_distance_km <= 500) THEN
      RAISE EXCEPTION 'Jarak rute terverifikasi harus antara 0 hingga 500 km.';
    END IF;
    v_has_verified_dist := true;
    v_dist := ROUND(p_verified_distance_km, 3);
  END IF;

  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesanan tidak ditemukan.';
  END IF;

  IF COALESCE(v_order.order_type, 'regular') <> 'regular' THEN
    RAISE EXCEPTION 'RPC ini hanya berlaku untuk pesanan reguler. Gunakan peninjauan Jastip Custom untuk pesanan Jastip.';
  END IF;

  IF v_order.status IN ('completed', 'cancelled') THEN
    RAISE EXCEPTION 'Pesanan yang sudah selesai atau dibatalkan tidak dapat ditinjau ulang.';
  END IF;

  IF p_decision = 'reject' THEN
    BEGIN
      PERFORM set_config('jekiy.system_rpc', 'on', true);

      UPDATE public.orders
      SET address_verification_status = 'admin_rejected',
          address_verified_at = now(),
          address_verified_by = auth.uid(),
          address_verification_note = v_note,
          service_area_review_status = 'rejected',
          service_area_reviewed_at = now(),
          service_area_reviewed_by = auth.uid(),
          service_area_review_note = v_note,
          status = 'cancelled',
          dispatch_status = 'waiting_driver'
      WHERE id = p_order_id
      RETURNING * INTO v_updated;

      IF v_order.driver_id IS NOT NULL THEN
        UPDATE public.order_assignments
        SET is_active = false,
            offer_status = 'cancelled',
            unassigned_at = COALESCE(unassigned_at, now()),
            change_reason = 'Pesanan ditolak Admin pada peninjauan area/alamat.'
        WHERE order_id = p_order_id
          AND is_active = true;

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

      PERFORM set_config('jekiy.system_rpc', 'off', true);
    EXCEPTION
      WHEN OTHERS THEN
        PERFORM set_config('jekiy.system_rpc', 'off', true);
        RAISE;
    END;

    INSERT INTO public.order_address_verification_logs (
      order_id, actor_id, actor_role, outcome, previous_status, new_status, notes
    )
    VALUES (
      p_order_id, auth.uid(), 'admin', 'admin_rejected',
      COALESCE(v_order.address_verification_status, 'unverified'), 'admin_rejected', v_note
    );

    INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
    VALUES (
      p_order_id, 'regular_area_rejected', v_order.status, 'cancelled',
      'Pesanan reguler ditolak Admin pada peninjauan alamat/area: ' || v_note, auth.uid()
    );

    RETURN v_updated;
  END IF;

  IF p_decision = 'update_service_area' THEN
    IF p_service_area_id IS NULL THEN
      RAISE EXCEPTION 'Pilih area layanan aktif terlebih dahulu.';
    END IF;

    SELECT id, name, is_active
    INTO v_area
    FROM public.service_areas
    WHERE id = p_service_area_id;

    IF NOT FOUND OR NOT COALESCE(v_area.is_active, false) THEN
      RAISE EXCEPTION 'Area layanan yang dipilih tidak ditemukan atau sedang nonaktif.';
    END IF;
  END IF;

  IF (v_has_verified_dist OR p_decision = 'update_service_area')
     AND (v_order.buyer_price_approved_at IS NOT NULL OR COALESCE(v_order.dp_status, '') IN ('pending_verification', 'verified')) THEN
    RAISE EXCEPTION 'Area layanan atau jarak terverifikasi tidak dapat diubah karena pembeli sudah menyetujui harga atau proses DP sudah berjalan.';
  END IF;

  -- Determine safe next status after Admin approval
  IF v_order.driver_id IS NULL THEN
    v_next_status := 'waiting_driver';
    v_next_dispatch := 'searching';
    v_next_dp_status := v_order.dp_status;
    v_should_redispatch := true;
  ELSIF v_order.products_availability_status = 'available'
        AND (v_has_verified_dist OR (v_order.routing_status = 'calculated' AND COALESCE(v_order.routing_provider, '') IN ('osrm_osm_backend', 'admin_verified') AND v_order.route_distance_km IS NOT NULL AND v_order.total_shipping_fee IS NOT NULL))
        AND v_order.buyer_price_approved_at IS NULL THEN
    v_next_status := 'awaiting_price_confirmation';
    v_next_dispatch := 'accepted';
    v_next_dp_status := v_order.dp_status;
  ELSIF v_order.products_availability_status = 'available'
        AND (v_has_verified_dist OR (v_order.routing_status = 'calculated' AND COALESCE(v_order.routing_provider, '') IN ('osrm_osm_backend', 'admin_verified') AND v_order.route_distance_km IS NOT NULL AND v_order.total_shipping_fee IS NOT NULL))
        AND v_order.buyer_price_approved_at IS NOT NULL THEN
    v_next_status := CASE
      WHEN v_order.dp_required AND COALESCE(v_order.dp_status, '') = 'verified' THEN 'purchasing'
      WHEN v_order.dp_required THEN 'awaiting_dp_payment'
      ELSE 'purchasing'
    END;
    v_next_dp_status := CASE
      WHEN v_order.dp_required AND COALESCE(v_order.dp_status, '') = 'verified' THEN 'verified'
      WHEN v_order.dp_required THEN 'awaiting_payment'
      ELSE 'not_required'
    END;
    v_next_dispatch := 'accepted';
  ELSE
    v_next_status := CASE WHEN v_order.driver_accepted_at IS NOT NULL THEN 'checking_availability' ELSE 'driver_assigned' END;
    v_next_dispatch := v_order.dispatch_status;
    v_next_dp_status := v_order.dp_status;
  END IF;

  BEGIN
    PERFORM set_config('jekiy.system_rpc', 'on', true);

    UPDATE public.orders
    SET address_verification_status = 'admin_approved',
        address_verified_at = now(),
        address_verified_by = auth.uid(),
        address_verification_note = COALESCE(v_note, address_verification_note),
        address_verification_source = 'admin_review',
        service_area_status = CASE WHEN p_decision = 'update_service_area' THEN 'inside' ELSE service_area_status END,
        service_area_id = CASE WHEN p_decision = 'update_service_area' THEN v_area.id ELSE service_area_id END,
        service_area_name_snapshot = CASE WHEN p_decision = 'update_service_area' THEN v_area.name ELSE service_area_name_snapshot END,
        service_area_review_status = 'approved',
        service_area_reviewed_at = now(),
        service_area_reviewed_by = auth.uid(),
        service_area_review_note = v_note,
        routing_status = CASE WHEN v_has_verified_dist THEN 'calculated' ELSE routing_status END,
        routing_provider = CASE WHEN v_has_verified_dist THEN 'admin_verified' ELSE routing_provider END,
        route_distance_km = CASE WHEN v_has_verified_dist THEN v_dist ELSE route_distance_km END,
        shipping_confirmed = CASE WHEN v_has_verified_dist THEN true ELSE shipping_confirmed END,
        issue_category = CASE WHEN issue_category = 'address_issue' THEN NULL ELSE issue_category END,
        issue_description = CASE WHEN issue_category = 'address_issue' THEN NULL ELSE issue_description END,
        issue_resolved_at = CASE WHEN issue_category = 'address_issue' THEN now() ELSE issue_resolved_at END,
        dp_status = v_next_dp_status,
        status = v_next_status,
        dispatch_status = v_next_dispatch
    WHERE id = p_order_id
    RETURNING * INTO v_updated;

    PERFORM set_config('jekiy.system_rpc', 'off', true);
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('jekiy.system_rpc', 'off', true);
      RAISE;
  END;

  INSERT INTO public.order_address_verification_logs (
    order_id, actor_id, actor_role, outcome, previous_status, new_status,
    verification_source, matched_service_area_id, matched_service_area_name,
    routing_provider, route_distance_km, notes
  )
  VALUES (
    p_order_id, auth.uid(), 'admin',
    CASE WHEN p_decision = 'update_service_area' THEN 'admin_area_updated' ELSE 'admin_approved_exception' END,
    COALESCE(v_order.address_verification_status, 'unverified'),
    'admin_approved',
    'admin_review',
    CASE WHEN p_decision = 'update_service_area' THEN v_area.id ELSE NULL END,
    CASE WHEN p_decision = 'update_service_area' THEN v_area.name ELSE NULL END,
    CASE WHEN v_has_verified_dist THEN 'admin_verified' ELSE NULL END,
    v_dist,
    COALESCE(
      v_note,
      CASE
        WHEN p_decision = 'update_service_area' THEN 'Area layanan pesanan diperbarui ke ' || v_area.name || '.'
        ELSE 'Pengecualian alamat/area disetujui Admin.'
      END
    )
  );

  INSERT INTO public.order_activity_logs (order_id, activity_type, from_value, to_value, notes, actor_id)
  VALUES (
    p_order_id,
    CASE WHEN p_decision = 'update_service_area' THEN 'service_area_updated_for_order' ELSE 'regular_area_exception_approved' END,
    v_order.status,
    v_updated.status,
    CASE
      WHEN p_decision = 'update_service_area' THEN 'Admin memperbarui area layanan pesanan ke "' || v_area.name || '"' || COALESCE(': ' || v_note, '.')
      ELSE 'Admin menyetujui pengecualian alamat/area pesanan reguler' || COALESCE(': ' || v_note, '.')
    END,
    auth.uid()
  );

  IF v_should_redispatch THEN
    RETURN public.dispatch_order_to_nearest_driver(p_order_id, NULL);
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.review_regular_order_area_as_admin(uuid, text, text, numeric, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_regular_order_area_as_admin(uuid, text, text, numeric, uuid) TO authenticated;

COMMIT;
