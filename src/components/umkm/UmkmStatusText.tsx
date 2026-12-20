import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import type { OperatingStatusResult } from '@/src/types';
import { cn } from '@/src/lib/utils';

interface UmkmStatusTextProps {
  status: OperatingStatusResult;
  showDetail?: boolean;
  className?: string;
}

/**
 * Explicitly distinguishes Open, Not-Yet-Open, and Closed states using both
 * semantic color and clear icon + text (never color alone, no pulsing dots).
 */
export function UmkmStatusText({
  status,
  showDetail = true,
  className,
}: UmkmStatusTextProps) {
  const Icon =
    status.state === 'open'
      ? CheckCircle2
      : status.state === 'not_yet_open'
        ? Clock
        : XCircle;

  const colorClass =
    status.state === 'open'
      ? 'text-[#245C43]'
      : status.state === 'not_yet_open'
        ? 'text-[#8F5B00]'
        : 'text-[#788278]';

  return (
    <div className={cn('flex items-center gap-1.5 text-xs font-medium', colorClass, className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="whitespace-nowrap">{status.label}</span>
      {showDetail && (
        <>
          <span aria-hidden="true" className="text-[#788278]/60">
            ·
          </span>
          <span className="text-[#788278] font-normal truncate">{status.detail}</span>
        </>
      )}
    </div>
  );
}
