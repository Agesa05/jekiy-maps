import { haversineDistanceKm } from './dispatch';
import type { ServiceAreaRow } from '@/src/types';

export const MAX_JASTIP_ASSET_SIZE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_JASTIP_ASSET_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export interface ServiceAreaMatchResult {
  inside: boolean;
  area: ServiceAreaRow | null;
  distanceKm: number | null;
  nearestArea: ServiceAreaRow | null;
  nearestDistanceKm: number | null;
}

/**
 * Evaluates whether a pickup coordinate lies inside any active configurable service area.
 * Never hardcodes Kotagajah — relies strictly on DB-loaded service_areas rows.
 */
export function evaluateServiceAreaForPoint(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
  areas: ServiceAreaRow[],
): ServiceAreaMatchResult {
  if (
    latitude === null ||
    latitude === undefined ||
    longitude === null ||
    longitude === undefined ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return {
      inside: false,
      area: null,
      distanceKm: null,
      nearestArea: null,
      nearestDistanceKm: null,
    };
  }

  const activeAreas = areas
    .filter((a) => a.is_active && Number.isFinite(a.center_latitude) && Number.isFinite(a.center_longitude) && a.radius_km > 0)
    .sort((a, b) => a.priority - b.priority);

  let matchedArea: ServiceAreaRow | null = null;
  let matchedDistanceKm: number | null = null;
  let nearestArea: ServiceAreaRow | null = null;
  let nearestDistanceKm: number | null = null;

  for (const area of activeAreas) {
    const dist = haversineDistanceKm(
      area.center_latitude,
      area.center_longitude,
      latitude,
      longitude,
    );
    const roundedDist = Math.round(dist * 1000) / 1000;

    if (nearestDistanceKm === null || roundedDist < nearestDistanceKm) {
      nearestArea = area;
      nearestDistanceKm = roundedDist;
    }

    if (dist <= Number(area.radius_km)) {
      if (!matchedArea || area.priority < matchedArea.priority || (area.priority === matchedArea.priority && matchedDistanceKm !== null && roundedDist < matchedDistanceKm)) {
        matchedArea = area;
        matchedDistanceKm = roundedDist;
      }
    }
  }

  return {
    inside: Boolean(matchedArea),
    area: matchedArea,
    distanceKm: matchedDistanceKm,
    nearestArea,
    nearestDistanceKm,
  };
}

export function validateServiceAreaInput(input: {
  name: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusKm: number;
  priority?: number;
}): string | null {
  if (input.name.trim().length < 2) {
    return 'Nama wilayah layanan minimal 2 karakter.';
  }
  if (!Number.isFinite(input.centerLatitude) || input.centerLatitude < -90 || input.centerLatitude > 90) {
    return 'Latitude pusat wilayah tidak valid (-90 sampai 90).';
  }
  if (!Number.isFinite(input.centerLongitude) || input.centerLongitude < -180 || input.centerLongitude > 180) {
    return 'Longitude pusat wilayah tidak valid (-180 sampai 180).';
  }
  if (!Number.isFinite(input.radiusKm) || input.radiusKm <= 0 || input.radiusKm > 200) {
    return 'Radius wilayah layanan harus antara 0,1 km sampai 200 km.';
  }
  if (input.priority !== undefined && (!Number.isFinite(input.priority) || input.priority < 1)) {
    return 'Prioritas wilayah minimal 1.';
  }
  return null;
}

export function validateJastipAssetFile(file: File | null | undefined): string | null {
  if (!file) {
    return 'Pilih file terlebih dahulu.';
  }
  if (
    !ALLOWED_JASTIP_ASSET_MIME_TYPES.includes(
      file.type as (typeof ALLOWED_JASTIP_ASSET_MIME_TYPES)[number],
    )
  ) {
    return 'Format file harus berupa JPG, PNG, WebP, atau PDF.';
  }
  if (file.size <= 0) {
    return 'File tidak boleh kosong.';
  }
  if (file.size > MAX_JASTIP_ASSET_SIZE_BYTES) {
    return 'Ukuran file maksimal 5 MB.';
  }
  return null;
}

export function isSafeJastipAssetPath(path: string | null | undefined, ownerUserId?: string): boolean {
  if (!path) return false;
  if (path.includes('..') || path.startsWith('/') || path.includes('\\')) return false;
  if (ownerUserId) {
    return path.startsWith(`${ownerUserId}/`);
  }
  return /^[0-9a-f-]+\/[a-zA-Z0-9._-]+$/i.test(path);
}

export function buildExternalNavigationUrl(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): string | null {
  if (
    latitude === null ||
    latitude === undefined ||
    longitude === null ||
    longitude === undefined ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return null;
  }
  const lat = Number(latitude).toFixed(6);
  const lng = Number(longitude).toFixed(6);
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${lat},${lng}`)}`;
}

export function buildOsmViewUrl(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): string | null {
  if (
    latitude === null ||
    latitude === undefined ||
    longitude === null ||
    longitude === undefined ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  ) {
    return null;
  }
  const lat = Number(latitude).toFixed(6);
  const lng = Number(longitude).toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
}
