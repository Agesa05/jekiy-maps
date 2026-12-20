import { requireSupabaseClient } from '@/src/lib/supabase';
import { DAY_ORDER } from '@/src/lib/schedule';
import {
  sanitizeImageUrl,
  slugifyBusinessName,
  validateCoordinates,
  validatePhone,
} from '@/src/lib/validation';
import type {
  BusinessHourRow,
  BusinessLocation,
  CategoryRow,
  DayOfWeek,
  LocationRow,
  MenuItem,
  UmkmBusiness,
  UmkmCategory,
  UmkmJoinedRow,
  UmkmWithLocation,
  WeeklySchedule,
} from '@/src/types';
import { uploadScopedImage } from './storageService';

const VALID_CATEGORIES = new Set<UmkmCategory>([
  'Sarapan & Nasi',
  'Bakso & Mie',
  'Makanan Berat',
  'Jajanan & Camilan',
  'Minuman & Kopi',
]);

function normalizeCategoryName(name?: string | null): UmkmCategory {
  if (name && VALID_CATEGORIES.has(name as UmkmCategory)) {
    return name as UmkmCategory;
  }
  return 'Makanan Berat';
}

function normalizeTimeHHmm(dbTime?: string | null): string | undefined {
  if (!dbTime) return undefined;
  return dbTime.slice(0, 5); // "08:00:00" -> "08:00"
}

export function mapBusinessHoursToWeeklySchedule(
  rows: BusinessHourRow[] | null | undefined
): WeeklySchedule {
  const byDay = new Map<DayOfWeek, BusinessHourRow>();
  for (const row of rows ?? []) {
    byDay.set(row.day_of_week, row);
  }

  const schedule = {} as WeeklySchedule;
  for (const day of DAY_ORDER) {
    const row = byDay.get(day);
    if (!row || row.is_closed) {
      schedule[day] = { isOpen: false };
    } else {
      schedule[day] = {
        isOpen: true,
        openTime: normalizeTimeHHmm(row.opening_time) ?? '08:00',
        closeTime: normalizeTimeHHmm(row.closing_time) ?? '17:00',
      };
    }
  }
  return schedule;
}

export function mapLocationRow(row: LocationRow): BusinessLocation {
  return {
    id: row.id,
    label: row.name,
    address: row.address,
    village: row.village || '',
    district: row.district || 'Area Layanan JEKIY',
    regency: '',
    province: '',
    latitude: row.latitude,
    longitude: row.longitude,
    landmarkNote: row.landmark_note ?? undefined,
  };
}

export function mapJoinedUmkmRow(
  row: UmkmJoinedRow,
  onlyAvailableMenus: boolean = true
): UmkmWithLocation | null {
  if (!row.location) return null;

  const location = mapLocationRow(row.location);
  const categoryName = normalizeCategoryName(row.category?.name);
  const weeklySchedule = mapBusinessHoursToWeeklySchedule(row.business_hours);

  const menu: MenuItem[] = (row.menus ?? [])
    .filter((m) => (onlyAvailableMenus ? m.is_available : true))
    .map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      price: m.price,
      imageUrl: sanitizeImageUrl(m.image_url),
      isRecommended: m.is_recommended,
    }));

  const contactParts = [row.whatsapp_number, row.phone].filter(Boolean);

  const business: UmkmBusiness = {
    id: row.id,
    slug: row.slug,
    name: row.business_name,
    category: categoryName,
    shortDescription:
      row.short_description?.trim() ||
      (row.description.length > 130
        ? `${row.description.slice(0, 127)}...`
        : row.description),
    description: row.description,
    locationId: row.location_id,
    weeklySchedule,
    contactPlaceholder:
      contactParts.length > 0 ? contactParts.join(' · ') : 'Kontak belum dicantumkan',
    coverImageUrl: sanitizeImageUrl(row.image_url),
    menu,
    featured: row.featured,
    moderationStatus: row.status,
    isIllustrative: false,
  };

  return { business, location };
}

