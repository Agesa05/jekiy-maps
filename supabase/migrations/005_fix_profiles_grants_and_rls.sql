-- ============================================================================
-- JEKIY Stage 2 — Migration 005 (Final Hardened):
-- Least-Privilege Grants, Stale profiles Policy Cleanup & RLS Safety
--
-- Safety guarantees:
--   - Runs atomically inside BEGIN ... COMMIT (rolls back cleanly on any error)
--   - Keeps RLS enabled on all 6 tables
--   - Does NOT drop tables, alter columns, change user roles, or delete data
--   - Revokes ALL table privileges (including TRUNCATE, REFERENCES, TRIGGER)
--     from PUBLIC, anon, and authenticated on ALL 6 tables before re-granting
--     strictly minimal privileges (never touches postgres / service_role)
--   - Revokes CREATE on schema public from PUBLIC, anon, and authenticated
--   - Drops any unexpected/legacy policy ONLY on public.profiles
--   - Preserves all policies on categories, umkm, business_hours, and menus
--     (updates locations_select_public_approved_or_auth in-place to use a
--     SECURITY DEFINER helper so anon stays blocked from public.profiles)
-- ============================================================================

BEGIN;

-- 1. Ensure RLS stays enabled on all application tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.umkm ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menus ENABLE ROW LEVEL SECURITY;

-- 2. Schema-level privileges: USAGE only (never CREATE for untrusted roles)
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- 3. Strict least-privilege table & column GRANTs (fixes PostgreSQL error 42501
--    and removes any leftover TRUNCATE, REFERENCES, or TRIGGER grants)

-- 3a. public.profiles: ZERO access for PUBLIC/anon; no DELETE for authenticated;
--     INSERT/UPDATE restricted to explicit columns (id & created_at immutable on UPDATE)
REVOKE ALL ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.profiles TO authenticated;
GRANT INSERT (id, full_name, phone, avatar_url, role) ON TABLE public.profiles TO authenticated;
GRANT UPDATE (full_name, phone, avatar_url, role) ON TABLE public.profiles TO authenticated;

-- 3b. Catalog tables: clear ALL prior grants from PUBLIC, anon, authenticated
--     so NO TRUNCATE, REFERENCES, TRIGGER, or stale write privilege survives
REVOKE ALL ON TABLE
  public.categories,
  public.locations,
  public.umkm,
  public.business_hours,
  public.menus
FROM PUBLIC, anon, authenticated;

-- Read-only catalog access for anon & authenticated (still filtered by RLS)
GRANT SELECT ON TABLE
  public.categories,
  public.locations,
  public.umkm,
  public.business_hours,
  public.menus
TO anon, authenticated;

-- Minimal write access for authenticated (still strictly enforced by RLS)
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

-- 4. Recursion-safe SECURITY DEFINER helper functions
-- Run in Supabase SQL Editor as postgres (trusted owner with BYPASSRLS).
-- Non-privileged users cannot ALTER/REPLACE functions owned by postgres.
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

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.is_umkm_owner_or_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_umkm_owner_or_admin() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.get_my_profile_role() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_profile_role() TO authenticated;

-- 5. Remove ANY old/unexpected policies ONLY on public.profiles
-- (PostgreSQL OR-combines permissive policies, so stray policies could widen access)
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'profiles'
  LOOP
    RAISE NOTICE 'Dropping existing profiles policy: %', pol.policyname;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', pol.policyname);
  END LOOP;
END;
$$;

-- 6. Recreate the 4 canonical policies on public.profiles (strictly TO authenticated)
CREATE POLICY "profiles_select_own_or_admin"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id OR public.is_admin());

CREATE POLICY "profiles_insert_own_non_privileged"
  ON public.profiles
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = id
    AND role IN ('customer', 'umkm_owner')
  );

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

CREATE POLICY "profiles_update_admin_all"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 7. Update locations_select_public_approved_or_auth in-place:
-- Replace direct subquery on public.profiles with public.is_umkm_owner_or_admin()
-- so anon never triggers 42501 on public map queries while staying blocked from profiles.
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

