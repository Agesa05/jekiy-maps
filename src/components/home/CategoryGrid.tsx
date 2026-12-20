import { Link } from 'react-router-dom';
import { Coffee, Cookie, Flame, Soup, Utensils } from 'lucide-react';
import { POPULAR_CATEGORIES } from '@/src/data/categories';
import type { UmkmCategory } from '@/src/types';

const CATEGORY_ICONS: Record<UmkmCategory, typeof Utensils> = {
  'Sarapan & Nasi': Utensils,
  'Bakso & Mie': Soup,
  'Makanan Berat': Flame,
  'Jajanan & Camilan': Cookie,
  'Minuman & Kopi': Coffee,
};

export function CategoryGrid() {
  return (
    <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:py-14">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#26352C] sm:text-3xl">
            Kategori Kuliner Populer
          </h2>
          <p className="mt-1 text-sm text-[#788278]">
            Pilih kategori untuk langsung menyaring daftar UMKM lokal di Peta UMKM.
          </p>
        </div>
        <Link
          to="/jelajah"
          className="text-sm font-semibold text-[#245C43] hover:underline underline-offset-4 whitespace-nowrap"
        >
          Lihat semua kategori
        </Link>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {POPULAR_CATEGORIES.map((category) => {
          const Icon = CATEGORY_ICONS[category.id];
          return (
            <Link
              key={category.id}
              to={`/jelajah?kategori=${encodeURIComponent(category.id)}`}
              className="group flex flex-col justify-between rounded-2xl border border-[#DCE5DC] bg-white p-5 transition-all duration-150 hover:-translate-y-0.5 hover:border-[#5B8C68] hover:shadow-[0_10px_22px_-8px_rgba(36,92,67,0.14)]"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E8F0E8] text-[#245C43] group-hover:bg-[#245C43] group-hover:text-white transition-colors">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="mt-4">
                <h3 className="text-sm font-bold text-[#26352C] group-hover:text-[#245C43] transition-colors">
                  {category.label}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-[#788278]">
                  {category.shortNote}
                </p>
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
