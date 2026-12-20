import { DAY_LABELS_ID, DAY_ORDER } from '@/src/lib/schedule';
import type { DayOfWeek, WeeklySchedule } from '@/src/types';
import { cn } from '@/src/lib/utils';

interface WeeklyScheduleListProps {
  schedule: WeeklySchedule;
  todayKey: DayOfWeek;
}

export function WeeklyScheduleList({ schedule, todayKey }: WeeklyScheduleListProps) {
  return (
    <dl className="divide-y divide-[#DCE5DC] text-sm">
      {DAY_ORDER.map((dayKey) => {
        const entry = schedule[dayKey];
        const isToday = dayKey === todayKey;

        return (
          <div
            key={dayKey}
            className={cn(
              'flex items-center justify-between gap-4 py-2.5 px-2.5 rounded-lg transition-colors',
              isToday && 'bg-[#E8F0E8]/60 font-semibold text-[#245C43]'
            )}
          >
            <dt className="flex items-center gap-2">
              <span>{DAY_LABELS_ID[dayKey]}</span>
              {isToday && (
                <span className="text-[11px] font-semibold text-[#5B8C68]">
                  (Hari ini)
                </span>
              )}
            </dt>
            <dd className="tabular-nums text-right">
              {entry.isOpen && entry.openTime && entry.closeTime ? (
                <span>
                  {entry.openTime} – {entry.closeTime} WIB
                </span>
              ) : (
                <span className="text-[#788278] font-normal">Tutup</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
