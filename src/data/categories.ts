import type { UmkmCategory } from '@/src/types';

export interface CategoryInfo {
  id: UmkmCategory;
  label: string;
  shortNote: string;
}

export const POPULAR_CATEGORIES: CategoryInfo[] = [
  {
    id: 'Sarapan & Nasi',
    label: 'Sarapan & Nasi',
    shortNote: 'Nasi uduk, lontong, lauk rumahan pagi',
  },
  {
    id: 'Bakso & Mie',
    label: 'Bakso & Mie',
    shortNote: 'Bakso kuah hangat dan mie ayam',
  },
  {
    id: 'Makanan Berat',
    label: 'Makanan Berat',
    shortNote: 'Sate, lalapan, dan menu makan malam',
  },
  {
    id: 'Jajanan & Camilan',
    label: 'Jajanan & Camilan',
    shortNote: 'Martabak manis, kue basah, gorengan',
  },
  {
    id: 'Minuman & Kopi',
    label: 'Minuman & Kopi',
    shortNote: 'Kopi gula aren, es buah, minuman segar',
  },
];
