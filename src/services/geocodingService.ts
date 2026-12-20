import type { LocationRow } from '@/src/types';

export interface ReverseGeocodeResult {
  address: string;
  village: string;
  road: string | null;
  displayName: string;
}

export interface PlaceSearchResult {
  id: string;
  title: string;
  subtitle: string;
  displayName: string;
  latitude: number;
  longitude: number;
  village: string;
  road: string | null;
}

export interface NearbyLocationMatch {
  location: LocationRow;
  distanceMeters: number;
}

interface NominatimAddress {
  amenity?: string;
  shop?: string;
  road?: string;
  house_number?: string;
  neighbourhood?: string;
  hamlet?: string;
  village?: string;
  suburb?: string;
  town?: string;
  city_district?: string;
  city?: string;
  county?: string;
  state?: string;
}

interface NominatimResponseItem {
  place_id?: number;
  display_name?: string;
  lat?: string;
  lon?: string;
  name?: string;
  address?: NominatimAddress;
}

const NOMINATIM_BASE_URL = 'https://nominatim.openstreetmap.org';
// Real Kecamatan Kota Gajah (Lampung Tengah) center verified via OpenStreetMap Nominatim (Pasar Kota Gajah)
export const PICKER_KOTAGAJAH_CENTER: [number, number] = [-4.97866, 105.32367];
export const PICKER_KOTAGAJAH_ZOOM = 15;
// Bounded bias box around Kecamatan Kota Gajah, Kabupaten Lampung Tengah
const KOTAGAJAH_VIEWBOX = '105.24,-4.91,105.37,-5.02';
// Respect Nominatim usage policy: max 1 request per second
const MIN_REQUEST_INTERVAL_MS = 1100;
const REQUEST_TIMEOUT_MS = 8000;

let lastNominatimCallMs = 0;
let queueChain: Promise<void> = Promise.resolve();

const reverseCache = new Map<string, ReverseGeocodeResult>();
const searchCache = new Map<string, PlaceSearchResult[]>();

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Permintaan dibatalkan.', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Permintaan dibatalkan.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Serializes Nominatim requests so client calls stay at <= 1 req/second.
 */
async function scheduleNominatimRequest<T>(
  task: (signal: AbortSignal) => Promise<T>,
  externalSignal?: AbortSignal
): Promise<T> {
  let release!: () => void;
  const previous = queueChain;
  queueChain = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;

  try {
    if (externalSignal?.aborted) {
      throw new DOMException('Permintaan dibatalkan.', 'AbortError');
    }

    const waitMs = Math.max(0, lastNominatimCallMs + MIN_REQUEST_INTERVAL_MS - Date.now());
    if (waitMs > 0) {
      await sleep(waitMs, externalSignal);
    }

    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      lastNominatimCallMs = Date.now();
      return await task(controller.signal);
    } finally {
      window.clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  } finally {
    release();
  }
}

function extractVillage(addr?: NominatimAddress): string {
  const raw =
    addr?.village ||
    addr?.hamlet ||
    addr?.suburb ||
    addr?.neighbourhood ||
    addr?.town ||
    '';
  const cleaned = raw.trim();
  return cleaned;
}

function formatReadableAddress(item: NominatimResponseItem): string {
  const addr = item.address;
  if (!addr) {
    return (item.display_name ?? '').trim();
  }

  const roadLine = [addr.road, addr.house_number].filter(Boolean).join(' ').trim();
  const area = addr.village || addr.hamlet || addr.suburb || addr.neighbourhood || '';
  const district = addr.city_district || addr.town || addr.city || '';
  const county = addr.county || '';

  const parts = [roadLine, area, district, county]
    .map((p) => p.trim())
    .filter(Boolean);

  // Deduplicate adjacent identical segments (case-insensitive)
  const uniqueParts: string[] = [];
  for (const part of parts) {
    const exists = uniqueParts.some((u) => u.toLowerCase() === part.toLowerCase());
    if (!exists) uniqueParts.push(part);
  }

  if (uniqueParts.length >= 2) {
    return uniqueParts.join(', ');
  }

  return (item.display_name ?? uniqueParts.join(', ')).trim();
}

