-- ============================================================================
-- JEKIY Stage 2 — Migration 001: Initial Relational Schema
-- Target: Supabase PostgreSQL
-- Operating Area: Kecamatan Kotagajah, Kabupaten Lampung Tengah, Indonesia
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. profiles (linked 1:1 with auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  phone text,
  avatar_url text,
  role text NOT NULL DEFAULT 'customer'
    CHECK (role IN ('customer', 'umkm_owner', 'driver', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. categories
CREATE TABLE IF NOT EXISTS public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  slug text NOT NULL UNIQUE,
  icon text NOT NULL DEFAULT 'utensils',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 3. locations (separated from umkm so multiple UMKM can share one coordinate)
CREATE TABLE IF NOT EXISTS public.locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  address text NOT NULL CHECK (char_length(trim(address)) >= 5),
  village text NOT NULL DEFAULT 'Kotagajah',
  district text NOT NULL DEFAULT 'Kecamatan Kotagajah',
  landmark_note text,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. umkm (each UMKM has exactly one fixed location via NOT NULL location_id)
CREATE TABLE IF NOT EXISTS public.umkm (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  location_id uuid NOT NULL REFERENCES public.locations(id) ON DELETE RESTRICT,
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  business_name text NOT NULL CHECK (char_length(trim(business_name)) >= 3),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  short_description text,
  description text NOT NULL CHECK (char_length(trim(description)) >= 10),
  phone text,
  whatsapp_number text,
  image_url text,
  featured boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_umkm_status ON public.umkm(status);
CREATE INDEX IF NOT EXISTS idx_umkm_location_id ON public.umkm(location_id);
CREATE INDEX IF NOT EXISTS idx_umkm_category_id ON public.umkm(category_id);
CREATE INDEX IF NOT EXISTS idx_umkm_owner_id ON public.umkm(owner_id);

-- 5. business_hours (independent 7-day operating schedule per UMKM)
CREATE TABLE IF NOT EXISTS public.business_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  umkm_id uuid NOT NULL REFERENCES public.umkm(id) ON DELETE CASCADE,
  day_of_week text NOT NULL CHECK (
    day_of_week IN (
      'monday',
      'tuesday',
      'wednesday',
      'thursday',
      'friday',
      'saturday',
      'sunday'
    )
  ),
  opening_time time,
  closing_time time,
  is_closed boolean NOT NULL DEFAULT false,
  UNIQUE (umkm_id, day_of_week),
  CONSTRAINT chk_business_hours_valid CHECK (
    (is_closed = true) OR (
      opening_time IS NOT NULL
      AND closing_time IS NOT NULL
      AND opening_time < closing_time
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_business_hours_umkm_id ON public.business_hours(umkm_id);

-- 6. menus
CREATE TABLE IF NOT EXISTS public.menus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  umkm_id uuid NOT NULL REFERENCES public.umkm(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(trim(name)) >= 2),
  description text NOT NULL DEFAULT '',
  price integer NOT NULL CHECK (price >= 0),
  image_url text,
  is_available boolean NOT NULL DEFAULT true,
  is_recommended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_menus_umkm_id ON public.menus(umkm_id);

-- Automatic updated_at maintenance for umkm
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_umkm_updated_at ON public.umkm;
CREATE TRIGGER trg_umkm_updated_at
  BEFORE UPDATE ON public.umkm
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- Automatic profile creation on auth.users signup.
-- Security rule: users may only self-select 'customer' or 'umkm_owner'.
-- 'admin' and 'driver' roles can NEVER be self-assigned during registration.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  requested_role text;
  safe_role text;
  safe_name text;
BEGIN
  requested_role := COALESCE(NEW.raw_user_meta_data ->> 'role', 'customer');
  IF requested_role = 'umkm_owner' THEN
    safe_role := 'umkm_owner';
  ELSE
    safe_role := 'customer';
  END IF;

  safe_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    split_part(COALESCE(NEW.email, 'Pengguna JEKIY'), '@', 1)
  );

  INSERT INTO public.profiles (id, full_name, phone, role)
  VALUES (
    NEW.id,
    safe_name,
    NULLIF(trim(NEW.raw_user_meta_data ->> 'phone'), ''),
    safe_role
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();
