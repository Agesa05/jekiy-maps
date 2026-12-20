import { Link } from 'react-router-dom';
import { AlertCircle, ArrowRight, Info, RefreshCw } from 'lucide-react';
import { usePublicUmkm } from '@/src/hooks/usePublicUmkm';
import { useUmkmFilter } from '@/src/hooks/useUmkmFilter';
import { useWibClock } from '@/src/hooks/useWibClock';
import { UmkmCard } from '@/src/components/umkm/UmkmCard';
import { Button } from '@/src/components/ui/button';

export function FeaturedUmkmSection() {
  const wibTime = useWibClock();
  const { items, loading, error, source, reload } = usePublicUmkm();

  const { filteredItems } = useUmkmFilter({
    items,
    searchQuery: '',
    selectedCategory: 'Semua',
    onlyOpen: false,
    wibTime,
  });

  const featuredList = filteredItems.filter((item) => item.business.featured);
  const displayItems = (featuredList.length > 0 ? featuredList : filteredItems).slice(0, 6);

  return (
    <section className="border-y border-[#DCE5DC] bg-white">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:py-16">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-[#26352C] sm:text-3xl">
              Mitra UMKM JEKIY Pilihan
            </h2>
            <p className="mt-1.5 max-w-2xl text-sm text-[#788278]">
              Daftar usaha lokal terverifikasi dengan jam buka masing-masing. Beberapa usaha berbagi titik koordinat yang sama dengan waktu jual berbeda.
            </p>
          </div>
          <Button asChild variant="outline" size="sm">
            <Link to="/jelajah">
              <span>Lihat Semua di Peta</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </div>

        {source === 'demo' && (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] px-4 py-3 text-xs text-[#788278]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
            <p className="leading-relaxed">
              <strong className="font-semibold text-[#26352C]">Data Ilustratif (Mode Pratinjau):</strong> Menampilkan contoh simulasi terpisah karena koneksi proyek Supabase belum diatur di environment.
            </p>
          </div>
        )}

        {loading ? (
          <div className="mt-7 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-80 animate-pulse rounded-2xl border border-[#DCE5DC] bg-[#F8F5EC]/70"
              />
            ))}
          </div>
        ) : error ? (
          <div className="mt-7 flex flex-col items-center justify-center rounded-2xl border border-[#DCE5DC] bg-[#F8F5EC] px-6 py-10 text-center">
            <AlertCircle className="h-7 w-7 text-[#8F5B00]" aria-hidden="true" />
            <p className="mt-2 text-sm font-semibold text-[#26352C]">{error}</p>
            <Button onClick={reload} variant="outline" size="sm" className="mt-4">
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Coba Muat Ulang</span>
            </Button>
          </div>
        ) : displayItems.length === 0 ? (
          <div className="mt-7 rounded-2xl border border-dashed border-[#DCE5DC] bg-[#F8F5EC]/50 px-6 py-12 text-center">
            <p className="text-sm font-semibold text-[#26352C]">
              Belum ada UMKM yang disetujui di basis data produksi.
            </p>
            <p className="mt-1 text-xs text-[#788278]">
              Pemilik usaha dapat mendaftarkan UMKM melalui akun mereka untuk ditinjau admin.
            </p>
          </div>
        ) : (
          <div className="mt-7 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {displayItems.map((item) => (
              <UmkmCard key={item.business.id} item={item} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
