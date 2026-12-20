-- ============================================================================
-- JEKIY — Migration 006: Per-Kilometer Shipping Calculation, Order Snapshots,
-- Revenue Split, and Driver Pickup Route Management
--
-- Prerequisites:
--   - Migrations 001–005 already applied (especially 005 for profiles &
--     locations grants/anti-recursion helpers).
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT
--   - Does NOT drop, alter, or delete any existing table or data
--   - Keeps RLS enabled on all tables with least-privilege GRANTs
--   - Validates & recomputes shipping fees and JEKIY/Driver shares inside
--     PostgreSQL triggers (client-submitted fees/snapshots are ignored!)
--   - Preserves historical tariff snapshots on existing orders whenever
--     shipping_settings changes
-- ============================================================================

BEGIN;

-- Ensure schema remains locked against untrusted object creation
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- ----------------------------------------------------------------------------
-- 1. public.shipping_settings (single active tariff row, id = 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shipping_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  base_distance_km numeric(6,2) NOT NULL DEFAULT 2.50 CHECK (base_distance_km >= 0),
  base_fee integer NOT NULL DEFAULT 5000 CHECK (base_fee >= 0),
  extra_fee_per_km integer NOT NULL DEFAULT 2000 CHECK (extra_fee_per_km >= 0),
  extra_umkm_fee integer NOT NULL DEFAULT 2000 CHECK (extra_umkm_fee >= 0),
  jekiy_share_percent numeric(5,2) NOT NULL DEFAULT 10.00
    CHECK (jekiy_share_percent >= 0 AND jekiy_share_percent <= 100),
  driver_share_percent numeric(5,2) NOT NULL DEFAULT 90.00
    CHECK (driver_share_percent >= 0 AND driver_share_percent <= 100),
  admin_whatsapp_number text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT chk_shipping_share_sum_100 CHECK (
    jekiy_share_percent + driver_share_percent = 100.00
  )
);

-- Default JEKIY tariff seed (safe & idempotent)
INSERT INTO public.shipping_settings (
  id,
  base_distance_km,
  base_fee,
  extra_fee_per_km,
  extra_umkm_fee,
  jekiy_share_percent,
  driver_share_percent
)
VALUES (1, 2.50, 5000, 2000, 2000, 10.00, 90.00)
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. public.orders (immutable tariff snapshot + DB-validated breakdown)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_code text NOT NULL UNIQUE
    DEFAULT ('JKY-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  customer_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) >= 2),
  customer_phone text,
  driver_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  delivery_address text NOT NULL CHECK (char_length(trim(delivery_address)) >= 5),
  delivery_latitude double precision
    CHECK (delivery_latitude IS NULL OR (delivery_latitude BETWEEN -90 AND 90)),
  delivery_longitude double precision
    CHECK (delivery_longitude IS NULL OR (delivery_longitude BETWEEN -180 AND 180)),
  notes text,

  -- Tariff snapshot frozen when the order is created
  snapshot_base_distance_km numeric(6,2) NOT NULL,
  snapshot_base_fee integer NOT NULL,
  snapshot_extra_fee_per_km integer NOT NULL,
  snapshot_extra_umkm_fee integer NOT NULL,
  snapshot_jekiy_share_percent numeric(5,2) NOT NULL,
  snapshot_driver_share_percent numeric(5,2) NOT NULL,

  -- OpenStreetMap routing metadata & calculated breakdown (NULL if routing failed)
  routing_status text NOT NULL DEFAULT 'pending_admin_review'
    CHECK (routing_status IN ('calculated', 'failed', 'missing_coordinates', 'pending_admin_review')),
  routing_provider text,
  route_distance_km numeric(8,3)
    CHECK (route_distance_km IS NULL OR route_distance_km >= 0),
  route_duration_minutes numeric(8,2)
    CHECK (route_duration_minutes IS NULL OR route_duration_minutes >= 0),
  total_umkm integer NOT NULL DEFAULT 1 CHECK (total_umkm >= 1),

  additional_distance_km numeric(8,3),
  additional_km_billed integer,
  distance_fee integer,
  umkm_extra_fee integer,
  total_shipping_fee integer,
  product_subtotal integer NOT NULL DEFAULT 0 CHECK (product_subtotal >= 0),
  total_estimated_payment integer,

  -- Revenue split: always guaranteed jekiy_share + driver_share = total_shipping_fee
  jekiy_share integer,
  driver_share integer,

  -- Confirmation, fulfillment, payment & settlement statuses
  shipping_confirmed boolean NOT NULL DEFAULT false,
  shipping_confirmed_at timestamptz,
  shipping_confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'awaiting_admin_confirmation'
    CHECK (status IN ('awaiting_admin_confirmation', 'confirmed', 'picking_up', 'delivering', 'completed', 'cancelled')),
  payment_status text NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid', 'paid', 'refunded')),
  settlement_status text NOT NULL DEFAULT 'pending'
    CHECK (settlement_status IN ('pending', 'settled')),
  settled_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT chk_order_share_balance CHECK (
    total_shipping_fee IS NULL OR (
      jekiy_share IS NOT NULL
      AND driver_share IS NOT NULL
      AND jekiy_share >= 0
      AND driver_share >= 0
      AND jekiy_share + driver_share = total_shipping_fee
    )
  ),
  CONSTRAINT chk_order_snapshot_share_sum CHECK (
    snapshot_jekiy_share_percent + snapshot_driver_share_percent = 100.00
  )
);

CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON public.orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_driver_id ON public.orders(driver_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders(created_at DESC);

-- ----------------------------------------------------------------------------
-- 3. public.order_stops (ordered UMKM pickup sequence for drivers)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  umkm_id uuid NOT NULL REFERENCES public.umkm(id) ON DELETE RESTRICT,
  pickup_order integer NOT NULL CHECK (pickup_order >= 1),
  umkm_name_snapshot text NOT NULL,
  location_address_snapshot text NOT NULL,
  location_lat_snapshot double precision,
  location_lng_snapshot double precision,
  picked_up boolean NOT NULL DEFAULT false,
  picked_up_at timestamptz,
  UNIQUE (order_id, pickup_order),
  UNIQUE (order_id, umkm_id)
);

CREATE INDEX IF NOT EXISTS idx_order_stops_order_id ON public.order_stops(order_id);

-- ----------------------------------------------------------------------------
-- 4. public.order_items (product line items snapshot)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  umkm_id uuid NOT NULL REFERENCES public.umkm(id) ON DELETE RESTRICT,
  menu_id uuid REFERENCES public.menus(id) ON DELETE SET NULL,
  item_name_snapshot text NOT NULL,
  unit_price_snapshot integer NOT NULL CHECK (unit_price_snapshot >= 0),
  quantity integer NOT NULL CHECK (quantity >= 1),
  line_total integer NOT NULL CHECK (line_total >= 0)
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);

-- ----------------------------------------------------------------------------
-- 5. Pure authoritative shipping calculation helper + triggers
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
    -- Freeze active tariff snapshot from DB (ignore client-sent snapshot/fees)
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

    -- Non-admins cannot self-confirm shipping, self-assign drivers, or self-settle
    IF NOT v_is_admin THEN
      NEW.driver_id := NULL;
      NEW.shipping_confirmed := false;
      NEW.shipping_confirmed_at := NULL;
      NEW.shipping_confirmed_by := NULL;
      NEW.status := 'awaiting_admin_confirmation';
      NEW.payment_status := 'unpaid';
      NEW.settlement_status := 'pending';
      NEW.settled_at := NULL;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Historical snapshots NEVER change after creation
    NEW.snapshot_base_distance_km := OLD.snapshot_base_distance_km;
    NEW.snapshot_base_fee := OLD.snapshot_base_fee;
    NEW.snapshot_extra_fee_per_km := OLD.snapshot_extra_fee_per_km;
    NEW.snapshot_extra_umkm_fee := OLD.snapshot_extra_umkm_fee;
    NEW.snapshot_jekiy_share_percent := OLD.snapshot_jekiy_share_percent;
    NEW.snapshot_driver_share_percent := OLD.snapshot_driver_share_percent;
    NEW.customer_id := OLD.customer_id;
    NEW.order_code := OLD.order_code;
    NEW.created_at := OLD.created_at;

    -- Restrict driver updates strictly to delivery fulfillment status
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
      IF NEW.status NOT IN ('picking_up', 'delivering', 'completed') THEN
        RAISE EXCEPTION 'Driver hanya dapat memperbarui status menjadi picking_up, delivering, atau completed.';
      END IF;
    END IF;
  END IF;

  -- Never fabricate fees when routing failed or coordinates are missing
  IF NEW.routing_status = 'calculated' AND NEW.route_distance_km IS NOT NULL THEN
    -- Round diff to 6 decimals before CEIL to avoid IEEE-754 drift at exact 2.5 km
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

  -- Audit timestamps for admin confirmation & driver settlement
  IF NEW.shipping_confirmed = true AND (TG_OP = 'INSERT' OR COALESCE(OLD.shipping_confirmed, false) = false) THEN
    NEW.shipping_confirmed_at := now();
    NEW.shipping_confirmed_by := auth.uid();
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

-- Auto-maintain shipping_settings.updated_at & updated_by
CREATE OR REPLACE FUNCTION public.set_shipping_settings_audit()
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

REVOKE ALL ON FUNCTION public.set_shipping_settings_audit() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_shipping_settings_audit ON public.shipping_settings;
CREATE TRIGGER trg_shipping_settings_audit
  BEFORE UPDATE ON public.shipping_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_shipping_settings_audit();

