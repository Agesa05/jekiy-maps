-- ============================================================================
-- JEKIY Stage 2 — Migration 004: Initial Kotagajah Reference Seed
-- Seeds categories and shared/fixed Kotagajah locations.
-- ============================================================================

INSERT INTO public.categories (name, slug, icon)
VALUES
  ('Sarapan & Nasi', 'sarapan-nasi', 'utensils'),
  ('Bakso & Mie', 'bakso-mie', 'soup'),
  ('Makanan Berat', 'makanan-berat', 'flame'),
  ('Jajanan & Camilan', 'jajanan-camilan', 'cookie'),
  ('Minuman & Kopi', 'minuman-kopi', 'coffee')
ON CONFLICT (slug) DO UPDATE
SET
  name = EXCLUDED.name,
  icon = EXCLUDED.icon;

-- Seed initial Kotagajah physical locations (idempotent by name + coordinates)
INSERT INTO public.locations (id, name, address, village, district, landmark_note, latitude, longitude)
VALUES
  (
    '11111111-1111-4111-8111-111111111101',
    'Simpang Pasar Kotagajah (Titik Bersama)',
    'Jl. Jenderal Sudirman No. 14, Kampung Kotagajah',
    'Kotagajah',
    'Kecamatan Kotagajah',
    'Area halaman ruko dekat pertigaan Pasar Kotagajah — dapat ditempati bergantian oleh pelaku usaha pagi, siang, dan malam.',
    -4.9875,
    105.3375
  ),
  (
    '11111111-1111-4111-8111-111111111102',
    'Pertigaan Tugu Kotagajah (Titik Bersama)',
    'Jl. Raya Kotagajah Barat Km. 1, Kampung Kotagajah',
    'Kotagajah',
    'Kecamatan Kotagajah',
    'Sudut teras ruko barat tugu — mendukung lebih dari satu UMKM dengan jadwal berbeda.',
    -4.9852,
    105.3348
  ),
  (
    '11111111-1111-4111-8111-111111111103',
    'Dekat Lapangan Purworejo',
    'Jl. Ahmad Yani No. 28, Kampung Purworejo',
    'Purworejo',
    'Kecamatan Kotagajah',
    'Sebelah timur lapangan kecamatan, mudah dijangkau dari jalan utama.',
    -4.9896,
    105.3398
  ),
  (
    '11111111-1111-4111-8111-111111111104',
    'Koridor Balai Kampung Sritejokencono',
    'Jl. Raya Sritejokencono No. 7, Kampung Sritejokencono',
    'Sritejokencono',
    'Kecamatan Kotagajah',
    'Seberang balai kampung Sritejokencono.',
    -4.9838,
    105.3415
  )
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- TRUSTED ADMIN PROMOTION (Run manually in Supabase SQL Editor as postgres/admin)
-- Never expose admin promotion via client registration!
-- Replace 'admin@jekiy.example' with the verified user's email after signup:
--
-- UPDATE public.profiles
-- SET role = 'admin'
-- WHERE id = (
--   SELECT id FROM auth.users WHERE email = 'admin@jekiy.example'
-- );
-- ============================================================================
