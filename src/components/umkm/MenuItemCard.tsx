import { Card } from '@/src/components/ui/card';
import { UmkmMedia } from './UmkmMedia';
import { formatRupiah } from '@/src/lib/utils';
import type { MenuItem } from '@/src/types';

interface MenuItemCardProps {
  item: MenuItem;
}

export function MenuItemCard({ item }: MenuItemCardProps) {
  return (
    <Card className="group flex flex-col overflow-hidden sm:flex-row">
      <div className="aspect-[4/3] w-full shrink-0 overflow-hidden sm:aspect-square sm:w-32">
        <UmkmMedia
          imageUrl={item.imageUrl}
          alt={item.name}
          title={item.name}
          variant={item.illustrationVariant}
          className="h-full w-full"
        />
      </div>

      <div className="flex flex-1 flex-col justify-between p-4">
        <div>
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-sm font-bold text-[#26352C] leading-snug">
              {item.name}
            </h3>
            {item.isRecommended && (
              <span className="shrink-0 text-[11px] font-semibold text-[#245C43]">
                Favorit
              </span>
            )}
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
            {item.description}
          </p>
        </div>

        <p className="mt-3 text-sm font-bold text-[#245C43] tabular-nums">
          {formatRupiah(item.price)}
        </p>
      </div>
    </Card>
  );
}