-- Guard driver updates on order_stops to pickup status only
CREATE OR REPLACE FUNCTION public.guard_order_stops_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_admin() THEN
    NEW.order_id := OLD.order_id;
    NEW.umkm_id := OLD.umkm_id;
    NEW.pickup_order := OLD.pickup_order;
    NEW.umkm_name_snapshot := OLD.umkm_name_snapshot;
    NEW.location_address_snapshot := OLD.location_address_snapshot;
    NEW.location_lat_snapshot := OLD.location_lat_snapshot;
    NEW.location_lng_snapshot := OLD.location_lng_snapshot;
  END IF;
  IF NEW.picked_up = true AND COALESCE(OLD.picked_up, false) = false THEN
    NEW.picked_up_at := now();
  ELSIF NEW.picked_up = false THEN
    NEW.picked_up_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_order_stops_update() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_order_stops_guard ON public.order_stops;
CREATE TRIGGER trg_order_stops_guard
  BEFORE UPDATE ON public.order_stops
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_order_stops_update();

-- Auto-recompute order line item total from unit price * quantity on insert
CREATE OR REPLACE FUNCTION public.compute_order_item_total()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.line_total := NEW.unit_price_snapshot * NEW.quantity;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_order_item_total() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_order_items_total ON public.order_items;
CREATE TRIGGER trg_order_items_total
  BEFORE INSERT OR UPDATE ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.compute_order_item_total();

-- ----------------------------------------------------------------------------
-- 6. Enable RLS & least-privilege GRANTs
-- ----------------------------------------------------------------------------
ALTER TABLE public.shipping_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_stops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.shipping_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.shipping_settings TO anon, authenticated;
GRANT UPDATE (
  base_distance_km,
  base_fee,
  extra_fee_per_km,
  extra_umkm_fee,
  jekiy_share_percent,
  driver_share_percent,
  admin_whatsapp_number
) ON TABLE public.shipping_settings TO authenticated;

REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.orders TO authenticated;

REVOKE ALL ON TABLE public.order_stops FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.order_stops TO authenticated;
GRANT UPDATE (picked_up, picked_up_at) ON TABLE public.order_stops TO authenticated;

REVOKE ALL ON TABLE public.order_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.order_items TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Row Level Security Policies
-- ----------------------------------------------------------------------------

-- shipping_settings: public read for tariff calculation; admin-only update
DROP POLICY IF EXISTS "shipping_settings_select_public" ON public.shipping_settings;
CREATE POLICY "shipping_settings_select_public"
  ON public.shipping_settings
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "shipping_settings_update_admin" ON public.shipping_settings;
CREATE POLICY "shipping_settings_update_admin"
  ON public.shipping_settings
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- orders: customer owns read/insert; driver reads & updates assigned orders; admin full
DROP POLICY IF EXISTS "orders_select_party_or_admin" ON public.orders;
CREATE POLICY "orders_select_party_or_admin"
  ON public.orders
  FOR SELECT
  TO authenticated
  USING (
    customer_id = auth.uid()
    OR driver_id = auth.uid()
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "orders_insert_customer_or_admin" ON public.orders;
CREATE POLICY "orders_insert_customer_or_admin"
  ON public.orders
  FOR INSERT
  TO authenticated
  WITH CHECK (
    customer_id = auth.uid()
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "orders_update_driver_or_admin" ON public.orders;
CREATE POLICY "orders_update_driver_or_admin"
  ON public.orders
  FOR UPDATE
  TO authenticated
  USING (driver_id = auth.uid() OR public.is_admin())
  WITH CHECK (driver_id = auth.uid() OR public.is_admin());

-- order_stops: scoped to parent order access
DROP POLICY IF EXISTS "order_stops_select_party_or_admin" ON public.order_stops;
CREATE POLICY "order_stops_select_party_or_admin"
  ON public.order_stops
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_stops.order_id
        AND (o.customer_id = auth.uid() OR o.driver_id = auth.uid() OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS "order_stops_insert_owner_or_admin" ON public.order_stops;
CREATE POLICY "order_stops_insert_owner_or_admin"
  ON public.order_stops
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_stops.order_id
        AND (o.customer_id = auth.uid() OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS "order_stops_update_driver_or_admin" ON public.order_stops;
CREATE POLICY "order_stops_update_driver_or_admin"
  ON public.order_stops
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_stops.order_id
        AND (o.driver_id = auth.uid() OR public.is_admin())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_stops.order_id
        AND (o.driver_id = auth.uid() OR public.is_admin())
    )
  );

-- order_items: scoped to parent order access
DROP POLICY IF EXISTS "order_items_select_party_or_admin" ON public.order_items;
CREATE POLICY "order_items_select_party_or_admin"
  ON public.order_items
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_items.order_id
        AND (o.customer_id = auth.uid() OR o.driver_id = auth.uid() OR public.is_admin())
    )
  );

DROP POLICY IF EXISTS "order_items_insert_owner_or_admin" ON public.order_items;
CREATE POLICY "order_items_insert_owner_or_admin"
  ON public.order_items
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = order_items.order_id
        AND (o.customer_id = auth.uid() OR public.is_admin())
    )
  );

COMMIT;
