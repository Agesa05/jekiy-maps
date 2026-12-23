import type {
  AddressVerificationOutcome,
  AddressVerificationStatus,
  DpStatus,
  OrderLifecycleStatus,
  OrderType,
  RoutingStatus,
  ServiceAreaReviewStatus,
  ServiceAreaStatus,
} from '@/src/types';

export const ADDRESS_VERIFICATION_STATUS_LABELS: Record<
  AddressVerificationStatus,
  string
> = {
  unverified: 'Belum Diverifikasi Driver',
  verified_in_area: 'Terverifikasi Backend Dalam Area',
  out_of_area: 'Di Luar Area Layanan',
  address_not_found: 'Alamat Tidak Ditemukan',
  needs_confirmation: 'Perlu Konfirmasi Pembeli / Admin',
  admin_approved: 'Disetujui Admin',
  admin_rejected: 'Ditolak Admin',
};

export const ADDRESS_VERIFICATION_OUTCOME_LABELS: Record<
  AddressVerificationOutcome,
  string
> = {
  in_area: 'Terverifikasi Backend Dalam Area',
  out_of_area: 'Di Luar Area Layanan',
  address_not_found: 'Alamat Tidak Ditemukan',
  coord_mismatch: 'Koordinat Berbeda dari Pin Pembeli',
  driver_gps_invalid: 'GPS Perangkat Driver Tidak Valid / Jauh',
  needs_buyer_confirmation: 'Perlu Konfirmasi Pembeli / Admin',
  admin_approved_exception: 'Pengecualian Disetujui Admin',
  admin_rejected: 'Ditolak Admin',
  admin_area_updated: 'Area Layanan Diperbarui Admin',
  routing_failed: 'Routing Backend Gagal / Perlu Cek Ongkir',
  shipping_calculated: 'Ongkir Dihitung Backend',
};

export const TRUSTED_ROUTING_PROVIDERS = ['osrm_osm_backend', 'admin_verified'] as const;

export const MAX_GPS_AGE_MS = 10 * 60 * 1000;
export const MAX_GPS_FUTURE_SKEW_MS = 2 * 60 * 1000;
export const MAX_GPS_ACCURACY_METERS = 250;
export const MAX_PIN_MISMATCH_METERS = 300;
export const MAX_DRIVER_DISTANCE_FROM_STOP_OR_DELIVERY_METERS = 1500;

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface ServiceAreaRule {
  id: string;
  name: string;
  center_latitude: number;
  center_longitude: number;
  radius_km: number;
  is_active: boolean;
  priority: number;
}

export function isValidCoordinatePair(
  lat: number | null | undefined,
  lng: number | null | undefined
): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Great-circle Haversine distance in km (matches PostgreSQL haversine_distance_km).
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371.0;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return R * c;
}

export function findMatchingServiceArea(
  lat: number,
  lng: number,
  areas: ServiceAreaRule[]
): ServiceAreaRule | null {
  if (!isValidCoordinatePair(lat, lng)) return null;
  const matches = areas
    .filter((a) => a.is_active)
    .map((area) => ({
      area,
      distanceKm: haversineDistanceKm(
        area.center_latitude,
        area.center_longitude,
        lat,
        lng
      ),
    }))
    .filter((m) => m.distanceKm <= Number(m.area.radius_km))
    .sort((a, b) => {
      if (a.area.priority !== b.area.priority) return a.area.priority - b.area.priority;
      return a.distanceKm - b.distanceKm;
    });

  return matches[0]?.area ?? null;
}

export function computeHaversineChainKm(stops: GeoPoint[], destination: GeoPoint): number {
  const validStops = stops.filter((s) => isValidCoordinatePair(s.lat, s.lng));
  if (validStops.length === 0 || !isValidCoordinatePair(destination.lat, destination.lng)) {
    return 0;
  }
  let total = 0;
  for (let i = 1; i < validStops.length; i++) {
    total += haversineDistanceKm(
      validStops[i - 1].lat,
      validStops[i - 1].lng,
      validStops[i].lat,
      validStops[i].lng
    );
  }
  const last = validStops[validStops.length - 1];
  total += haversineDistanceKm(last.lat, last.lng, destination.lat, destination.lng);
  return total;
}

export function isTrustedRoutingProvider(provider: string | null | undefined): boolean {
  return provider === 'osrm_osm_backend' || provider === 'admin_verified';
}

export interface DriverGpsEvidence {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  accuracyMeters?: number | null | undefined;
  timestampMs?: number | null | undefined;
}

