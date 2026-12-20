import { Link, useParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Info,
  MapPin,
  Phone,
  RefreshCw,
  ShoppingBag,
  Store,
  Users,
} from 'lucide-react';
import { getOperatingStatus } from '@/src/lib/schedule';
import { useWibClock } from '@/src/hooks/useWibClock';
import { usePublicUmkmDetail } from '@/src/hooks/usePublicUmkm';
import { KotagajahMap } from '@/src/components/map/KotagajahMap';
import { UmkmMedia } from '@/src/components/umkm/UmkmMedia';
import { UmkmStatusText } from '@/src/components/umkm/UmkmStatusText';
import { WeeklyScheduleList } from '@/src/components/umkm/WeeklyScheduleList';
import { MenuItemCard } from '@/src/components/umkm/MenuItemCard';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';

export function UmkmDetailPage() {
  const { slug } = useParams<{ slug: string }>();

  const wibTime = useWibClock();
  const { item, coLocated, loading, error, reload } = usePublicUmkmDetail(slug);

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <div className="h-6 w-48 animate-pulse rounded bg-[#DCE5DC]" />
        <div className="mt-6 grid gap-8 lg:grid-cols-12">
          <div className="h-96 animate-pulse rounded-2xl bg-white lg:col-span-7" />
          <div className="h-96 animate-pulse rounded-2xl bg-white lg:col-span-5" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-16 text-center sm:px-6">
        <AlertCircle className="mx-auto h-9 w-9 text-[#8F5B00]" aria-hidden="true" />
        <h1 className="mt-3 font-display text-xl font-bold text-[#26352C]">
          Gagal Memuat Profil UMKM
        </h1>
        <p className="mt-1.5 text-sm text-[#788278]">{error}</p>
        <div className="mt-5 flex justify-center gap-3">
          <Button onClick={reload}>
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>Coba Lagi</span>
          </Button>
          <Button asChild variant="outline">
            <Link to="/jelajah">Kembali ke Peta</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E8F0E8] text-[#245C43]">
          <Store className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="mt-4 font-display text-2xl font-bold text-[#26352C]">
          UMKM Tidak Ditemukan
        </h1>
        <p className="mt-2 text-sm text-[#788278]">
          Halaman usaha yang Anda cari tidak tersedia atau belum disetujui untuk tampil di peta publik.
        </p>
        <div className="mt-6 flex justify-center gap-3">
          <Button asChild>
            <Link to="/jelajah">Kembali ke Peta UMKM</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/">Ke Beranda</Link>
          </Button>
        </div>
      </div>
    );
  }

  const { business, location } = item;
  const status = getOperatingStatus(business.weeklySchedule, wibTime);

  const coLocatedWithStatus = coLocated.map((coloc) => ({
    business: coloc.business,
    status: getOperatingStatus(coloc.business.weeklySchedule, wibTime),
  }));

  const mapGroups = [
    {
      location,
      items: [
        {
          business,
          location,
          status,
          sharedCountAtLocation: coLocated.length + 1,
        },
        ...coLocated.map((coloc) => ({
          business: coloc.business,
          location,
          status: getOperatingStatus(coloc.business.weeklySchedule, wibTime),
          sharedCountAtLocation: coLocated.length + 1,
        })),
      ],
    },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/jelajah"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#245C43] hover:underline underline-offset-4"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Peta &amp; Daftar UMKM</span>
        </Link>

        <span className="text-xs text-[#788278] tabular-nums">
          Acuan waktu: {wibTime.dayLabel}, {wibTime.formattedTime} WIB
        </span>
      </div>

      {business.isIllustrative && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#DCE5DC] bg-white px-4 py-3 text-xs text-[#788278]">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
          <p className="leading-relaxed">
            <strong className="font-semibold text-[#26352C]">Profil Ilustratif:</strong> Halaman ini menampilkan contoh usaha lokal untuk pratinjau platform JEKIY dan bukan usaha terdaftar sebenarnya.
          </p>
        </div>
      )}

      <div className="mt-6 grid gap-8 lg:grid-cols-12 lg:items-start">
        <div className="space-y-8 lg:col-span-7">
          <div className="overflow-hidden rounded-2xl border border-[#DCE5DC] bg-white shadow-[0_6px_24px_-8px_rgba(36,92,67,0.12)]">
            <div className="aspect-[16/10] w-full overflow-hidden">
              <UmkmMedia
                imageUrl={business.coverImageUrl}
                alt={`Foto ${business.name}`}
                title={business.name}
                variant={business.illustrationVariant}
                className="h-full w-full"
              />
            </div>

            <div className="p-6">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#788278]">
                <span className="font-semibold text-[#5B8C68]">{business.category}</span>
                <span aria-hidden="true">·</span>
                <span>{location.district}</span>
              </div>

              <h1 className="mt-2 font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
                {business.name}
              </h1>

              <div className="mt-3">
                <UmkmStatusText status={status} className="text-sm" />
              </div>

              <p className="mt-4 text-sm leading-relaxed text-[#26352C]/90">
                {business.description}
              </p>

              <div className="mt-6 flex flex-col gap-2.5 border-t border-[#DCE5DC] pt-5 sm:flex-row sm:items-center sm:justify-between">
                <Button asChild size="lg" className="w-full sm:w-auto">
                  <Link to={`/pesan?umkm=${encodeURIComponent(business.slug)}`}>
                    <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                    <span>Hitung Ongkir &amp; Pesan via Admin</span>
                  </Link>
                </Button>
                <span className="text-xs text-[#788278]">
                  Rute jalan dihitung otomatis sebelum konfirmasi WhatsApp Admin
                </span>
              </div>
            </div>
          </div>

          <section aria-labelledby="daftar-menu-heading">
            <div className="flex items-baseline justify-between gap-4 border-b border-[#DCE5DC] pb-3">
              <h2
                id="daftar-menu-heading"
                className="font-display text-xl font-bold text-[#26352C]"
              >
                Daftar Menu &amp; Harga
              </h2>
              <span className="text-xs text-[#788278] tabular-nums">
                {business.menu.length} item tersedia
              </span>
            </div>

            {business.menu.length === 0 ? (
              <p className="mt-4 text-sm text-[#788278]">
                Daftar menu belum ditambahkan untuk usaha ini.
              </p>
            ) : (
              <div className="mt-5 grid gap-4">
                {business.menu.map((menuItem) => (
                  <MenuItemCard key={menuItem.id} item={menuItem} />
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="space-y-6 lg:col-span-5">
          <Card className="overflow-hidden">
            <div className="p-5">
              <h2 className="font-display text-base font-bold text-[#26352C]">
                Lokasi Jualan Tetap
              </h2>
              <div className="mt-3 space-y-2 text-sm text-[#788278]">
                <p className="flex items-start gap-2 font-medium text-[#26352C]">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
                  <span>{location.label}</span>
                </p>
                <p className="pl-6 text-xs leading-relaxed">
                  {[location.address, location.district, location.regency, location.province]
                    .filter(Boolean)
                    .join(', ')}
                </p>
                <p className="flex items-center gap-2 pl-6 text-xs">
                  <Phone className="h-3.5 w-3.5 shrink-0 text-[#5B8C68]" aria-hidden="true" />
                  <span>{business.contactPlaceholder}</span>
                </p>
              </div>
            </div>

            <div className="px-5 pb-5">
              <KotagajahMap
                locationGroups={mapGroups}
                selectedLocationId={location.id}
                onSelectLocation={() => {}}
                heightClassName="h-[220px]"
                interactivePopups={false}
              />
              <div className="mt-3">
                <Link
                  to={`/jelajah?lokasi=${encodeURIComponent(location.id)}`}
                  className="text-xs font-semibold text-[#245C43] hover:underline underline-offset-4"
                >
                  Buka titik ini di peta penuh →
                </Link>
              </div>
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center justify-between gap-2 border-b border-[#DCE5DC] pb-3">
              <h2 className="font-display text-base font-bold text-[#26352C]">
                Jadwal Buka Mingguan
              </h2>
              <span className="text-xs text-[#788278]">WIB</span>
            </div>
            <div className="mt-3">
              <WeeklyScheduleList
                schedule={business.weeklySchedule}
                todayKey={wibTime.dayKey}
              />
            </div>
          </Card>

          {coLocatedWithStatus.length > 0 && (
            <Card className="p-5">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#245C43]">
                <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Usaha Lain di Koordinat yang Sama</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
                Titik lokasi ini juga digunakan oleh UMKM berikut pada jam operasional berbeda:
              </p>
              <ul className="mt-3 space-y-2.5">
                {coLocatedWithStatus.map(({ business: other, status: otherStatus }) => (
                  <li
                    key={other.id}
                    className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/70 p-3"
                  >
                    <Link
                      to={`/umkm/${other.slug}`}
                      className="text-sm font-bold text-[#26352C] hover:text-[#245C43] transition-colors"
                    >
                      {other.name}
                    </Link>
                    <p className="mt-0.5 text-xs text-[#788278]">
                      {other.category} · {otherStatus.todayHours}
                    </p>
                    <UmkmStatusText status={otherStatus} className="mt-1" />
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>

    </div>
  );
}
