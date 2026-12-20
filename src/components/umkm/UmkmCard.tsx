import { Link } from 'react-router-dom';
import { ArrowRight, MapPin, Users } from 'lucide-react';
import { Card } from '@/src/components/ui/card';
import { UmkmMedia } from './UmkmMedia';
import { UmkmStatusText } from './UmkmStatusText';
import type { EnrichedUmkm } from '@/src/hooks/useUmkmFilter';
import { cn } from '@/src/lib/utils';

interface UmkmCardProps {
  item: EnrichedUmkm;
  isHighlighted?: boolean;
  onFocusMapLocation?: (locationId: string) => void;
}

export function UmkmCard({
  item,
  isHighlighted = false,
  onFocusMapLocation,
}: UmkmCardProps) {
  const { business, location, status, sharedCountAtLocation } = item;

  return (
    <Card
      className={cn(
        'group flex h-full flex-col overflow-hidden transition-all duration-200 hover:-translate-y-0.5 hover:shadow-[0_12px_26px_-8px_rgba(36,92,67,0.14)]',
        isHighlighted && 'ring-2 ring-[#245C43] border-[#245C43]'
      )}
    >
      <Link to={`/umkm/${business.slug}`} className="block aspect-[4/3] w-full overflow-hidden">
        <UmkmMedia
          imageUrl={business.coverImageUrl}
          alt={`Foto ${business.name}`}
          title={business.name}
          variant={business.illustrationVariant}
          className="h-full w-full"
        />
      </Link>

      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-center gap-2 text-xs text-[#788278]">
          <span className="font-medium text-[#5B8C68]">{business.category}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate">{location.village}</span>
        </div>

        <h3 className="mt-1.5 text-base font-bold leading-snug text-[#26352C] group-hover:text-[#245C43] transition-colors">
          <Link to={`/umkm/${business.slug}`} className="focus-visible:outline-none focus-visible:underline">
            {business.name}
          </Link>
        </h3>

        <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-[#788278]">
          {business.shortDescription}
        </p>

        <div className="mt-4 space-y-2 border-t border-[#DCE5DC] pt-3.5">
          <UmkmStatusText status={status} />

          <div className="flex items-center justify-between gap-2 text-xs text-[#788278]">
            <span className="flex items-center gap-1.5 truncate">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#5B8C68]" aria-hidden="true" />
              <span className="truncate">{location.label}</span>
            </span>
            {sharedCountAtLocation > 1 && (
              <span
                title="Titik lokasi ini digunakan bergantian oleh beberapa UMKM"
                className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[#245C43] tabular-nums"
              >
                <Users className="h-3 w-3" aria-hidden="true" />
                {sharedCountAtLocation} usaha
              </span>
            )}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between gap-3 pt-1">
          <Link
            to={`/umkm/${business.slug}`}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#245C43] hover:text-[#1D4B36] transition-colors whitespace-nowrap"
          >
            <span>Lihat Menu &amp; Jadwal</span>
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
          </Link>

          {onFocusMapLocation && (
            <button
              type="button"
              onClick={() => onFocusMapLocation(location.id)}
              className="text-xs font-medium text-[#788278] hover:text-[#245C43] underline underline-offset-4 transition-colors whitespace-nowrap cursor-pointer"
            >
              Tunjukkan di peta
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}
