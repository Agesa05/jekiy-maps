import { useEffect, useState } from 'react';
import { getWibTimeParts, type WibTimeParts } from '@/src/lib/schedule';

export interface TimePreset {
  id: string;
  label: string;
  overrideHHmm: string | null;
}

export const TIME_PREVIEW_PRESETS: TimePreset[] = [
  { id: 'realtime', label: 'Waktu Saat Ini (WIB)', overrideHHmm: null },
  { id: 'morning', label: 'Simulasi Pagi · 08:00 WIB', overrideHHmm: '08:00' },
  { id: 'noon', label: 'Simulasi Siang · 13:00 WIB', overrideHHmm: '13:00' },
  { id: 'evening', label: 'Simulasi Malam · 19:30 WIB', overrideHHmm: '19:30' },
];

export function useWibClock(overrideHHmm: string | null = null): WibTimeParts {
  const [now, setNow] = useState<Date>(() => new Date());

  useEffect(() => {
    if (overrideHHmm) return;
    const interval = window.setInterval(() => {
      setNow(new Date());
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [overrideHHmm]);

  return getWibTimeParts(now, overrideHHmm);
}
