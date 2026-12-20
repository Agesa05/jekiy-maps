import { Clock, RotateCcw, Search } from 'lucide-react';
import { POPULAR_CATEGORIES } from '@/src/data/categories';
import { TIME_PREVIEW_PRESETS } from '@/src/hooks/useWibClock';
import type { WibTimeParts } from '@/src/lib/schedule';
import type { UmkmCategory } from '@/src/types';
import { Input } from '@/src/components/ui/input';
import { cn } from '@/src/lib/utils';

interface UmkmFiltersProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  selectedCategory: UmkmCategory | 'Semua';
  onCategoryChange: (category: UmkmCategory | 'Semua') => void;
  onlyOpen: boolean;
  onOnlyOpenChange: (onlyOpen: boolean) => void;
  selectedTimePresetId: string;
  onTimePresetChange: (presetId: string) => void;
  wibTime: WibTimeParts;
  onResetFilters: () => void;
  hasActiveFilters: boolean;
}

export function UmkmFilters({
  searchQuery,
  onSearchChange,
  selectedCategory,
  onCategoryChange,
  onlyOpen,
  onOnlyOpenChange,
  selectedTimePresetId,
  onTimePresetChange,
  wibTime,
  onResetFilters,
  hasActiveFilters,
}: UmkmFiltersProps) {
  return (
    <div className="rounded-2xl border border-[#DCE5DC] bg-white p-4 sm:p-5 shadow-[0_4px_18px_-6px_rgba(36,92,67,0.06)]">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        {/* Search by UMKM name or menu item */}
        <div className="relative flex-1 lg:max-w-md">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#788278]"
            aria-hidden="true"
          />
          <Input
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Cari nama UMKM, lokasi, atau menu (misal: sate, nasi uduk)..."
            aria-label="Cari UMKM atau menu"
            className="pl-10"
          />
        </div>

        {/* Open Now toggle + WIB Time Preview */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onOnlyOpenChange(!onlyOpen)}
            aria-pressed={onlyOpen}
            className={cn(
              'inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer',
              onlyOpen
                ? 'border-[#245C43] bg-[#245C43] text-white'
                : 'border-[#DCE5DC] bg-[#F8F5EC] text-[#26352C] hover:border-[#5B8C68]'
            )}
          >
            <span>Hanya yang Buka</span>
          </button>

          <div className="flex items-center gap-2 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] px-3 h-11">
            <Clock className="h-4 w-4 text-[#245C43] shrink-0" aria-hidden="true" />
            <label htmlFor="wib-time-preset" className="sr-only">
              Pilih acuan jam operasional WIB
            </label>
            <select
              id="wib-time-preset"
              value={selectedTimePresetId}
              onChange={(e) => onTimePresetChange(e.target.value)}
              className="bg-transparent text-xs font-medium text-[#26352C] focus:outline-none cursor-pointer"
            >
              {TIME_PREVIEW_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
            <span className="hidden sm:inline text-xs font-semibold text-[#245C43] tabular-nums border-l border-[#DCE5DC] pl-2">
              {wibTime.dayLabel}, {wibTime.formattedTime} WIB
            </span>
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-[#788278] hover:bg-[#E8F0E8] hover:text-[#245C43] transition-colors whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Category Filter Buttons */}
      <div
        className="mt-4 flex items-center gap-2 overflow-x-auto pb-1"
        role="group"
        aria-label="Filter kategori UMKM"
      >
        <button
          type="button"
          onClick={() => onCategoryChange('Semua')}
          className={cn(
            'rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer',
            selectedCategory === 'Semua'
              ? 'bg-[#245C43] text-white'
              : 'bg-[#E8F0E8]/70 text-[#26352C] hover:bg-[#E8F0E8]'
          )}
        >
          Semua Kategori
        </button>

        {POPULAR_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => onCategoryChange(cat.id)}
            className={cn(
              'rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer',
              selectedCategory === cat.id
                ? 'bg-[#245C43] text-white'
                : 'bg-[#E8F0E8]/70 text-[#26352C] hover:bg-[#E8F0E8]'
            )}
          >
            {cat.label}
          </button>
        ))}
      </div>
    </div>
  );
}