const UMKM_SELECT_QUERY = `
  id,
  owner_id,
  location_id,
  category_id,
  business_name,
  slug,
  short_description,
  description,
  phone,
  whatsapp_number,
  image_url,
  featured,
  status,
  created_at,
  updated_at,
  location:locations (
    id,
    name,
    address,
    village,
    district,
    landmark_note,
    latitude,
    longitude,
    created_at
  ),
  category:categories (
    id,
    name,
    slug,
    icon,
    created_at
  ),
  business_hours (
    id,
    umkm_id,
    day_of_week,
    opening_time,
    closing_time,
    is_closed
  ),
  menus (
    id,
    umkm_id,
    name,
    description,
    price,
    image_url,
    is_available,
    is_recommended,
    created_at
  )
`;

export async function fetchCategories(): Promise<CategoryRow[]> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('categories')
    .select('id, name, slug, icon, created_at')
    .order('name', { ascending: true });

  if (error) {
    throw new Error(`Gagal memuat kategori: ${error.message}`);
  }
  return (data ?? []) as CategoryRow[];
}

export async function fetchLocations(): Promise<LocationRow[]> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('locations')
    .select('id, name, address, village, district, landmark_note, latitude, longitude, created_at')
    .order('name', { ascending: true });

  if (error) {
    throw new Error(`Gagal memuat data lokasi: ${error.message}`);
  }
  return (data ?? []) as LocationRow[];
}

export async function createLocation(input: {
  name: string;
  address: string;
  village: string;
  district?: string;
  landmarkNote?: string;
  latitude: number;
  longitude: number;
}): Promise<LocationRow> {
  if (input.name.trim().length < 2) {
    throw new Error('Nama titik lokasi minimal 2 karakter.');
  }
  if (input.address.trim().length < 5) {
    throw new Error('Alamat lokasi minimal 5 karakter.');
  }
  const coordError = validateCoordinates(input.latitude, input.longitude);
  if (coordError) throw new Error(coordError);

  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('locations')
    .insert({
      name: input.name.trim(),
      address: input.address.trim(),
      village: input.village.trim() || 'Area Layanan',
      district: input.district?.trim() || 'Area Layanan JEKIY',
      landmark_note: input.landmarkNote?.trim() || null,
      latitude: input.latitude,
      longitude: input.longitude,
    })
    .select('id, name, address, village, district, landmark_note, latitude, longitude, created_at')
    .single();

  if (error) {
    throw new Error(`Gagal menyimpan titik lokasi: ${error.message}`);
  }
  return data as LocationRow;
}

export async function fetchPublicApprovedUmkm(): Promise<UmkmWithLocation[]> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('umkm')
    .select(UMKM_SELECT_QUERY)
    .eq('status', 'approved')
    .order('featured', { ascending: false })
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`Gagal memuat daftar UMKM: ${error.message}`);
  }

  const rows = (data ?? []) as unknown as UmkmJoinedRow[];
  return rows
    .map((row) => mapJoinedUmkmRow(row, true))
    .filter((item): item is UmkmWithLocation => item !== null);
}

