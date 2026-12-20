-- ============================================================================
-- JEKIY Stage 2 — Migration 003: Supabase Storage Buckets & Policies
-- Buckets: umkm-images, menu-images, profile-images
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  (
    'umkm-images',
    'umkm-images',
    true,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'menu-images',
    'menu-images',
    true,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'profile-images',
    'profile-images',
    true,
    5242880,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  )
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Public read access for displaying UMKM photos, menu photos, and profile avatars
DROP POLICY IF EXISTS "public_read_jekiy_images" ON storage.objects;
CREATE POLICY "public_read_jekiy_images"
  ON storage.objects
  FOR SELECT
  USING (bucket_id IN ('umkm-images', 'menu-images', 'profile-images'));

-- Authenticated users can upload/update/delete ONLY inside their own folder: <uid>/filename
DROP POLICY IF EXISTS "profile_images_user_write" ON storage.objects;
CREATE POLICY "profile_images_user_write"
  ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'profile-images'
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "profile_images_user_update" ON storage.objects;
CREATE POLICY "profile_images_user_update"
  ON storage.objects
  FOR UPDATE
  USING (
    bucket_id = 'profile-images'
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
  WITH CHECK (
    bucket_id = 'profile-images'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "profile_images_user_delete" ON storage.objects;
CREATE POLICY "profile_images_user_delete"
  ON storage.objects
  FOR DELETE
  USING (
    bucket_id = 'profile-images'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- Only umkm_owner or admin can upload/update/delete inside their folder in umkm-images & menu-images
DROP POLICY IF EXISTS "business_images_owner_insert" ON storage.objects;
CREATE POLICY "business_images_owner_insert"
  ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id IN ('umkm-images', 'menu-images')
    AND auth.role() = 'authenticated'
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('umkm_owner', 'admin')
    )
  );

DROP POLICY IF EXISTS "business_images_owner_update" ON storage.objects;
CREATE POLICY "business_images_owner_update"
  ON storage.objects
  FOR UPDATE
  USING (
    bucket_id IN ('umkm-images', 'menu-images')
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('umkm_owner', 'admin')
    )
  )
  WITH CHECK (
    bucket_id IN ('umkm-images', 'menu-images')
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS "business_images_owner_delete" ON storage.objects;
CREATE POLICY "business_images_owner_delete"
  ON storage.objects
  FOR DELETE
  USING (
    bucket_id IN ('umkm-images', 'menu-images')
    AND (
      (storage.foldername(name))[1] = auth.uid()::text
      OR public.is_admin()
    )
  );