export const DEFAULT_ALLOWED_OSRM_HOSTS = ['router.project-osrm.org'] as const;
export const MIN_REASONABLE_TIMESTAMP_MS = Date.UTC(2020, 0, 1);
export const MAX_REASONABLE_TIMESTAMP_MS = Date.UTC(2100, 0, 1);

function isIpLiteral(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

export function safeTimestampToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < MIN_REASONABLE_TIMESTAMP_MS || value > MAX_REASONABLE_TIMESTAMP_MS) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function validateOsrmBaseUrl(
  rawUrl: string,
  allowedHosts: readonly string[] = DEFAULT_ALLOWED_OSRM_HOSTS
): { ok: true; normalizedBaseUrl: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Format OSRM_BASE_URL tidak valid.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'OSRM_BASE_URL wajib menggunakan HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'OSRM_BASE_URL tidak boleh berisi kredensial username/password.' };
  }
  if (parsed.port !== '' && parsed.port !== '443') {
    return { ok: false, reason: 'Port pada OSRM_BASE_URL tidak diizinkan.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, reason: 'OSRM_BASE_URL tidak boleh berisi query string atau fragment.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || isIpLiteral(host)) {
    return { ok: false, reason: 'Hostname OSRM tidak boleh berupa localhost atau alamat IP.' };
  }
  const allowSet = new Set(
    allowedHosts
      .map((h) => h.trim().toLowerCase())
      .filter((h) => Boolean(h) && !h.includes('*') && !isIpLiteral(h) && h !== 'localhost')
  );
  if (!allowSet.has(host)) {
    return { ok: false, reason: `Hostname OSRM "${host}" tidak terdaftar pada allowlist resmi.` };
  }
  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath !== '/route/v1/driving') {
    return { ok: false, reason: 'Path endpoint OSRM harus /route/v1/driving.' };
  }
  return { ok: true, normalizedBaseUrl: `https://${host}${normalizedPath}` };
}

export function validatePickupStops(
  stops: Array<{ lat: number | null | undefined; lng: number | null | undefined }>
): { ok: true; validStops: GeoPoint[] } | { ok: false; reason: string } {
  if (stops.length === 0) {
    return { ok: false, reason: 'Pesanan tidak memiliki titik jemput UMKM.' };
  }
  const validStops: GeoPoint[] = [];
  for (const stop of stops) {
    if (!isValidCoordinatePair(stop.lat, stop.lng)) {
      return { ok: false, reason: 'Sebagian koordinat titik jemput UMKM hilang atau tidak valid.' };
    }
    validStops.push({ lat: stop.lat as number, lng: stop.lng as number });
  }
  return { ok: true, validStops };
}

export function validateOsrmResponsePayload(
  payload: unknown,
  stops: GeoPoint[],
  destination: GeoPoint
):
  | { ok: true; distanceKm: number; durationMinutes: number }
  | { ok: false; reason: string } {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { ok: false, reason: 'Format respons OSRM tidak valid.' };
  }
  const rec = payload as Record<string, unknown>;
  if (rec.code !== 'Ok' || !Array.isArray(rec.routes) || rec.routes.length === 0) {
    return { ok: false, reason: 'Rute jalan tidak ditemukan oleh server OSRM.' };
  }
  const primary = rec.routes[0];
  if (typeof primary !== 'object' || primary === null || Array.isArray(primary)) {
    return { ok: false, reason: 'Data rute utama OSRM tidak valid.' };
  }
  const route = primary as Record<string, unknown>;
  if (typeof route.distance !== 'number' || !Number.isFinite(route.distance) || route.distance <= 0) {
    return { ok: false, reason: 'Jarak rute dari OSRM tidak valid atau kosong.' };
  }
  if (typeof route.duration !== 'number' || !Number.isFinite(route.duration) || route.duration < 0) {
    return { ok: false, reason: 'Durasi rute dari OSRM tidak valid atau kosong.' };
  }
  if (!Array.isArray(route.legs) || route.legs.length !== stops.length) {
    return { ok: false, reason: 'Jumlah segmen rute OSRM tidak lengkap atau tidak sesuai waypoint.' };
  }
  let legDistanceSum = 0;
  for (const legRaw of route.legs) {
    if (typeof legRaw !== 'object' || legRaw === null || Array.isArray(legRaw)) {
      return { ok: false, reason: 'Segmen rute OSRM tidak valid.' };
    }
    const leg = legRaw as Record<string, unknown>;
    if (typeof leg.distance !== 'number' || !Number.isFinite(leg.distance) || leg.distance < 0) {
      return { ok: false, reason: 'Jarak pada salah satu segmen rute OSRM tidak valid.' };
    }
    if (typeof leg.duration !== 'number' || !Number.isFinite(leg.duration) || leg.duration < 0) {
      return { ok: false, reason: 'Durasi pada salah satu segmen rute OSRM tidak valid.' };
    }
    legDistanceSum += leg.distance;
  }
  const distanceToleranceM = Math.max(50, route.distance * 0.02);
  if (Math.abs(legDistanceSum - route.distance) > distanceToleranceM) {
    return { ok: false, reason: 'Total jarak segmen OSRM tidak konsisten dengan jarak utama.' };
  }
  const distanceKm = Math.round((route.distance / 1000) * 1000) / 1000;
  const durationMinutes = Math.round((route.duration / 60) * 100) / 100;
  if (distanceKm <= 0 || distanceKm > 500) {
    return { ok: false, reason: 'Jarak rute OSRM di luar batas operasional (0–500 km).' };
  }
  if (durationMinutes < 0 || durationMinutes > 1440) {
    return { ok: false, reason: 'Durasi rute OSRM di luar batas wajar (0–1440 menit).' };
  }
  const chainKm = computeHaversineChainKm(stops, destination);
  if (chainKm > 0) {
    if (distanceKm < chainKm * 0.85) {
      return { ok: false, reason: 'Jarak OSRM lebih pendek dari jarak garis lurus minimum.' };
    }
    if (distanceKm > Math.max(5, chainKm * 5 + 5)) {
      return { ok: false, reason: 'Jarak OSRM terlalu jauh dibanding jarak garis lurus.' };
    }
  }
  return { ok: true, distanceKm, durationMinutes };
}

