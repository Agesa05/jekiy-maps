import { useState } from 'react';
import { Coffee, Cookie, Flame, Soup, Utensils } from 'lucide-react';
import { cn } from '@/src/lib/utils';

interface UmkmMediaProps {
  imageUrl?: string;
  alt: string;
  title: string;
  variant?: 'drink' | 'snack' | 'rice' | 'noodle' | 'grill';
  className?: string;
}

function VariantArtwork({
  variant = 'rice',
  title,
}: {
  variant?: 'drink' | 'snack' | 'rice' | 'noodle' | 'grill';
  title: string;
}) {
  const Icon =
    variant === 'drink'
      ? Coffee
      : variant === 'snack'
        ? Cookie
        : variant === 'noodle'
          ? Soup
          : variant === 'grill'
            ? Flame
            : Utensils;

  const palette =
    variant === 'drink'
      ? 'from-[#E8F0E8] via-[#F2F6F0] to-[#DCE8DC] text-[#245C43]'
      : variant === 'snack'
        ? 'from-[#F5EFE0] via-[#F8F5EC] to-[#E8F0E8] text-[#245C43]'
        : 'from-[#E8F0E8] via-[#F8F5EC] to-[#E2ECE2] text-[#245C43]';

  return (
    <div
      className={cn(
        'flex h-full w-full flex-col items-center justify-center gap-2.5 bg-gradient-to-br p-5 text-center select-none',
        palette
      )}
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/90 border border-[#DCE5DC] shadow-xs">
        <Icon className="h-6 w-6 text-[#245C43]" aria-hidden="true" />
      </div>
      <span className="max-w-[180px] text-xs font-medium text-[#5B8C68] line-clamp-2">
        {title}
      </span>
    </div>
  );
}

/**
 * Resilient media component enforcing Zero-Broken-Image Policy:
 * displays authentic generated photography when present and falls back cleanly
 * to a styled botanical culinary illustration on missing/errored assets.
 */
export function UmkmMedia({
  imageUrl,
  alt,
  title,
  variant = 'rice',
  className,
}: UmkmMediaProps) {
  const [hasError, setHasError] = useState(false);

  if (!imageUrl || hasError) {
    return (
      <div className={cn('overflow-hidden bg-[#E8F0E8]', className)}>
        <VariantArtwork variant={variant} title={title} />
      </div>
    );
  }

  return (
    <div className={cn('overflow-hidden bg-[#E8F0E8]', className)}>
      <img
        src={imageUrl}
        alt={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setHasError(true)}
        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
      />
    </div>
  );
}