export async function fetchPublicUmkmBySlug(
  slug: string
): Promise<UmkmWithLocation | null> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('umkm')
    .select(UMKM_SELECT_QUERY)
    .eq('slug', slug)
    .eq('status', 'approved')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal memuat detail UMKM: ${error.message}`);
  }

  if (!data) return null;
  return mapJoinedUmkmRow(data as unknown as UmkmJoinedRow, true);
}

export async function fetchOwnerUmkmList(ownerId: string): Promise<UmkmJoinedRow[]> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('umkm')
    .select(UMKM_SELECT_QUERY)
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`Gagal memuat UMKM milik Anda: ${error.message}`);
  }

  return (data ?? []) as unknown as UmkmJoinedRow[];
}

export interface UpsertUmkmInput {
  businessName: string;
  categoryId: string;
  locationId: string;
  shortDescription?: string;
  description: string;
  phone?: string;
  whatsappNumber?: string;
  imageUrl?: string | null;
}

export async function createUmkmWithSchedule(
  ownerId: string,
  input: UpsertUmkmInput,
  schedule: WeeklySchedule
): Promise<UmkmJoinedRow> {
  if (input.businessName.trim().length < 3) {
    throw new Error('Nama usaha minimal 3 karakter.');
  }
  if (input.description.trim().length < 10) {
    throw new Error('Deskripsi usaha minimal 10 karakter.');
  }
  if (input.phone) {
    const err = validatePhone(input.phone);
    if (err) throw new Error(err);
  }
  if (input.whatsappNumber) {
    const err = validatePhone(input.whatsappNumber);
    if (err) throw new Error(err);
  }

  const client = requireSupabaseClient();
  const baseSlug = slugifyBusinessName(input.businessName);
  const uniqueSuffix = Math.random().toString(36).slice(2, 6);
  const slug = `${baseSlug}-${uniqueSuffix}`;

  const { data: createdUmkm, error: insertError } = await client
    .from('umkm')
    .insert({
      owner_id: ownerId,
      location_id: input.locationId,
      category_id: input.categoryId,
      business_name: input.businessName.trim(),
      slug,
      short_description: input.shortDescription?.trim() || null,
      description: input.description.trim(),
      phone: input.phone?.trim() || null,
      whatsapp_number: input.whatsappNumber?.trim() || null,
      image_url: sanitizeImageUrl(input.imageUrl) ?? null,
      status: 'pending',
    })
    .select('id')
    .single();

  if (insertError) {
    throw new Error(`Gagal mendaftarkan UMKM: ${insertError.message}`);
  }

  await upsertBusinessHours(createdUmkm.id, schedule);

  const { data: fullRow, error: fetchError } = await client
    .from('umkm')
    .select(UMKM_SELECT_QUERY)
    .eq('id', createdUmkm.id)
    .single();

  if (fetchError) {
    throw new Error(`UMKM dibuat tetapi gagal memuat ulang data: ${fetchError.message}`);
  }

  return fullRow as unknown as UmkmJoinedRow;
}

export async function updateOwnerUmkm(
  umkmId: string,
  ownerId: string,
  input: UpsertUmkmInput
): Promise<void> {
  if (input.businessName.trim().length < 3) {
    throw new Error('Nama usaha minimal 3 karakter.');
  }
  if (input.description.trim().length < 10) {
    throw new Error('Deskripsi usaha minimal 10 karakter.');
  }

  const client = requireSupabaseClient();
  const { error } = await client
    .from('umkm')
    .update({
      location_id: input.locationId,
      category_id: input.categoryId,
      business_name: input.businessName.trim(),
      short_description: input.shortDescription?.trim() || null,
      description: input.description.trim(),
      phone: input.phone?.trim() || null,
      whatsapp_number: input.whatsappNumber?.trim() || null,
      ...(input.imageUrl !== undefined
        ? { image_url: sanitizeImageUrl(input.imageUrl) ?? null }
        : {}),
    })
    .eq('id', umkmId)
    .eq('owner_id', ownerId);

  if (error) {
    throw new Error(`Gagal memperbarui data UMKM: ${error.message}`);
  }
}

export async function upsertBusinessHours(
  umkmId: string,
  schedule: WeeklySchedule
): Promise<void> {
  const client = requireSupabaseClient();
  const rows = DAY_ORDER.map((day) => {
    const entry = schedule[day];
    if (!entry?.isOpen) {
      return {
        umkm_id: umkmId,
        day_of_week: day,
        opening_time: null,
        closing_time: null,
        is_closed: true,
      };
    }

    const openTime = entry.openTime ?? '08:00';
    const closeTime = entry.closeTime ?? '17:00';
    if (openTime >= closeTime) {
      throw new Error(`Jam buka (${openTime}) harus lebih awal dari jam tutup (${closeTime}).`);
    }

    return {
      umkm_id: umkmId,
      day_of_week: day,
      opening_time: `${openTime}:00`,
      closing_time: `${closeTime}:00`,
      is_closed: false,
    };
  });

  const { error } = await client
    .from('business_hours')
    .upsert(rows, { onConflict: 'umkm_id,day_of_week' });

  if (error) {
    throw new Error(`Gagal menyimpan jadwal operasional: ${error.message}`);
  }
}

export async function uploadUmkmCoverImage(userId: string, file: File): Promise<string> {
  return uploadScopedImage('umkm-images', userId, file);
}