export const BACKEND_ALLOWED_AUDIT_OUTCOMES = [
  'in_area',
  'out_of_area',
  'coord_mismatch',
  'driver_gps_invalid',
  'needs_buyer_confirmation',
  'routing_failed',
] as const;

export type BackendAuditOutcome = (typeof BACKEND_ALLOWED_AUDIT_OUTCOMES)[number];

export function isConsistentBackendAuditOutcome(params: {
  verificationResult: 'verified_in_area' | 'out_of_area' | 'needs_confirmation';
  auditOutcome: string;
  backendRouteOk: boolean;
}): boolean {
  const { verificationResult, auditOutcome, backendRouteOk } = params;
  if (!(BACKEND_ALLOWED_AUDIT_OUTCOMES as readonly string[]).includes(auditOutcome)) {
    return false;
  }
  if (verificationResult === 'out_of_area') {
    return auditOutcome === 'out_of_area' && !backendRouteOk;
  }
  if (verificationResult === 'needs_confirmation') {
    return (
      !backendRouteOk &&
      (auditOutcome === 'coord_mismatch' ||
        auditOutcome === 'driver_gps_invalid' ||
        auditOutcome === 'needs_buyer_confirmation')
    );
  }
  // verified_in_area
  if (auditOutcome === 'in_area') return backendRouteOk;
  if (auditOutcome === 'routing_failed') return !backendRouteOk;
  return false;
}

/**
 * Mirrors Supabase Edge Function `verify-regular-order-address` rules.
 * Browser GPS is supporting evidence only, NOT an absolute anti-spoofing guarantee.
 */