export async function reverseGeocode(
  latitude: number,
  longitude: number,
  signal?: AbortSignal
): Promise<ReverseGeocodeResult> {
  const roundedLat = Number(latitude.toFixed(5));
  const roundedLng = Number(longitude.toFixed(5));
  const cacheKey = `${roundedLat},${roundedLng}`;

  const cached = reverseCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const url = new URL(`${NOMINATIM_BASE_URL}/reverse`);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('lat', String(latitude));
  url.searchParams.set('lon', String(longitude));
  url.searchParams.set('zoom', '18');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('accept-language', 'id');

  const result = await scheduleNominatimRequest(async (reqSignal) => {
    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: reqSignal,
      headers: {
        Accept: 'application/json',
      },
    });

    if (response.status === 429) {
      throw new Error('Layanan alamat sedang sibuk. Silakan isi alamat secara manual.');
    }
    if (!response.ok) {
      throw new Error('Gagal membaca alamat otomatis dari peta.');
    }

    const data = (await response.json()) as NominatimResponseItem & { error?: string };
    if (data.error || !data.display_name) {
      throw new Error('Alamat tidak ditemukan untuk titik koordinat ini.');
    }

    const parsed: ReverseGeocodeResult = {
      address: formatReadableAddress(data),
      village: extractVillage(data.address),
      road: data.address?.road?.trim() || null,
      displayName: data.display_name,
    };

    return parsed;
  }, signal);

  // Cap cache size to avoid unbounded growth
  if (reverseCache.size >= 50) {
    const oldestKey = reverseCache.keys().next().value;
    if (oldestKey) reverseCache.delete(oldestKey);
  }
  reverseCache.set(cacheKey, result);
  return result;
}

export async function searchPlacesInKotagajah(
  query: string,
  signal?: AbortSignal
): Promise<PlaceSearchResult[]> {
  const normalized = query.trim();
  if (normalized.length < 3) {
    throw new Error('Masukkan minimal 3 karakter untuk mencari alamat atau tempat.');
  }

  const cacheKey = normalized.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  // OpenStreetMap indexes the district as "Kota Gajah" (two words).
  // Normalizing lets users search naturally with either "Kotagajah" or "Kota Gajah".
  const osmNormalized = normalized.replace(/\bkotagajah\b/gi, 'Kota Gajah');
  const lowerOsm = osmNormalized.toLowerCase();
  const finalQuery = lowerOsm.includes('lampung')
    ? osmNormalized
    : lowerOsm.includes('kota gajah')
      ? `${osmNormalized}, Lampung Tengah`
      : `${osmNormalized}, Kota Gajah, Lampung Tengah`;

  const url = new URL(`${NOMINATIM_BASE_URL}/search`);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('q', finalQuery);
  url.searchParams.set('countrycodes', 'id');
  url.searchParams.set('viewbox', KOTAGAJAH_VIEWBOX);
  url.searchParams.set('bounded', '0');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '5');
  url.searchParams.set('accept-language', 'id');

  const results = await scheduleNominatimRequest(async (reqSignal) => {
    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: reqSignal,
      headers: {
        Accept: 'application/json',
      },
    });

    if (response.status === 429) {
      throw new Error('Batas pencarian alamat tercapai. Tunggu sebentar lalu coba lagi.');
    }
    if (!response.ok) {
      throw new Error('Pencarian alamat sedang tidak tersedia.');
    }

    const items = (await response.json()) as NominatimResponseItem[];
    return items
      .map((item, idx): PlaceSearchResult | null => {
        const lat = Number(item.lat);
        const lng = Number(item.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !item.display_name) {
          return null;
        }
        const shortParts = item.display_name.split(',').map((p) => p.trim());
        const title = item.name?.trim() || shortParts[0] || normalized;
        const subtitle = formatReadableAddress(item) || shortParts.slice(1, 4).join(', ');
        return {
          id: String(item.place_id ?? `${lat}-${lng}-${idx}`),
          title,
          subtitle,
          displayName: item.display_name,
          latitude: lat,
          longitude: lng,
          village: extractVillage(item.address),
          road: item.address?.road?.trim() || null,
        };
      })
      .filter((item): item is PlaceSearchResult => item !== null);
  }, signal);

  if (searchCache.size >= 30) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey) searchCache.delete(oldestKey);
  }
  searchCache.set(cacheKey, results);
  return results;
}

/**
 * Computes great-circle distance in meters using the Haversine formula.
 */
export function calculateDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Finds the nearest existing location in public.locations within thresholdMeters
 * so owners are prompted to reuse shared coordinates instead of creating duplicates.
 */
export function findNearbyExistingLocation(
  locations: LocationRow[],
  latitude: number,
  longitude: number,
  thresholdMeters = 20
): NearbyLocationMatch | null {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  let closest: NearbyLocationMatch | null = null;
  for (const loc of locations) {
    const dist = calculateDistanceMeters(latitude, longitude, loc.latitude, loc.longitude);
    if (dist <= thresholdMeters && (!closest || dist < closest.distanceMeters)) {
      closest = {
        location: loc,
        distanceMeters: dist,
      };
    }
  }
  return closest;
}
