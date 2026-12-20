import type {
  DayOfWeek,
  OperatingStatusResult,
  WeeklySchedule,
} from '@/src/types';

export const DAY_ORDER: DayOfWeek[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

export const DAY_LABELS_ID: Record<DayOfWeek, string> = {
  monday: 'Senin',
  tuesday: 'Selasa',
  wednesday: 'Rabu',
  thursday: 'Kamis',
  friday: 'Jumat',
  saturday: 'Sabtu',
  sunday: 'Minggu',
};

const JS_DAY_TO_KEY: Record<number, DayOfWeek> = {
  0: 'sunday',
  1: 'monday',
  2: 'tuesday',
  3: 'wednesday',
  4: 'thursday',
  5: 'friday',
  6: 'saturday',
};

export interface WibTimeParts {
  dayKey: DayOfWeek;
  dayLabel: string;
  minutesSinceMidnight: number;
  formattedTime: string;
}

/**
 * Converts a Date (or optional simulated HH:mm string) into Asia/Jakarta (WIB)
 * time parts for Kotagajah, Lampung Tengah.
 */
export function getWibTimeParts(
  date: Date = new Date(),
  overrideTimeHHmm?: string | null
): WibTimeParts {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '08';
  const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '00';

  const weekdayMap: Record<string, DayOfWeek> = {
    Sun: 'sunday',
    Mon: 'monday',
    Tue: 'tuesday',
    Wed: 'wednesday',
    Thu: 'thursday',
    Fri: 'friday',
    Sat: 'saturday',
  };

  const dayKey = weekdayMap[weekdayStr] ?? JS_DAY_TO_KEY[date.getDay()];

  if (overrideTimeHHmm && /^\d{2}:\d{2}$/.test(overrideTimeHHmm)) {
    const [oh, om] = overrideTimeHHmm.split(':').map(Number);
    return {
      dayKey,
      dayLabel: DAY_LABELS_ID[dayKey],
      minutesSinceMidnight: oh * 60 + om,
      formattedTime: overrideTimeHHmm,
    };
  }

  const normalizedHour = Number(hourStr) === 24 ? 0 : Number(hourStr);
  const minutes = Number(minuteStr);

  return {
    dayKey,
    dayLabel: DAY_LABELS_ID[dayKey],
    minutesSinceMidnight: normalizedHour * 60 + minutes,
    formattedTime: `${String(normalizedHour).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
  };
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function findNextOpenDay(
  schedule: WeeklySchedule,
  currentDayKey: DayOfWeek
): { dayLabel: string; openTime: string } | null {
  const currentIndex = DAY_ORDER.indexOf(currentDayKey);
  for (let offset = 1; offset <= 7; offset++) {
    const nextKey = DAY_ORDER[(currentIndex + offset) % 7];
    const nextSchedule = schedule[nextKey];
    if (nextSchedule.isOpen && nextSchedule.openTime) {
      return {
        dayLabel: offset === 1 ? 'besok' : DAY_LABELS_ID[nextKey],
        openTime: nextSchedule.openTime,
      };
    }
  }
  return null;
}

/**
 * Evaluates independent weekly operating schedule into three distinct UI states:
 * - 'open' (Sedang Buka)
 * - 'not_yet_open' (Belum Buka — scheduled to open later today)
 * - 'closed' (Tutup — closed for the day or past closing hours)
 */
export function getOperatingStatus(
  schedule: WeeklySchedule,
  wibTime: WibTimeParts
): OperatingStatusResult {
  const todaySchedule = schedule[wibTime.dayKey];

  if (!todaySchedule.isOpen || !todaySchedule.openTime || !todaySchedule.closeTime) {
    const next = findNextOpenDay(schedule, wibTime.dayKey);
    return {
      state: 'closed',
      label: 'Tutup Hari Ini',
      detail: next ? `Buka ${next.dayLabel} ${next.openTime} WIB` : 'Jadwal belum tersedia',
      todayHours: 'Libur',
    };
  }

  const openMinutes = parseMinutes(todaySchedule.openTime);
  const closeMinutes = parseMinutes(todaySchedule.closeTime);
  const todayHours = `${todaySchedule.openTime} – ${todaySchedule.closeTime} WIB`;

  if (wibTime.minutesSinceMidnight < openMinutes) {
    return {
      state: 'not_yet_open',
      label: 'Belum Buka',
      detail: `Buka pukul ${todaySchedule.openTime} WIB`,
      todayHours,
    };
  }

  if (wibTime.minutesSinceMidnight >= openMinutes && wibTime.minutesSinceMidnight < closeMinutes) {
    return {
      state: 'open',
      label: 'Buka Sekarang',
      detail: `Tutup pukul ${todaySchedule.closeTime} WIB`,
      todayHours,
    };
  }

  const next = findNextOpenDay(schedule, wibTime.dayKey);
  return {
    state: 'closed',
    label: 'Tutup',
    detail: next ? `Buka ${next.dayLabel} ${next.openTime} WIB` : 'Tutup untuk hari ini',
    todayHours,
  };
}