export function evaluateDriverVerificationEvidence(params: {
  actorRole?: string | null;
  actorId?: string | null;
  assignedDriverId?: string | null;
  buyerPin: { lat: number | null; lng: number | null };
  submittedTarget: { lat: number | null; lng: number | null };
  pickupStops: Array<{
    lat: number | null | undefined;
    lng: number | null | undefined;
    label?: string;
  }>;
  driverGps: DriverGpsEvidence | null;
  activeAreas: ServiceAreaRule[];
  nowMs?: number;
}): {
  authorized: boolean;
  result: 'verified_in_area' | 'out_of_area' | 'needs_confirmation';
  outcome: BackendAuditOutcome | 'unauthorized';
  matchedArea: ServiceAreaRule | null;
  pinMismatchMeters: number | null;
  distanceFromDeliveryMeters: number | null;
  distanceFromNearestStopMeters: number | null;
  reason: string;
} {
  const nowMs = params.nowMs ?? Date.now();
  const role = params.actorRole === undefined ? 'driver' : params.actorRole;

  if (role !== 'admin' && role !== 'driver') {
    return {
      authorized: false,
      result: 'needs_confirmation',
      outcome: 'unauthorized',
      matchedArea: null,
      pinMismatchMeters: null,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Hanya akun driver yang ditugaskan atau Admin yang diizinkan memverifikasi.',
    };
  }
  const isAdmin = role === 'admin';
  if (
    !isAdmin &&
    params.assignedDriverId !== undefined &&
    params.actorId !== undefined &&
    params.assignedDriverId !== params.actorId
  ) {
    return {
      authorized: false,
      result: 'needs_confirmation',
      outcome: 'unauthorized',
      matchedArea: null,
      pinMismatchMeters: null,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Driver bukan pemegang tugas aktif untuk pesanan ini.',
    };
  }

  // Buyer's original pin is mandatory for automated verification
  if (!isValidCoordinatePair(params.buyerPin.lat, params.buyerPin.lng)) {
    return {
      authorized: true,
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      matchedArea: null,
      pinMismatchMeters: null,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Pin awal pembeli belum tersedia atau tidak valid.',
    };
  }

  // Driver MUST provide explicit reportedLatitude & reportedLongitude (no buyer-pin fallback).
  // Admin manual review may fall back to existing order pin coordinates.
  const hasExplicitSubmitted = isValidCoordinatePair(
    params.submittedTarget.lat,
    params.submittedTarget.lng
  );
  if (!isAdmin && !hasExplicitSubmitted) {
    return {
      authorized: true,
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      matchedArea: null,
      pinMismatchMeters: null,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Koordinat hasil pemeriksaan aktual dari driver wajib diisi.',
    };
  }

  const targetLat = hasExplicitSubmitted
    ? (params.submittedTarget.lat as number)
    : (params.buyerPin.lat as number);
  const targetLng = hasExplicitSubmitted
    ? (params.submittedTarget.lng as number)
    : (params.buyerPin.lng as number);

  if (!isValidCoordinatePair(targetLat, targetLng)) {
    return {
      authorized: true,
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      matchedArea: null,
      pinMismatchMeters: null,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Koordinat tujuan belum tersedia atau tidak valid.',
    };
  }

  const pinMismatchMeters = Math.round(
    haversineDistanceKm(
      params.buyerPin.lat as number,
      params.buyerPin.lng as number,
      targetLat,
      targetLng
    ) * 1000
  );
  if (pinMismatchMeters > MAX_PIN_MISMATCH_METERS) {
    return {
      authorized: true,
      result: 'needs_confirmation',
      outcome: 'coord_mismatch',
      matchedArea: null,
      pinMismatchMeters,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: `Koordinat berbeda ${pinMismatchMeters} m dari pin awal pembeli (maks ${MAX_PIN_MISMATCH_METERS} m).`,
    };
  }

  const active = params.activeAreas.filter((a) => a.is_active);
  if (active.length === 0) {
    return {
      authorized: true,
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      matchedArea: null,
      pinMismatchMeters,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Belum ada konfigurasi area layanan aktif.',
    };
  }

  // Validate ALL pickup stops exist, have valid coords, AND lie inside active service_areas
  const stopsCheck = validatePickupStops(params.pickupStops);
  if (!stopsCheck.ok) {
    return {
      authorized: true,
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      matchedArea: null,
      pinMismatchMeters,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: stopsCheck.reason,
    };
  }

  const outOfAreaStop = stopsCheck.validStops.find(
    (s) => !findMatchingServiceArea(s.lat, s.lng, active)
  );
  if (outOfAreaStop) {
    return {
      authorized: true,
      result: 'out_of_area',
      outcome: 'out_of_area',
      matchedArea: null,
      pinMismatchMeters,
      distanceFromDeliveryMeters: null,
      distanceFromNearestStopMeters: null,
      reason: 'Salah satu titik jemput UMKM berada di luar seluruh area layanan aktif.',
    };
  }

  let distanceFromDeliveryMeters: number | null = null;
  let distanceFromNearestStopMeters: number | null = null;

  if (!isAdmin) {
    const gps = params.driverGps;
    if (
      !gps ||
      !isValidCoordinatePair(gps.latitude, gps.longitude) ||
      safeTimestampToIso(gps.timestampMs) === null ||
      typeof gps.accuracyMeters !== 'number' ||
      !Number.isFinite(gps.accuracyMeters) ||
      gps.accuracyMeters < 0
    ) {
      return {
        authorized: true,
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        matchedArea: null,
        pinMismatchMeters,
        distanceFromDeliveryMeters: null,
        distanceFromNearestStopMeters: null,
        reason: 'Bukti GPS perangkat driver tidak lengkap (wajib koordinat, waktu, dan akurasi).',
      };
    }

    const ageMs = nowMs - (gps.timestampMs as number);
    if (ageMs > MAX_GPS_AGE_MS || ageMs < -MAX_GPS_FUTURE_SKEW_MS) {
      return {
        authorized: true,
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        matchedArea: null,
        pinMismatchMeters,
        distanceFromDeliveryMeters: null,
        distanceFromNearestStopMeters: null,
        reason: 'Timestamp GPS perangkat driver kedaluwarsa atau di masa depan.',
      };
    }

    if (gps.accuracyMeters > MAX_GPS_ACCURACY_METERS) {
      return {
        authorized: true,
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        matchedArea: null,
        pinMismatchMeters,
        distanceFromDeliveryMeters: null,
        distanceFromNearestStopMeters: null,
        reason: 'Akurasi GPS perangkat driver terlalu rendah (> 250 m).',
      };
    }

    distanceFromDeliveryMeters = Math.round(
      haversineDistanceKm(
        gps.latitude as number,
        gps.longitude as number,
        targetLat,
        targetLng
      ) * 1000
    );
    distanceFromNearestStopMeters = Math.min(
      ...stopsCheck.validStops.map((s) =>
        Math.round(
          haversineDistanceKm(gps.latitude as number, gps.longitude as number, s.lat, s.lng) *
            1000
        )
      )
    );

    if (distanceFromDeliveryMeters > MAX_DRIVER_DISTANCE_FROM_STOP_OR_DELIVERY_METERS) {
      const nearPickupOnly =
        distanceFromNearestStopMeters <= MAX_DRIVER_DISTANCE_FROM_STOP_OR_DELIVERY_METERS;
      return {
        authorized: true,
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        matchedArea: null,
        pinMismatchMeters,
        distanceFromDeliveryMeters,
        distanceFromNearestStopMeters,
        reason: nearPickupOnly
          ? 'GPS berada di dekat titik jemput UMKM, bukan di dekat alamat tujuan pembeli.'
          : 'Lokasi perangkat driver terlalu jauh dari alamat tujuan pembeli maupun titik jemput.',
      };
    }
  }

  const matchedArea = findMatchingServiceArea(targetLat, targetLng, active);
  if (!matchedArea) {
    return {
      authorized: true,
      result: 'out_of_area',
      outcome: 'out_of_area',
      matchedArea: null,
      pinMismatchMeters,
      distanceFromDeliveryMeters,
      distanceFromNearestStopMeters,
      reason: 'Koordinat tujuan berada di luar seluruh area layanan aktif.',
    };
  }

  return {
    authorized: true,
    result: 'verified_in_area',
    outcome: 'in_area',
    matchedArea,
    pinMismatchMeters,
    distanceFromDeliveryMeters,
    distanceFromNearestStopMeters,
    reason: `Dalam area "${matchedArea.name}".`,
  };
}

