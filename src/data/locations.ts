import type { BusinessLocation } from '@/src/types';

export const KOTAGAJAH_CENTER: [number, number] = [-4.9872, 105.3378];
export const KOTAGAJAH_DEFAULT_ZOOM = 15;

export const BUSINESS_LOCATIONS: BusinessLocation[] = [
  {
    id: 'loc-simpang-pasar',
    label: 'Simpang Pasar Kotagajah (Titik Bersama)',
    address: 'Jl. Jenderal Sudirman No. 14, Kampung Kotagajah',
    village: 'Kotagajah',
    district: 'Kecamatan Kotagajah',
    regency: 'Kabupaten Lampung Tengah',
    province: 'Lampung',
    latitude: -4.9875,
    longitude: 105.3375,
    landmarkNote: 'Area halaman ruko dekat pertigaan Pasar Kotagajah — ditempati bergantian oleh pelaku usaha pagi, siang, dan malam.',
  },
  {
    id: 'loc-pertigaan-tugu',
    label: 'Pertigaan Tugu Kotagajah (Titik Bersama)',
    address: 'Jl. Raya Kotagajah Barat Km. 1, Kampung Kotagajah',
    village: 'Kotagajah',
    district: 'Kecamatan Kotagajah',
    regency: 'Kabupaten Lampung Tengah',
    province: 'Lampung',
    latitude: -4.9852,
    longitude: 105.3348,
    landmarkNote: 'Sudut teras ruko barat tugu — berbagi titik koordinat antara kedai kopi harian dan lapak sate sore.',
  },
  {
    id: 'loc-lapangan-purworejo',
    label: 'Dekat Lapangan Purworejo',
    address: 'Jl. Ahmad Yani No. 28, Kampung Purworejo',
    village: 'Purworejo',
    district: 'Kecamatan Kotagajah',
    regency: 'Kabupaten Lampung Tengah',
    province: 'Lampung',
    latitude: -4.9896,
    longitude: 105.3398,
    landmarkNote: 'Sebelah timur lapangan kecamatan, mudah dijangkau dari jalan utama.',
  },
  {
    id: 'loc-balai-sritejo',
    label: 'Koridor Balai Kampung Sritejokencono',
    address: 'Jl. Raya Sritejokencono No. 7, Kampung Sritejokencono',
    village: 'Sritejokencono',
    district: 'Kecamatan Kotagajah',
    regency: 'Kabupaten Lampung Tengah',
    province: 'Lampung',
    latitude: -4.9838,
    longitude: 105.3415,
    landmarkNote: 'Seberang balai kampung, buka khusus pagi hari.',
  },
  {
    id: 'loc-pending-demo',
    label: 'Jl. Pemuda Kotagajah (Antrean Moderasi)',
    address: 'Jl. Pemuda No. 9, Kampung Kotagajah Timur',
    village: 'Kotagajah Timur',
    district: 'Kecamatan Kotagajah',
    regency: 'Kabupaten Lampung Tengah',
    province: 'Lampung',
    latitude: -4.9908,
    longitude: 105.3352,
    landmarkNote: 'Contoh lokasi yang menunggu persetujuan moderasi.',
  },
];

export const LOCATION_BY_ID: Record<string, BusinessLocation> = Object.fromEntries(
  BUSINESS_LOCATIONS.map((loc) => [loc.id, loc])
);
