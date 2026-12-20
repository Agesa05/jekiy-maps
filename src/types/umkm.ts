export type DayOfWeek =
  | 'monday'
  | 'tuesday'
  | 'wednesday'
  | 'thursday'
  | 'friday'
  | 'saturday'
  | 'sunday';

export interface DaySchedule {
  isOpen: boolean;
  openTime?: string; // "HH:mm" in WIB (24-hour format)
  closeTime?: string; // "HH:mm" in WIB (24-hour format)
}

export type WeeklySchedule = Record<DayOfWeek, DaySchedule>;

export type OperatingState = 'open' | 'not_yet_open' | 'closed';

export interface OperatingStatusResult {
  state: OperatingState;
  label: string;
  detail: string;
  todayHours: string;
}

export type UmkmCategory =
  | 'Sarapan & Nasi'
  | 'Bakso & Mie'
  | 'Makanan Berat'
  | 'Jajanan & Camilan'
  | 'Minuman & Kopi';

export type ModerationStatus = 'pending' | 'approved' | 'rejected';

/**
 * Physical selling location separated from UMKM business records so multiple
 * UMKM can legally share a single coordinate without marker collision.
 */
export interface BusinessLocation {
  id: string;
  label: string;
  address: string;
  village: string;
  district: string;
  regency: string;
  province: string;
  latitude: number;
  longitude: number;
  landmarkNote?: string;
}

export interface MenuItem {
  id: string;
  name: string;
  description: string;
  price: number;
  imageUrl?: string;
  illustrationVariant?: 'drink' | 'snack' | 'rice' | 'noodle' | 'grill';
  isRecommended?: boolean;
}

export interface UmkmBusiness {
  id: string;
  slug: string;
  name: string;
  category: UmkmCategory;
  shortDescription: string;
  description: string;
  /** Enforces Critical Business Rule #1: each UMKM has exactly one fixed selling location */
  locationId: string;
  /** Enforces Critical Business Rule #3: independent weekly operating schedule */
  weeklySchedule: WeeklySchedule;
  contactPlaceholder: string;
  coverImageUrl?: string;
  illustrationVariant?: 'drink' | 'snack' | 'rice' | 'noodle' | 'grill';
  menu: MenuItem[];
  featured?: boolean;
  /** Enforces Critical Business Rule #4: public surfaces display approved businesses only */
  moderationStatus: ModerationStatus;
  /** Enforces Critical Business Rule #7: clearly marks illustrative demo records */
  isIllustrative: boolean;
}

export interface UmkmWithLocation {
  business: UmkmBusiness;
  location: BusinessLocation;
}

export interface LocationGroup {
  location: BusinessLocation;
  businesses: UmkmBusiness[];
}