/**
 * Mirrors Migration 014 server-side sanity check on BACKEND OSRM route distance.
 * Browser-supplied 'osrm_osm' is strictly rejected.
 */
export function isReasonableOsrmRouteDistance(params: {
  provider: string | null | undefined;
  distanceKm: number | null | undefined;
  durationMinutes?: number | null | undefined;
  stops: GeoPoint[];
  destination: GeoPoint;
}): boolean {
  const { provider, distanceKm, durationMinutes, stops, destination } = params;
  if (provider !== 'osrm_osm_backend') return false;
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm)) return false;
  if (distanceKm <= 0 || distanceKm > 500) return false;
  if (
    durationMinutes !== null &&
    durationMinutes !== undefined &&
    (!Number.isFinite(durationMinutes) || durationMinutes < 0 || durationMinutes > 1440)
  ) {
    return false;
  }
  const chainKm = computeHaversineChainKm(stops, destination);
  if (chainKm <= 0) return true;
  if (distanceKm < chainKm * 0.85) return false;
  if (distanceKm > Math.max(5, chainKm * 5 + 5)) return false;
  return true;
}

export function isRegularOrderM14Managed(order: {
  order_type?: OrderType;
  address_verification_status?: AddressVerificationStatus | null;
}): boolean {
  return (
    (order.order_type ?? 'regular') === 'regular' &&
    order.address_verification_status !== undefined &&
    order.address_verification_status !== null
  );
}