COMMIT;

-- ============================================================================
-- VERIFICATION QUERIES (Run separately AFTER COMMIT in Supabase SQL Editor)
-- ============================================================================

-- A. Confirm ONLY the 4 canonical policies exist on public.profiles:
-- SELECT policyname, permissive, cmd, roles, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public' AND tablename = 'profiles'
-- ORDER BY cmd, policyname;

-- B. Confirm NO TRUNCATE/REFERENCES/TRIGGER/unexpected grants exist on all 6 tables:
-- SELECT table_name, grantee, privilege_type
-- FROM information_schema.role_table_grants
-- WHERE table_schema = 'public'
--   AND table_name IN ('profiles', 'categories', 'locations', 'umkm', 'business_hours', 'menus')
--   AND grantee IN ('PUBLIC', 'anon', 'authenticated')
-- ORDER BY table_name, grantee, privilege_type;

-- C. Confirm column-scoped INSERT/UPDATE grants on profiles and umkm:
-- SELECT table_name, grantee, column_name, privilege_type
-- FROM information_schema.role_column_grants
-- WHERE table_schema = 'public'
--   AND table_name IN ('profiles', 'umkm')
--   AND grantee IN ('PUBLIC', 'anon', 'authenticated')
--   AND privilege_type IN ('INSERT', 'UPDATE')
-- ORDER BY table_name, grantee, privilege_type, column_name;

-- D. Confirm schema public does NOT grant CREATE to PUBLIC/anon/authenticated:
-- SELECT has_schema_privilege('anon', 'public', 'CREATE') AS anon_can_create,
--        has_schema_privilege('authenticated', 'public', 'CREATE') AS auth_can_create,
--        has_schema_privilege('anon', 'public', 'USAGE') AS anon_can_use,
--        has_schema_privilege('authenticated', 'public', 'USAGE') AS auth_can_use;

-- E. Confirm SECURITY DEFINER helpers are owned by a trusted role with locked search_path:
-- SELECT p.proname,
--        pg_get_userbyid(p.proowner) AS owner,
--        r.rolsuper,
--        r.rolbypassrls,
--        p.prosecdef AS is_security_definer,
--        p.proconfig AS config,
--        has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
--        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- JOIN pg_roles r ON r.oid = p.proowner
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('is_admin', 'is_umkm_owner_or_admin', 'get_my_profile_role')
-- ORDER BY p.proname;

-- F. Verify anon public map works & profiles is blocked, plus authenticated isolation (safe ROLLBACK):
-- BEGIN;
--   -- 1) Anon check
--   SET LOCAL ROLE anon;
--   SELECT count(*) AS approved_locations_visible_to_anon FROM public.locations; -- MUST succeed
--   -- SELECT count(*) FROM public.profiles; -- MUST fail with 42501
--
--   -- 2) Admin check (replace <ADMIN_UUID> with englano24@gmail.com UUID from auth.users)
--   SET LOCAL ROLE authenticated;
--   SELECT set_config('request.jwt.claims', '{"sub":"<ADMIN_UUID>","role":"authenticated"}', true);
--   SELECT id, full_name, role FROM public.profiles; -- Admin sees all profiles
--
--   -- 3) Non-admin customer check (replace <OTHER_USER_UUID> with a non-admin UUID)
--   SELECT set_config('request.jwt.claims', '{"sub":"<OTHER_USER_UUID>","role":"authenticated"}', true);
--   SELECT id, full_name, role FROM public.profiles WHERE id = '<ADMIN_UUID>'; -- MUST return 0 rows
--   SELECT id, full_name, role FROM public.profiles WHERE id = '<OTHER_USER_UUID>'; -- Own row only
--   -- MUST fail with RLS violation:
--   -- UPDATE public.profiles SET role = 'admin' WHERE id = '<OTHER_USER_UUID>';
--   -- UPDATE public.profiles SET role = 'driver' WHERE id = '<OTHER_USER_UUID>';
--   -- UPDATE public.profiles SET role = 'umkm_owner' WHERE id = '<OTHER_USER_UUID>';
-- ROLLBACK;
