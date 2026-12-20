import { Link } from 'react-router-dom';
import { ArrowRight, MapPin, Users, X } from 'lucide-react';
import type { MapLocationGroup } from './KotagajahMap';
import { UmkmStatusText } from '@/src/components/umkm/UmkmStatusText';
import { UmkmMedia } from '@/src/components/umkm/UmkmMedia';

interface SharedLocationPanelProps {
  group: MapLocationGroup | null;
  onClearSelection: () => void;
}

/**
 * Displays all UMKM sharing the selected physical coordinate without hiding
 * overlapping stalls, each showing its own independent hours and status.
 */
export function SharedLocationPanel({
  group,
  onClearSelection,
}: SharedLocationPanelProps) {
  if (!group) {
    return (
      <div className="flex h-full flex-col justify-center rounded-2xl border border-dashed border-[#DCE5DC] bg-white p-6 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-[#E8F0E8] text-[#245C43]">
          <MapPin className="h-5 w-5" aria-hidden="true" />
        </div>
        <h3 className="mt-3 text-base font-bold text-[#26352C]">
          Pilih Pin Lokasi di Peta
        </h3>
        <p className="mt-1.5 text-sm leading-relaxed text-[#788278]">
          Klik salah satu pin di Peta UMKM untuk melihat detail lokasi. Pin bernomor menandakan lebih dari satu UMKM lokal berbagi titik koordinat yang sama.
        </p>
      </div>
    );
  }

  const isShared = group.items.length > 1;

  return (
    <div className="flex h-full flex-col rounded-2xl border border-[#DCE5DC] bg-white shadow-[0_6px_24px_-8px_rgba(36,92,67,0.12)]">
      <div className="flex items-start justify-between gap-3 border-b border-[#DCE5DC] p-5">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#245C43]">
            {isShared ? (
              <>
                <Users className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Titik Bersama · {group.items.length} UMKM di Lokasi Ini</span>
              </>
            ) : (
              <>
                <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Lokasi Terpilih</span>
              </>
            )}
          </div>
          <h3 className="mt-1 text-base font-bold text-[#26352C] leading-snug">
            {group.location.label}
          </h3>
          <p className="mt-0.5 text-xs text-[#788278]">{group.location.address}</p>
          {group.location.landmarkNote && (
            <p className="mt-2 rounded-lg bg-[#F8F5EC] px-3 py-2 text-xs leading-relaxed text-[#788278]">
              {group.location.landmarkNote}
            </p>
          )}
        </div>

        <button
          type="button"
          onClick={onClearSelection}
          aria-label="Tutup panel lokasi terpilih"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#788278] hover:bg-[#E8F0E8] hover:text-[#245C43] transition-colors cursor-pointer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-5">
        {group.items.map(({ business, status }) => (
          <div
            key={business.id}
            className="group flex gap-3.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5 transition-colors hover:border-[#5B8C68] hover:bg-white"
          >
            <Link
              to={`/umkm/${business.slug}`}
              className="h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-[#DCE5DC]"
            >
              <UmkmMedia
                imageUrl={business.coverImageUrl}
                alt={`Foto ${business.name}`}
                title={business.name}
                variant={business.illustrationVariant}
                className="h-full w-full"
              />
            </Link>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-[11px] text-[#788278]">
                <span className="font-medium text-[#5B8C68]">{business.category}</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{status.todayHours}</span>
              </div>

              <h4 className="mt-0.5 truncate text-sm font-bold text-[#26352C]">
                <Link
                  to={`/umkm/${business.slug}`}
                  className="hover:text-[#245C43] transition-colors"
                >
                  {business.name}
                </Link>
              </h4>

              <UmkmStatusText status={status} className="mt-1" />

              <div className="mt-2">
                <Link
                  to={`/umkm/${business.slug}`}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#245C43] hover:underline underline-offset-4"
                >
                  <span>Lihat detail &amp; menu</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