export function isRegularAddressVerified(order: {
  address_verification_status?: AddressVerificationStatus | null;
  service_area_status?: ServiceAreaStatus;
  service_area_review_status?: ServiceAreaReviewStatus;
}): boolean {
  const statusOk =
    order.address_verification_status === 'verified_in_area' ||
    order.address_verification_status === 'admin_approved';
  const areaOk =
    order.service_area_status === 'inside' ||
    (order.service_area_review_status === 'approved' &&
      order.address_verification_status === 'admin_approved');
  return statusOk && areaOk;
}

export function isRegularShippingReady(order: {
  routing_status?: RoutingStatus;
  routing_provider?: string | null;
  route_distance_km?: number | null;
  total_shipping_fee?: number | null;
}): boolean {
  return (
    order.routing_status === 'calculated' &&
    isTrustedRoutingProvider(order.routing_provider) &&
    order.route_distance_km !== null &&
    order.route_distance_km !== undefined &&
    order.total_shipping_fee !== null &&
    order.total_shipping_fee !== undefined
  );
}

export function getRegularPurchaseLockReason(order: {
  order_type?: OrderType;
  address_verification_status?: AddressVerificationStatus | null;
  service_area_status?: ServiceAreaStatus;
  service_area_review_status?: ServiceAreaReviewStatus;
  routing_status?: RoutingStatus;
  routing_provider?: string | null;
  route_distance_km?: number | null;
  total_shipping_fee?: number | null;
  buyer_price_approved_at?: string | null;
  dp_required?: boolean;
  dp_status?: DpStatus;
}): string | null {
  if (!isRegularOrderM14Managed(order)) {
    if (order.order_type === 'custom_jastip' && !order.buyer_price_approved_at) {
      return 'Menunggu pembeli menyetujui harga aktual Jastip.';
    }
    if (order.dp_required && order.dp_status !== 'verified') {
      return 'Menunggu DP 70% diverifikasi oleh Admin.';
    }
    return null;
  }

  if (!isRegularAddressVerified(order)) {
    return 'Alamat tujuan belum terverifikasi backend dalam area layanan atau disetujui Admin.';
  }
  if (!isRegularShippingReady(order)) {
    return 'Jarak rute OSRM backend / verifikasi Admin dan ongkir final belum tersedia.';
  }
  if (!order.buyer_price_approved_at) {
    return 'Menunggu pembeli menyetujui rincian harga produk dan ongkir final.';
  }
  if (order.dp_required && order.dp_status !== 'verified') {
    return 'Menunggu pembayaran DP 70% diverifikasi oleh Admin.';
  }
  return null;
}

/**
 * Pure status resolver used for UI previews and automated workflow tests.
 * Matches Migration 014 RPC state transitions verbatim.
 */
export function resolveRegularOrderCheckoutState(params: {
  pickupStops: GeoPoint[];
  deliveryLat: number | null;
  deliveryLng: number | null;
  activeAreas: ServiceAreaRule[];
}): {
  service_area_status: ServiceAreaStatus;
  service_area_review_status: ServiceAreaReviewStatus;
  address_verification_status: AddressVerificationStatus;
  routing_status: RoutingStatus;
  status: OrderLifecycleStatus;
  dispatch_status: 'searching' | 'waiting_driver';
  notifyAdmin: boolean;
} {
  const active = params.activeAreas.filter((a) => a.is_active);
  const hasActive = active.length > 0;

  const pickupOutside =
    hasActive &&
    params.pickupStops.some(
      (stop) => !findMatchingServiceArea(stop.lat, stop.lng, active)
    );

  const hasPin = isValidCoordinatePair(params.deliveryLat, params.deliveryLng);
  const deliveryOutside =
    hasActive &&
    hasPin &&
    !findMatchingServiceArea(params.deliveryLat as number, params.deliveryLng as number, active);

  const routingStatus: RoutingStatus = hasPin ? 'pending_admin_review' : 'missing_coordinates';

  if (pickupOutside || deliveryOutside) {
    return {
      service_area_status: 'outside',
      service_area_review_status: 'pending',
      address_verification_status: 'out_of_area',
      routing_status: routingStatus,
      status: 'awaiting_area_approval',
      dispatch_status: 'waiting_driver',
      notifyAdmin: true,
    };
  }

  return {
    service_area_status: 'unknown',
    service_area_review_status: 'not_required',
    address_verification_status: 'unverified',
    routing_status: routingStatus,
    status: 'waiting_driver',
    dispatch_status: 'searching',
    notifyAdmin: false,
  };
}
