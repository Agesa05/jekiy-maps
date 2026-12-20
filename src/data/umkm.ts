import type { UmkmBusiness, WeeklySchedule } from '@/src/types';

const dailySchedule = (openTime: string, closeTime: string): WeeklySchedule => ({
  monday: { isOpen: true, openTime, closeTime },
  tuesday: { isOpen: true, openTime, closeTime },
  wednesday: { isOpen: true, openTime, closeTime },
  thursday: { isOpen: true, openTime, closeTime },
  friday: { isOpen: true, openTime, closeTime },
  saturday: { isOpen: true, openTime, closeTime },
  sunday: { isOpen: true, openTime, closeTime },
});

/**
 * ILLUSTRATIVE DEMO DATA ONLY
 * Seluruh data UMKM di bawah ini bersifat ilustratif untuk keperluan pratinjau
 * platform JEKIY di Kecamatan Kotagajah, bukan usaha terdaftar sebenarnya.
 */
export const ALL_UMKM_RECORDS: UmkmBusiness[] = [
  {
    id: 'umkm-sarapan-pagi',
    slug: 'lapak-sarapan-pagi-contoh',
    name: 'Lapak Sarapan Pagi (Contoh)',
    category: 'Sarapan & Nasi',
    shortDescription: 'Nasi uduk gurih, ayam goreng lengkuas, dan orek tempe untuk sarapan warga sekitar Pasar Kotagajah.',
    description:
      'Usaha sarapan pagi ilustratif yang melayani warga dan pekerja di sekitar Simpang Pasar Kotagajah. Menyajikan nasi uduk hangat dengan pilihan lauk rumahan segar setiap pagi sebelum berganti lapak pada siang hari.',
    locationId: 'loc-simpang-pasar',
    weeklySchedule: dailySchedule('06:00', '11:00'),
    contactPlaceholder: '0800-0000-0101 (Kontak Ilustrasi)',
    coverImageUrl: '/src/assets/images/umkm_warung_sarapan_1797523558273.jpg',
    illustrationVariant: 'rice',
    featured: true,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-sp-1',
        name: 'Nasi Uduk Komplit Ayam Lengkuas',
        description: 'Nasi uduk santan gurih dengan ayam goreng lengkuas, orek tempe, telur iris, sambal terasi, dan kerupuk.',
        price: 16000,
        imageUrl: '/src/assets/images/umkm_warung_sarapan_1797523558273.jpg',
        isRecommended: true,
      },
      {
        id: 'menu-sp-2',
        name: 'Nasi Uduk Telur Balado',
        description: 'Porsi sarapan praktis dengan telur bulat bumbu balado, bihun goreng, dan taburan bawang goreng.',
        price: 12000,
        illustrationVariant: 'rice',
      },
      {
        id: 'menu-sp-3',
        name: 'Teh Hangat Manis',
        description: 'Teh melati seduh hangat pendamping sarapan pagi.',
        price: 4000,
        illustrationVariant: 'drink',
      },
    ],
  },
  {
    id: 'umkm-es-segar-siang',
    slug: 'kedai-es-segar-siang-contoh',
    name: 'Kedai Es Segar Siang (Contoh)',
    category: 'Minuman & Kopi',
    shortDescription: 'Es kelapa muda, jus alpukat, dan es campur segar yang menempati lapak siang Simpang Pasar.',
    description:
      'Kedai minuman siang ilustratif yang berbagi lokasi fisik di Simpang Pasar Kotagajah. Mulai beroperasi tepat setelah jam sarapan selesai pada pukul 11:00 WIB hingga sore hari. Libur setiap hari Senin.',
    locationId: 'loc-simpang-pasar',
    weeklySchedule: {
      monday: { isOpen: false },
      tuesday: { isOpen: true, openTime: '11:00', closeTime: '16:30' },
      wednesday: { isOpen: true, openTime: '11:00', closeTime: '16:30' },
      thursday: { isOpen: true, openTime: '11:00', closeTime: '16:30' },
      friday: { isOpen: true, openTime: '13:00', closeTime: '16:30' },
      saturday: { isOpen: true, openTime: '11:00', closeTime: '17:00' },
      sunday: { isOpen: true, openTime: '11:00', closeTime: '17:00' },
    },
    contactPlaceholder: '0800-0000-0102 (Kontak Ilustrasi)',
    illustrationVariant: 'drink',
    featured: false,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-es-1',
        name: 'Es Kelapa Muda Gula Aren',
        description: 'Daging kelapa muda kerok dengan air kelapa asli dan sirup gula aren cair.',
        price: 10000,
        illustrationVariant: 'drink',
        isRecommended: true,
      },
      {
        id: 'menu-es-2',
        name: 'Es Campur Kotagajah',
        description: 'Paduan cincau hitam, kolang-kaling, alpukat, susu kental manis, dan es serut.',
        price: 13000,
        illustrationVariant: 'drink',
      },
      {
        id: 'menu-es-3',
        name: 'Jus Mangga Segar',
        description: 'Jus buah mangga matang pilihan tanpa pemanis buatan.',
        price: 11000,
        illustrationVariant: 'drink',
      },
    ],
  },
  {
    id: 'umkm-martabak-malam',
    slug: 'gerobak-martabak-malam-contoh',
    name: 'Gerobak Martabak Malam (Contoh)',
    category: 'Jajanan & Camilan',
    shortDescription: 'Martabak manis cokelat keju kacang dan martabak telur hangat mulai sore hingga malam.',
    description:
      'Lapak kuliner malam ilustratif yang juga menggunakan titik lokasi Simpang Pasar Kotagajah. Menjadi contoh ketiga yang beroperasi di koordinat sama pada shift malam pukul 17:00 – 22:30 WIB.',
    locationId: 'loc-simpang-pasar',
    weeklySchedule: dailySchedule('17:00', '22:30'),
    contactPlaceholder: '0800-0000-0103 (Kontak Ilustrasi)',
    coverImageUrl: '/src/assets/images/umkm_martabak_malam_1797523561796.jpg',
    illustrationVariant: 'snack',
    featured: true,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-mm-1',
        name: 'Martabak Manis Cokelat Keju Kacang',
        description: 'Adonan bersarang lembut dengan olesan mentega, cokelat leleh, keju parut, dan kacang sangrai.',
        price: 26000,
        imageUrl: '/src/assets/images/umkm_martabak_malam_1797523561796.jpg',
        isRecommended: true,
      },
      {
        id: 'menu-mm-2',
        name: 'Martabak Telur Spesial Isi Daging',
        description: 'Kulit renyah berisi telur bebek, daun bawang, dan daging cincang berbumbu kari.',
        price: 28000,
        illustrationVariant: 'snack',
      },
      {
        id: 'menu-mm-3',
        name: 'Martabak Manis Mini Keju Susu',
        description: 'Ukuran porsi personal dengan taburan keju parut dan susu kental manis.',
        price: 15000,
        illustrationVariant: 'snack',
      },
    ],
  },
  {
    id: 'umkm-kopi-teras',
    slug: 'teras-kopi-camilan-contoh',
    name: 'Teras Kopi & Camilan (Contoh)',
    category: 'Minuman & Kopi',
    shortDescription: 'Es kopi susu gula aren dan pisang goreng keju untuk singgah santai dekat Pertigaan Tugu.',
    description:
      'Kedai kopi sederhana bergaya teras rumah di Pertigaan Tugu Kotagajah. Melayani seduhan kopi lokal Lampung, teh tarik, dan camilan hangat sepanjang hari hingga pukul 21:00 WIB.',
    locationId: 'loc-pertigaan-tugu',
    weeklySchedule: dailySchedule('09:00', '21:00'),
    contactPlaceholder: '0800-0000-0104 (Kontak Ilustrasi)',
    coverImageUrl: '/src/assets/images/umkm_kopi_teras_1797523558913.jpg',
    illustrationVariant: 'drink',
    featured: true,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-tk-1',
        name: 'Es Kopi Susu Gula Aren',
        description: 'Espresso robusta Lampung dipadukan susu segar dan gula aren pilihan.',
        price: 15000,
        imageUrl: '/src/assets/images/umkm_kopi_teras_1797523558913.jpg',
        isRecommended: true,
      },
      {
        id: 'menu-tk-2',
        name: 'Pisang Goreng Keju Karamel',
        description: 'Pisang kepok matang digoreng renyah dengan taburan keju parut dan saus gula aren.',
        price: 12000,
        illustrationVariant: 'snack',
      },
      {
        id: 'menu-tk-3',
        name: 'Kopi Tubruk Robusta Lampung',
        description: 'Seduhan kopi bubuk sangrai medium khas Lampung Tengah tanpa tambahan gula.',
        price: 8000,
        illustrationVariant: 'drink',
      },
    ],
  },
  {
    id: 'umkm-sate-sore',
    slug: 'warung-sate-sore-contoh',
    name: 'Warung Sate Sore (Contoh)',
    category: 'Makanan Berat',
    shortDescription: 'Sate ayam bumbu kacang kental dan lontong hangat di halaman Pertigaan Tugu Kotagajah.',
    description:
      'Lapak sate ayam bakar arang ilustratif yang berbagi koordinat di Pertigaan Tugu Kotagajah bersama Teras Kopi. Mulai menyalakan panggangan pada sore hari pukul 16:00 hingga 22:00 WIB.',
    locationId: 'loc-pertigaan-tugu',
    weeklySchedule: dailySchedule('16:00', '22:00'),
    contactPlaceholder: '0800-0000-0105 (Kontak Ilustrasi)',
    coverImageUrl: '/src/assets/images/umkm_sate_ayam_1797523558867.jpg',
    illustrationVariant: 'grill',
    featured: true,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-ss-1',
        name: 'Sate Ayam Bumbu Kacang (10 Tusuk)',
        description: 'Daging dada dan paha ayam bakar arang disiram bumbu kacang halus, bawang merah iris, dan jeruk limau.',
        price: 22000,
        imageUrl: '/src/assets/images/umkm_sate_ayam_1797523558867.jpg',
        isRecommended: true,
      },
      {
        id: 'menu-ss-2',
        name: 'Paket Sate Ayam + Lontong',
        description: '10 tusuk sate ayam lengkap dengan potongan lontong daun pisang dan sambal kecap.',
        price: 25000,
        illustrationVariant: 'grill',
      },
      {
        id: 'menu-ss-3',
        name: 'Soto Ayam Kuah Bening',
        description: 'Soto ayam hangat dengan suwiran daging, soun, kol, dan perasan jeruk nipis.',
        price: 15000,
        illustrationVariant: 'noodle',
      },
    ],
  },
  {
    id: 'umkm-bakso-kuah',
    slug: 'kedai-bakso-kuah-contoh',
    name: 'Kedai Bakso Kuah (Contoh)',
    category: 'Bakso & Mie',
    shortDescription: 'Bakso urat kuah kaldu sapi bening, tahu bakso, dan mie ayam pangsit dekat Lapangan Purworejo.',
    description:
      'Kedai bakso dan mie ayam keluarga di koridor Purworejo, Kecamatan Kotagajah. Cocok untuk makan siang maupun makan malam ringan bersama kuah kaldu sapi gurih dan sambal rawit segar.',
    locationId: 'loc-lapangan-purworejo',
    weeklySchedule: {
      ...dailySchedule('10:00', '20:30'),
      friday: { isOpen: true, openTime: '13:00', closeTime: '20:30' },
    },
    contactPlaceholder: '0800-0000-0106 (Kontak Ilustrasi)',
    coverImageUrl: '/src/assets/images/umkm_bakso_malang_1797523558738.jpg',
    illustrationVariant: 'noodle',
    featured: true,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-bk-1',
        name: 'Bakso Komplit Urat & Tahu',
        description: '1 bakso urat besar, 3 bakso halus, tahu goreng, mie kuning, sawi hijau, dan bawang goreng.',
        price: 18000,
        imageUrl: '/src/assets/images/umkm_bakso_malang_1797523558738.jpg',
        isRecommended: true,
      },
      {
        id: 'menu-bk-2',
        name: 'Mie Ayam Jamur Pangsit Rebus',
        description: 'Mie kenyal dengan tumisan ayam kecap manis gurih, sawi, dan 2 pangsit rebus.',
        price: 15000,
        illustrationVariant: 'noodle',
      },
      {
        id: 'menu-bk-3',
        name: 'Es Teh Jeruk Nipis',
        description: 'Perpaduan teh manis dingin dengan perasan jeruk nipis segar.',
        price: 6000,
        illustrationVariant: 'drink',
      },
    ],
  },
  {
    id: 'umkm-kue-basah',
    slug: 'aneka-kue-basah-pagi-contoh',
    name: 'Aneka Kue Basah Pagi (Contoh)',
    category: 'Jajanan & Camilan',
    shortDescription: 'Kue klepon, risoles mayo, lemper ayam, dan jajanan pasar harian untuk hantaran pagi.',
    description:
      'Lapak jajanan pasar tradisional ilustratif di Kampung Sritejokencono. Buka setiap Senin sampai Sabtu pukul 05:30 – 10:30 WIB, menyediakan kue basah buatan pagi hari.',
    locationId: 'loc-balai-sritejo',
    weeklySchedule: {
      monday: { isOpen: true, openTime: '05:30', closeTime: '10:30' },
      tuesday: { isOpen: true, openTime: '05:30', closeTime: '10:30' },
      wednesday: { isOpen: true, openTime: '05:30', closeTime: '10:30' },
      thursday: { isOpen: true, openTime: '05:30', closeTime: '10:30' },
      friday: { isOpen: true, openTime: '05:30', closeTime: '10:30' },
      saturday: { isOpen: true, openTime: '05:30', closeTime: '11:00' },
      sunday: { isOpen: false },
    },
    contactPlaceholder: '0800-0000-0107 (Kontak Ilustrasi)',
    illustrationVariant: 'snack',
    featured: false,
    moderationStatus: 'approved',
    isIllustrative: true,
    menu: [
      {
        id: 'menu-kb-1',
        name: 'Paket Jajanan Pasar Campur (Isi 6)',
        description: 'Pilihan lemper ayam, risoles sayur, kue lapis, dan klepon gula merah dalam satu kotak.',
        price: 15000,
        illustrationVariant: 'snack',
        isRecommended: true,
      },
      {
        id: 'menu-kb-2',
        name: 'Risoles Ragout Ayam (3 Pcs)',
        description: 'Kulit dadar lembut dilapisi tepung panir renyah dengan isian ragout ayam dan wortel.',
        price: 9000,
        illustrationVariant: 'snack',
      },
      {
        id: 'menu-kb-3',
        name: 'Klepon Gula Merah (1 Mika)',
        description: 'Bola ketan pandan isi gula merah cair dengan balutan kelapa parut kukus.',
        price: 7000,
        illustrationVariant: 'snack',
      },
    ],
  },
  {
    id: 'umkm-pending-hidden',
    slug: 'usaha-menunggu-moderasi',
    name: 'Usaha Menunggu Moderasi (Contoh Internal)',
    category: 'Makanan Berat',
    shortDescription: 'Contoh entri belum disetujui admin sehingga tidak tampil di peta publik.',
    description: 'Record ini memastikan aturan bisnis #4 terpenuhi: hanya UMKM berstatus approved yang muncul di publik.',
    locationId: 'loc-pending-demo',
    weeklySchedule: dailySchedule('08:00', '17:00'),
    contactPlaceholder: '0800-0000-0199',
    moderationStatus: 'pending',
    isIllustrative: true,
    menu: [],
  },
];

/**
 * Enforces Critical Business Rule #4:
 * Public discovery views only return businesses with moderationStatus === 'approved'.
 */
export function getApprovedUmkmList(): UmkmBusiness[] {
  return ALL_UMKM_RECORDS.filter((item) => item.moderationStatus === 'approved');
}

export function getFeaturedUmkmList(): UmkmBusiness[] {
  return getApprovedUmkmList().filter((item) => item.featured);
}

export function getUmkmBySlug(slug: string): UmkmBusiness | undefined {
  return getApprovedUmkmList().find((item) => item.slug === slug);
}
