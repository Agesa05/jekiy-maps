import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, Info, RefreshCw, SearchX, Users } from 'lucide-react';
import { POPULAR_CATEGORIES } from '@/src/data/categories';
import { TIME_PREVIEW_PRESETS, useWibClock } from '@/src/hooks/useWibClock';
import { usePublicUmkm } from '@/src/hooks/usePublicUmkm';
import { useUmkmFilter } from '@/src/hooks/useUmkmFilter';
import { KotagajahMap } from '@/src/components/map/KotagajahMap';
import { SharedLocationPanel } from '@/src/components/map/SharedLocationPanel';
import { UmkmFilters } from '@/src/components/umkm/UmkmFilters';
import { UmkmCard } from '@/src/components/umkm/UmkmCard';
import { Button } from '@/src/components/ui/button';
import type { UmkmCategory } from '@/src/types';

const VALID_CATEGORIES = new Set<string>(POPULAR_CATEGORIES.map((c) => c.id));

export function ExplorePage() {
  const [searchParams, setSearchParams] = useSearchParams();

  const initialQuery = searchParams.get('q') ?? '';
  const initialCategoryParam = searchParams.get('kategori') ?? 'Semua';
  const initialCategory: UmkmCategory | 'Semua' = VALID_CATEGORIES.has(initialCategoryParam)
    ? (initialCategoryParam as UmkmCategory)
    : 'Semua';
  const initialLocationParam = searchParams.get('lokasi');

  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [selectedCategory, setSelectedCategory] = useState<UmkmCategory | 'Semua'>(
    initialCategory
  );
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [selectedTimePresetId, setSelectedTimePresetId] = useState<string>('realtime');
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(
    initialLocationParam
  );

  useEffect(() => {
    const q = searchParams.get('q') ?? '';
    const cat = searchParams.get('kategori') ?? 'Semua';
    const loc = searchParams.get('lokasi');
    setSearchQuery(q);
    setSelectedCategory(
      VALID_CATEGORIES.has(cat) ? (cat as UmkmCategory) : 'Semua'
    );
    if (loc) {
      setSelectedLocationId(loc);
    }
  }, [searchParams]);

  const activePreset =
    TIME_PREVIEW_PRESETS.find((p) => p.id === selectedTimePresetId) ??
    TIME_PREVIEW_PRESETS[0];

  const wibTime = useWibClock(activePreset.overrideHHmm);

  const {
    items,
    loading,
    error,
    source,
    isSupabaseConfigured,
    useDemoOverride,
    setUseDemoOverride,
    reload,
  } = usePublicUmkm();

  const { allApprovedCount, filteredItems, locationGroups } = useUmkmFilter({
    items,
    searchQuery,
    selectedCategory,
    onlyOpen,
    wibTime,
  });

  const selectedLocationGroup = useMemo(() => {
    if (!selectedLocationId) return null;
    return locationGroups.find((g) => g.location.id === selectedLocationId) ?? null;
  }, [locationGroups, selectedLocationId]);

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    selectedCategory !== 'Semua' ||
    onlyOpen ||
    selectedTimePresetId !== 'realtime';

  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedCategory('Semua');
    setOnlyOpen(false);
    setSelectedTimePresetId('realtime');
    setSelectedLocationId(null);
    setSearchParams({});
  };

  const handleFocusLocationFromCard = (locationId: string) => {
    setSelectedLocationId(locationId);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const sharedLocationCount = locationGroups.filter((g) => g.items.length > 1).length;

  const activeAreaSubtitle = (() => {
    const districts = Array.from(
      new Set(items.map((entry) => entry.location.district?.trim()).filter(Boolean))
    );
    if (districts.length === 1) return `Area Layanan JEKIY · ${districts[0]}`;
    if (districts.length > 1) return `Area Layanan JEKIY · ${districts.length} Wilayah`;
    return 'Area Layanan JEKIY · Direktori UMKM Lokal';
  })();

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      {/* Page Header */}
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold text-[#5B8C68]">
            {activeAreaSubtitle}
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
            Jelajahi UMKM di Sekitarmu
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-[#788278]">
            Klik pin di Peta UMKM untuk melihat nama usaha, jam operasional hari ini, dan daftar UMKM lokal pada titik lokasi bersama.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-[#788278] tabular-nums">
          <span className="font-semibold text-[#26352C]">
            {filteredItems.length} dari {allApprovedCount}
          </span>
          <span>UMKM ditampilkan</span>
          {sharedLocationCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-[#245C43] font-medium">
                <Users className="h-3.5 w-3.5" aria-hidden="true" />
                {sharedLocationCount} titik bersama
              </span>
            </>
          )}
        </div>
      </div>

      {/* Data Source Notice (Separated Demo vs Live Production) */}
      {source === 'demo' ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE5DC] bg-white px-4 py-3 text-xs text-[#788278]">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
            <p className="leading-relaxed">
              <strong className="font-semibold text-[#26352C]">Mode Data Ilustratif:</strong>{' '}
              {isSupabaseConfigured
                ? 'Anda sedang melihat contoh data demo terpisah dari data produksi Supabase.'
                : 'Koneksi Supabase belum diatur pada environment, sehingga peta menampilkan data contoh ilustratif.'}
            </p>
          </div>
          {isSupabaseConfigured && useDemoOverride && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setUseDemoOverride(false)}
            >
              Kembali ke Data Produksi
            </Button>
          )}
        </div>
      ) : null}

      {/* Search & Filter Toolbar */}
      <div className="mt-5">
        <UmkmFilters
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
          onlyOpen={onlyOpen}
          onOnlyOpenChange={setOnlyOpen}
          selectedTimePresetId={selectedTimePresetId}
          onTimePresetChange={setSelectedTimePresetId}
          wibTime={wibTime}
          onResetFilters={handleResetFilters}
          hasActiveFilters={hasActiveFilters}
        />
      </div>

      {/* Loading or Error Banner for Live Supabase Query */}
      {loading && (
        <div className="mt-5 rounded-xl border border-[#DCE5DC] bg-white px-4 py-3 text-xs font-medium text-[#245C43]">
          Memuat data UMKM terverifikasi dan jadwal operasional dari Supabase...
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE5DC] bg-white px-4 py-3 text-xs text-[#8F5B00]"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {error.includes('schema cache') || error.includes('Could not find the table')
                ? 'Koneksi Supabase aktif, namun tabel belum dibuat. Jalankan file migrasi SQL 001–004 di Supabase SQL Editor.'
                : error}
            </span>
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setUseDemoOverride(true)}
            >
              Lihat Data Ilustrasi
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={reload}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Coba Lagi</span>
            </Button>
          </div>
        </div>
      )}

      {/* Interactive Map + Selected / Shared Location Side Panel */}
      <div className="mt-6 grid gap-6 lg:grid-cols-12 lg:items-stretch">
        <div className="lg:col-span-8">
          <KotagajahMap
            locationGroups={locationGroups}
            selectedLocationId={selectedLocationId}
            onSelectLocation={setSelectedLocationId}
          />
        </div>

        <div className="lg:col-span-4">
          <SharedLocationPanel
            group={selectedLocationGroup}
            onClearSelection={() => setSelectedLocationId(null)}
          />
        </div>
      </div>

      {/* Filtered UMKM Card List */}
      <section className="mt-10" aria-labelledby="daftar-umkm-heading">
        <div className="flex items-center justify-between gap-4 border-b border-[#DCE5DC] pb-3">
          <h2
            id="daftar-umkm-heading"
            className="font-display text-xl font-bold text-[#26352C]"
          >
            Daftar UMKM Sesuai Pencarian
          </h2>
          <span className="text-xs font-medium text-[#788278] tabular-nums">
            {filteredItems.length} usaha ditemukan
          </span>
        </div>

        {loading ? (
          <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="h-80 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white"
              />
            ))}
          </div>
        ) : allApprovedCount === 0 && source === 'supabase' ? (
          <div className="mt-6 flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#DCE5DC] bg-white px-6 py-14 text-center">
            <h3 className="text-base font-bold text-[#26352C]">
              Belum ada UMKM yang disetujui di basis data produksi
            </h3>
            <p className="mt-1.5 max-w-md text-sm text-[#788278]">
              Setelah admin menyetujui pengajuan UMKM di basis data Supabase, usaha tersebut akan langsung tampil pada peta ini.
            </p>
            <Button
              type="button"
              variant="outline"
              className="mt-5"
              onClick={() => setUseDemoOverride(true)}
            >
              Lihat Contoh Data Ilustratif
            </Button>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="mt-6 flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#DCE5DC] bg-white px-6 py-14 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F0E8] text-[#245C43]">
              <SearchX className="h-6 w-6" aria-hidden="true" />
            </div>
            <h3 className="mt-4 text-base font-bold text-[#26352C]">
              Tidak ada UMKM yang cocok dengan filter saat ini
            </h3>
            <p className="mt-1.5 max-w-md text-sm text-[#788278]">
              Coba ubah kata kunci pencarian, pilih semua kategori, atau matikan filter &ldquo;Hanya yang Buka&rdquo; untuk melihat seluruh Mitra UMKM JEKIY.
            </p>
            <Button onClick={handleResetFilters} variant="outline" className="mt-5">
              Tampilkan Semua UMKM
            </Button>
          </div>
        ) : (
          <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => (
              <UmkmCard
                key={item.business.id}
                item={item}
                isHighlighted={item.location.id === selectedLocationId}
                onFocusMapLocation={handleFocusLocationFromCard}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
