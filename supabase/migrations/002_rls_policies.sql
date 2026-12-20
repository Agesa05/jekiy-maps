-- ============================================================================
-- JEKIY Stage 2 — Migration 002: Row Level Security (RLS) Policies
-- ============================================================================

-- Helper function to verify admin role without triggering recursive RLS lookups
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
  );
$$;

-- Helper function for UMKM owner/admin checks without exposing public.profiles to anon
CREATE OR REPLACE FUNCTION public.is_umkm_owner_or_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role IN ('umkm_owner', 'admin')
  );
$$;

-- Helper function to read caller's current role without RLS recursion in UPDATE policies
CREATE OR REPLACE FUNCTION public.get_my_profile_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE auth.uid() IS NOT NULL
    AND p.id = auth.uid()
  LIMIT 1;
$$;

-- Schema, table, column & function privileges (evaluated before RLS policies)
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT INSERT (id, full_name, phone, avatar_url, role) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (full_name, phone, avatar_url, role) ON TABLE public.profiles TO authenticated;

REVOKE ALL ON TABLE
  public.categories,
  public.locations,
  public.umkm,
  public.business_hours,
  public.menus
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.categories,
  public.locations,
  public.umkm,
  public.business_hours,
  public.menus
TO anon, authenticated;

GRANT INSERT, UPDATE, DELETE ON TABLE
  public.categories,
  public.locations,
  public.business_hours,
  public.menus
TO authenticated;

GRANT INSERT, DELETE ON TABLE public.umkm TO authenticated;
GRANT UPDATE (
  location_id,
  category_id,
  business_name,
  slug,
  short_description,
  description,
  phone,
  whatsapp_number,
  image_url,
  featured,
  status
) ON TABLE public.umkm TO authenticated;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.is_umkm_owner_or_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_umkm_owner_or_admin() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_my_profile_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_profile_role() TO authenticated;

-- Enable RLS across all tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.umkm ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menus ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 1. profiles policies (strictly TO authenticated — never public)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "profiles_select_own_or_admin" ON public.profiles;
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id OR public.is_admin());

DROP POLICY IF EXISTS "profiles_insert_own_non_privileged" ON public.profiles;
CREATE POLICY "profiles_insert_own_non_privileged"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = id
    AND role IN ('customer', 'umkm_owner')
  );

DROP POLICY IF EXISTS "profiles_update_own_keep_role" ON public.profiles;
CREATE POLICY "profiles_update_own_keep_role"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND role IS NOT NULL
    AND role = public.get_my_profile_role()
  );

DROP POLICY IF EXISTS "profiles_update_admin_all" ON public.profiles;
CREATE POLICY "profiles_update_admin_all"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ----------------------------------------------------------------------------
-- 2. categories policies
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "categories_select_public" ON public.categories;
CREATE POLICY "categories_select_public"
  ON public.categories
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "categories_admin_manage" ON public.categories;
CREATE POLICY "categories_admin_manage"
  ON public.categories
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ----------------------------------------------------------------------------
-- 3. locations policies
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "locations_select_public_approved_or_auth" ON public.locations;
CREATE POLICY "locations_select_public_approved_or_auth"
  ON public.locations
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.location_id = locations.id
        AND (u.status = 'approved' OR u.owner_id = auth.uid())
    )
    OR public.is_umkm_owner_or_admin()
  );

DROP POLICY IF EXISTS "locations_insert_owner_or_admin" ON public.locations;
CREATE POLICY "locations_insert_owner_or_admin"
  ON public.locations
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('umkm_owner', 'admin')
    )
  );

DROP POLICY IF EXISTS "locations_update_delete_admin" ON public.locations;
CREATE POLICY "locations_update_delete_admin"
  ON public.locations
  FOR UPDATE
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "locations_delete_admin" ON public.locations;
CREATE POLICY "locations_delete_admin"
  ON public.locations
  FOR DELETE
  USING (public.is_admin());

-- ----------------------------------------------------------------------------
-- 4. umkm policies
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "umkm_select_approved_owner_or_admin" ON public.umkm;
CREATE POLICY "umkm_select_approved_owner_or_admin"
  ON public.umkm
  FOR SELECT
  USING (
    status = 'approved'
    OR owner_id = auth.uid()
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "umkm_insert_owner_pending_only" ON public.umkm;
CREATE POLICY "umkm_insert_owner_pending_only"
  ON public.umkm
  FOR INSERT
  WITH CHECK (
    owner_id = auth.uid()
    AND status = 'pending'
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('umkm_owner', 'admin')
    )
  );

-- Owners may update their business details, but CANNOT change status or owner_id
DROP POLICY IF EXISTS "umkm_update_owner_non_status" ON public.umkm;
CREATE POLICY "umkm_update_owner_non_status"
  ON public.umkm
  FOR UPDATE
  USING (owner_id = auth.uid())
  WITH CHECK (
    owner_id = auth.uid()
    AND status = (SELECT u.status FROM public.umkm u WHERE u.id = umkm.id)
  );

-- Only admins may approve/reject UMKM or perform administrative updates
DROP POLICY IF EXISTS "umkm_update_admin_all" ON public.umkm;
CREATE POLICY "umkm_update_admin_all"
  ON public.umkm
  FOR UPDATE
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "umkm_delete_owner_or_admin" ON public.umkm;
CREATE POLICY "umkm_delete_owner_or_admin"
  ON public.umkm
  FOR DELETE
  USING (owner_id = auth.uid() OR public.is_admin());

-- ----------------------------------------------------------------------------
-- 5. business_hours policies
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "business_hours_select_public_or_owner" ON public.business_hours;
CREATE POLICY "business_hours_select_public_or_owner"
  ON public.business_hours
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.id = business_hours.umkm_id
        AND (u.status = 'approved' OR u.owner_id = auth.uid())
    )
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "business_hours_manage_owner_or_admin" ON public.business_hours;
CREATE POLICY "business_hours_manage_owner_or_admin"
  ON public.business_hours
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.id = business_hours.umkm_id AND u.owner_id = auth.uid()
    )
    OR public.is_admin()
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.id = business_hours.umkm_id AND u.owner_id = auth.uid()
    )
    OR public.is_admin()
  );

-- ----------------------------------------------------------------------------
-- 6. menus policies
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "menus_select_available_or_owner" ON public.menus;
CREATE POLICY "menus_select_available_or_owner"
  ON public.menus
  FOR SELECT
  USING (
    (
      is_available = true
      AND EXISTS (
        SELECT 1
        FROM public.umkm u
        WHERE u.id = menus.umkm_id AND u.status = 'approved'
      )
    )
    OR EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.id = menus.umkm_id AND u.owner_id = auth.uid()
    )
    OR public.is_admin()
  );

DROP POLICY IF EXISTS "menus_manage_owner_or_admin" ON public.menus;
CREATE POLICY "menus_manage_owner_or_admin"
  ON public.menus
  FOR ALL
  USING (
    EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.id = menus.umkm_id AND u.owner_id = auth.uid()
    )
    OR public.is_admin()
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.umkm u
      WHERE u.id = menus.umkm_id AND u.owner_id = auth.uid()
    )
    OR public.is_admin()
  );
