// Supabase Edge Function: verify-regular-order-address
// Deploy with: supabase functions deploy verify-regular-order-address
//
// Security notes:
// 1. Authenticates caller strictly via Supabase JWT (auth.getUser()).
// 2. Enforces DB-authoritative role check: ONLY profiles.role = 'admin' or
//    (profiles.role = 'driver' AND orders.driver_id = auth.uid()).
//    Buyer/customer or any other role is rejected with HTTP 403.
// 3. Ignores any browser-supplied routingProvider, routeDistanceKm,
//    routeDurationMinutes, role, actorId, or userId.
// 4. Requires buyer's original pin coordinates to exist AND, for driver calls,
//    requires explicit reportedLatitude & reportedLongitude from the driver
//    (never falls back to buyer pin coordinates for drivers). Compares target
//    coordinates against buyer pin (max 300 m discrepancy). Admin manual review
//    may fall back to existing order pin coordinates when not overridden.
// 5. Requires complete driver device GPS evidence (latitude, longitude, timestamp,
//    accuracy <= 250 m, age <= 10 min, future skew <= 2 min). Distinguishes
//    proximity to pickup UMKM vs proximity to buyer's delivery address: GPS near
//    an UMKM alone is NOT treated as proof that the buyer's delivery address was
//    checked. Browser GPS is supporting evidence only, NOT absolute proof against
//    spoofing on a compromised client device.
// 6. Validates ALL order_stops exist, have valid coordinates, AND lie inside
//    active public.service_areas (not only the delivery address).
// 7. Enforces an explicit hostname allowlist for OSRM_BASE_URL (HTTPS only, port
//    443, no credentials, no query/hash, no IP literals, no HTTP redirects).
// 8. Strictly validates OSRM distance, duration (never defaults missing duration
//    to 0), legs count, per-leg numeric fields, and Haversine chain sanity check.
//    Never uses Haversine as a substitute for final shipping fee.
// 9. Sends consistent canonical audit outcomes (`in_area`, `out_of_area`,
//    `coord_mismatch`, `driver_gps_invalid`, `needs_buyer_confirmation`,
//    `routing_failed`) strictly matching SQL RPC and CHECK constraints.
// 10. Persists results ONLY via service_role-only RPC
//     `public.apply_verified_regular_order_address_from_backend`.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

const DEFAULT_OSRM_BASE_URL = 'https://router.project-osrm.org/route/v1/driving';
const DEFAULT_ALLOWED_OSRM_HOSTS = ['router.project-osrm.org'];

const MAX_GPS_AGE_MS = 10 * 60 * 1000; // 10 minutes
const MAX_GPS_FUTURE_SKEW_MS = 2 * 60 * 1000; // 2 minutes clock skew tolerance
const MAX_GPS_ACCURACY_METERS = 250;
const MAX_PIN_MISMATCH_METERS = 300;
const MAX_DRIVER_DISTANCE_FROM_DELIVERY_METERS = 1500;
const MAX_DRIVER_DISTANCE_FROM_STOP_METERS = 1500;
const MIN_REASONABLE_TIMESTAMP_MS = Date.UTC(2020, 0, 1);
const MAX_REASONABLE_TIMESTAMP_MS = Date.UTC(2100, 0, 1);
const OSRM_TIMEOUT_MS = 10000;
const MAX_ROUTE_DISTANCE_KM = 500;
const MAX_ROUTE_DURATION_MINUTES = 1440;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type BackendAuditOutcome =
  | 'in_area'
  | 'out_of_area'
  | 'coord_mismatch'
  | 'driver_gps_invalid'
  | 'needs_buyer_confirmation'
  | 'routing_failed';

const ALLOWED_ORIGINS: string[] = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((s: string) => s.trim())
  .filter(Boolean);

const ALLOWED_OSRM_HOSTS: string[] = (() => {
  const configured = (Deno.env.get('OSRM_ALLOWED_HOSTS') ?? '')
    .split(',')
    .map((s: string) => s.trim().toLowerCase())
    .filter(Boolean);
  return configured.length > 0 ? configured : DEFAULT_ALLOWED_OSRM_HOSTS;
})();

function buildCorsHeaders(req: Request): HeadersInit {
  const origin = req.headers.get('origin') ?? '';
  const allowOrigin =
    ALLOWED_ORIGINS.length > 0 && ALLOWED_ORIGINS.includes(origin) ? origin : '';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

function jsonResponse(
  req: Request,
  body: Record<string, unknown>,
  status = 200
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...buildCorsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidLatLng(lat: unknown, lng: unknown): boolean {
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

function isIpLiteral(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

function safeTimestampToIso(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < MIN_REASONABLE_TIMESTAMP_MS || value > MAX_REASONABLE_TIMESTAMP_MS) {
    return null;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function haversineDistanceKm(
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

function validateOsrmBaseUrl(
  rawUrl: string,
  allowedHosts: string[]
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

interface StopRow {
  pickup_order: number;
  umkm_name_snapshot?: string | null;
  location_lat_snapshot: number | null;
  location_lng_snapshot: number | null;
}

interface ServiceAreaRow {
  id: string;
  name: string;
  center_latitude: number;
  center_longitude: number;
  radius_km: number;
  is_active: boolean;
  priority: number;
}

function findMatchingServiceArea(
  lat: number,
  lng: number,
  areas: ServiceAreaRow[]
): ServiceAreaRow | null {
  const matches = areas
    .filter(
      (a) =>
        a.is_active &&
        isValidLatLng(Number(a.center_latitude), Number(a.center_longitude)) &&
        Number.isFinite(Number(a.radius_km)) &&
        Number(a.radius_km) > 0
    )
    .map((area) => ({
      area,
      distanceKm: haversineDistanceKm(
        Number(area.center_latitude),
        Number(area.center_longitude),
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

function computeHaversineChainKm(
  stops: Array<{ lat: number; lng: number }>,
  dest: { lat: number; lng: number }
): number {
  if (stops.length === 0) return 0;
  let total = 0;
  for (let i = 1; i < stops.length; i++) {
    total += haversineDistanceKm(
      stops[i - 1].lat,
      stops[i - 1].lng,
      stops[i].lat,
      stops[i].lng
    );
  }
  const last = stops[stops.length - 1];
  total += haversineDistanceKm(last.lat, last.lng, dest.lat, dest.lng);
  return total;
}

function validateOsrmResponsePayload(
  payload: unknown,
  stops: Array<{ lat: number; lng: number }>,
  destination: { lat: number; lng: number }
):
  | { ok: true; distanceKm: number; durationMinutes: number }
  | { ok: false; reason: string } {
  if (!isPlainObject(payload)) {
    return { ok: false, reason: 'Format respons OSRM tidak valid.' };
  }
  if (payload.code !== 'Ok' || !Array.isArray(payload.routes) || payload.routes.length === 0) {
    return { ok: false, reason: 'Rute jalan tidak ditemukan oleh server OSRM.' };
  }

  const primary = payload.routes[0];
  if (!isPlainObject(primary)) {
    return { ok: false, reason: 'Data rute utama OSRM tidak valid.' };
  }

  if (
    typeof primary.distance !== 'number' ||
    !Number.isFinite(primary.distance) ||
    primary.distance <= 0
  ) {
    return { ok: false, reason: 'Jarak rute dari OSRM tidak valid atau kosong.' };
  }

  if (
    typeof primary.duration !== 'number' ||
    !Number.isFinite(primary.duration) ||
    primary.duration < 0
  ) {
    return { ok: false, reason: 'Durasi rute dari OSRM tidak valid atau kosong.' };
  }

  const expectedLegs = stops.length; // (stops + destination) - 1
  if (!Array.isArray(primary.legs) || primary.legs.length !== expectedLegs) {
    return { ok: false, reason: 'Jumlah segmen rute OSRM tidak lengkap atau tidak sesuai waypoint.' };
  }

  let legDistanceSum = 0;
  for (const leg of primary.legs) {
    if (!isPlainObject(leg)) {
      return { ok: false, reason: 'Segmen rute OSRM tidak valid.' };
    }
    if (
      typeof leg.distance !== 'number' ||
      !Number.isFinite(leg.distance) ||
      leg.distance < 0
    ) {
      return { ok: false, reason: 'Jarak pada salah satu segmen rute OSRM tidak valid.' };
    }
    if (
      typeof leg.duration !== 'number' ||
      !Number.isFinite(leg.duration) ||
      leg.duration < 0
    ) {
      return { ok: false, reason: 'Durasi pada salah satu segmen rute OSRM tidak valid.' };
    }
    legDistanceSum += leg.distance;
  }

  const distanceToleranceM = Math.max(50, primary.distance * 0.02);
  if (Math.abs(legDistanceSum - primary.distance) > distanceToleranceM) {
    return { ok: false, reason: 'Total jarak segmen OSRM tidak konsisten dengan jarak utama.' };
  }

  const distanceKm = Math.round((primary.distance / 1000) * 1000) / 1000;
  const durationMinutes = Math.round((primary.duration / 60) * 100) / 100;

  if (distanceKm <= 0 || distanceKm > MAX_ROUTE_DISTANCE_KM) {
    return { ok: false, reason: 'Jarak rute OSRM di luar batas operasional (0–500 km).' };
  }
  if (durationMinutes < 0 || durationMinutes > MAX_ROUTE_DURATION_MINUTES) {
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

async function fetchBackendOsrmRoute(
  stops: Array<{ lat: number; lng: number }>,
  destination: { lat: number; lng: number },
  osrmBaseUrl: string,
  allowedHosts: string[]
): Promise<
  | { ok: true; distanceKm: number; durationMinutes: number }
  | { ok: false; reason: string }
> {
  const urlCheck = validateOsrmBaseUrl(osrmBaseUrl, allowedHosts);
  if (!urlCheck.ok) {
    return urlCheck;
  }
  if (stops.length === 0) {
    return { ok: false, reason: 'Koordinat titik jemput UMKM tidak tersedia.' };
  }

  const waypoints = [...stops, destination];
  const coordPath = waypoints.map((w) => `${w.lng.toFixed(6)},${w.lat.toFixed(6)}`).join(';');
  const url = `${urlCheck.normalizedBaseUrl}/${coordPath}?overview=false&steps=false`;

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(OSRM_TIMEOUT_MS),
    });

    if (res.status >= 300 && res.status < 400) {
      return { ok: false, reason: 'Redirect dari endpoint OSRM ditolak demi keamanan.' };
    }
    if (!res.ok) {
      return { ok: false, reason: `Server OSRM mengembalikan HTTP ${res.status}.` };
    }

    const payload: unknown = await res.json();
    return validateOsrmResponsePayload(payload, stops, destination);
  } catch (err) {
    return {
      ok: false,
      reason:
        err instanceof Error
          ? `Gagal menghubungi OSRM backend: ${err.message}`
          : 'Timeout routing OSRM backend.',
    };
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Gunakan metode POST.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const osrmBaseUrl = Deno.env.get('OSRM_BASE_URL') || DEFAULT_OSRM_BASE_URL;

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
    return jsonResponse(req, { error: 'Konfigurasi backend belum lengkap.' }, 500);
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return jsonResponse(req, { error: 'Token autentikasi tidak ditemukan.' }, 401);
  }

  // Authenticate caller strictly from JWT
  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const {
    data: { user },
    error: authError,
  } = await authClient.auth.getUser();

  if (authError || !user) {
    return jsonResponse(req, { error: 'Sesi pengguna tidak valid atau kedaluwarsa.' }, 401);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await req.json();
  } catch {
    return jsonResponse(req, { error: 'Format permintaan JSON tidak valid.' }, 400);
  }
  if (!isPlainObject(parsedBody)) {
    return jsonResponse(req, { error: 'Payload permintaan harus berupa objek JSON.' }, 400);
  }
  const body = parsedBody;

  // Explicitly ignore any client-supplied routingProvider / routeDistanceKm / routeDurationMinutes / role / actorId / userId
  const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : '';
  const rawNote = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : '';
  const submittedLat = typeof body.reportedLatitude === 'number' ? body.reportedLatitude : null;
  const submittedLng = typeof body.reportedLongitude === 'number' ? body.reportedLongitude : null;
  const driverGpsLat = typeof body.driverGpsLatitude === 'number' ? body.driverGpsLatitude : null;
  const driverGpsLng = typeof body.driverGpsLongitude === 'number' ? body.driverGpsLongitude : null;
  const rawAccuracy = body.driverGpsAccuracyMeters;
  const MAX_DB_ACCURACY_METERS = 999999.99;
  const driverGpsAccuracyM =
    typeof rawAccuracy === 'number' && Number.isFinite(rawAccuracy) && rawAccuracy >= 0
      ? Math.min(Math.round(rawAccuracy * 100) / 100, MAX_DB_ACCURACY_METERS)
      : null;
  const driverGpsTimestampMs =
    typeof body.driverGpsTimestampMs === 'number' && Number.isFinite(body.driverGpsTimestampMs)
      ? body.driverGpsTimestampMs
      : null;
  const gpsCapturedIso = safeTimestampToIso(driverGpsTimestampMs);

  if (!UUID_REGEX.test(orderId)) {
    return jsonResponse(req, { error: 'ID pesanan tidak valid.' }, 400);
  }
  if (
    (body.reportedLatitude !== undefined && body.reportedLatitude !== null && submittedLat === null) ||
    (body.reportedLongitude !== undefined && body.reportedLongitude !== null && submittedLng === null) ||
    (submittedLat === null) !== (submittedLng === null)
  ) {
    return jsonResponse(
      req,
      { error: 'Koordinat hasil pemeriksaan harus berupa angka valid dan lengkap berpasangan.' },
      400
    );
  }
  if (submittedLat !== null && !isValidLatLng(submittedLat, submittedLng)) {
    return jsonResponse(req, { error: 'Rentang koordinat hasil pemeriksaan tidak valid.' }, 400);
  }
  if ((driverGpsLat === null) !== (driverGpsLng === null)) {
    return jsonResponse(req, { error: 'Koordinat GPS perangkat driver harus lengkap berpasangan.' }, 400);
  }

  const serviceClient = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: { persistSession: false },
  });

  // Load caller role, order, ALL stops, and active service areas authoritatively
  const [
    { data: profile, error: profileError },
    { data: order, error: orderError },
    { data: stops, error: stopsError },
    { data: areas, error: areasError },
  ] = await Promise.all([
    serviceClient.from('profiles').select('id, role').eq('id', user.id).maybeSingle(),
    serviceClient.from('orders').select('*').eq('id', orderId).maybeSingle(),
    serviceClient
      .from('order_stops')
      .select('pickup_order, umkm_name_snapshot, location_lat_snapshot, location_lng_snapshot')
      .eq('order_id', orderId)
      .order('pickup_order', { ascending: true }),
    serviceClient.from('service_areas').select('*').eq('is_active', true),
  ]);

  if (profileError) {
    return jsonResponse(req, { error: 'Gagal memverifikasi profil pengguna.' }, 500);
  }
  if (orderError) {
    return jsonResponse(req, { error: 'Gagal memuat data pesanan.' }, 500);
  }
  if (stopsError) {
    return jsonResponse(req, { error: 'Gagal memuat data titik jemput UMKM.' }, 500);
  }
  if (areasError) {
    return jsonResponse(req, { error: 'Gagal memuat konfigurasi area layanan aktif.' }, 500);
  }

  if (!profile) {
    return jsonResponse(req, { error: 'Profil pengguna tidak ditemukan.' }, 403);
  }
  if (!order) {
    return jsonResponse(req, { error: 'Pesanan tidak ditemukan.' }, 404);
  }

  // Strictly enforce DB-authoritative role: only 'admin' or 'driver' allowed
  if (profile.role !== 'admin' && profile.role !== 'driver') {
    return jsonResponse(
      req,
      { error: 'Hanya akun driver yang ditugaskan atau Admin yang dapat memverifikasi alamat pesanan.' },
      403
    );
  }
  const isAdmin = profile.role === 'admin';
  const actorRole: 'admin' | 'driver' = isAdmin ? 'admin' : 'driver';

  if ((order.order_type ?? 'regular') !== 'regular') {
    return jsonResponse(req, { error: 'Verifikasi ini hanya berlaku untuk pesanan reguler.' }, 400);
  }
  if (!isAdmin && order.driver_id !== user.id) {
    return jsonResponse(
      req,
      { error: 'Hanya driver yang sedang ditugaskan pada pesanan ini yang dapat memverifikasi alamat.' },
      403
    );
  }
  if (!['driver_assigned', 'heading_to_umkm', 'checking_availability', 'picking_up'].includes(order.status)) {
    return jsonResponse(
      req,
      { error: `Verifikasi alamat tidak dapat dilakukan pada status ${order.status}.` },
      409
    );
  }
  if (order.buyer_price_approved_at || ['pending_verification', 'verified'].includes(order.dp_status ?? '')) {
    return jsonResponse(
      req,
      { error: 'Alamat terkunci karena pembeli sudah menyetujui harga atau proses DP sudah berjalan.' },
      409
    );
  }

  const allStops = (stops ?? []) as StopRow[];
  const validStops: Array<{ lat: number; lng: number; label: string }> = [];
  for (const s of allStops) {
    if (isValidLatLng(s.location_lat_snapshot, s.location_lng_snapshot)) {
      validStops.push({
        lat: s.location_lat_snapshot as number,
        lng: s.location_lng_snapshot as number,
        label: s.umkm_name_snapshot || `Titik Jemput #${s.pickup_order}`,
      });
    }
  }
  const hasCompleteValidStops = allStops.length > 0 && validStops.length === allStops.length;

  const activeAreas = (areas ?? []) as ServiceAreaRow[];
  const hasBuyerPin = isValidLatLng(order.delivery_latitude, order.delivery_longitude);
  const buyerPinLat = hasBuyerPin ? (order.delivery_latitude as number) : null;
  const buyerPinLng = hasBuyerPin ? (order.delivery_longitude as number) : null;

  // Driver MUST submit explicit reportedLatitude & reportedLongitude (no buyer-pin fallback).
  // Admin manual review may fall back to existing order pin coordinates.
  const hasExplicitSubmittedCoords = isValidLatLng(submittedLat, submittedLng);
  const candidateLat = hasExplicitSubmittedCoords
    ? (submittedLat as number)
    : isAdmin
      ? buyerPinLat
      : null;
  const candidateLng = hasExplicitSubmittedCoords
    ? (submittedLng as number)
    : isAdmin
      ? buyerPinLng
      : null;

  const safeDriverLat = isValidLatLng(driverGpsLat, driverGpsLng) ? (driverGpsLat as number) : null;
  const safeDriverLng = isValidLatLng(driverGpsLat, driverGpsLng) ? (driverGpsLng as number) : null;

  const escalate = async (params: {
    result: 'out_of_area' | 'needs_confirmation';
    outcome: Exclude<BackendAuditOutcome, 'in_area' | 'routing_failed'>;
    note: string;
    mismatchMeters: number | null;
  }) => {
    const safeTargetLat = isValidLatLng(candidateLat, candidateLng) ? (candidateLat as number) : null;
    const safeTargetLng = isValidLatLng(candidateLat, candidateLng) ? (candidateLng as number) : null;

    const { data: updated, error: rpcErr } = await serviceClient.rpc(
      'apply_verified_regular_order_address_from_backend',
      {
        p_order_id: orderId,
        p_actor_id: user.id,
        p_actor_role: actorRole,
        p_verification_result: params.result,
        p_note: params.note,
        p_target_latitude: safeTargetLat,
        p_target_longitude: safeTargetLng,
        p_driver_gps_latitude: safeDriverLat,
        p_driver_gps_longitude: safeDriverLng,
        p_driver_gps_accuracy_m: driverGpsAccuracyM,
        p_driver_gps_captured_at: gpsCapturedIso,
        p_pin_mismatch_meters: params.mismatchMeters,
        p_audit_outcome: params.outcome,
        p_backend_route_ok: false,
        p_backend_route_distance_km: null,
        p_backend_route_duration_minutes: null,
      }
    );
    if (rpcErr) {
      return jsonResponse(req, { error: 'Gagal menyimpan hasil eskalasi verifikasi alamat.' }, 500);
    }
    return jsonResponse(req, {
      order: updated,
      verification: {
        result: params.result,
        outcome: params.outcome,
        routingOk: false,
        routeDistanceKm: null,
        message: params.note,
      },
    });
  };

  // 1. Original buyer pin MUST exist; do not perform automated verification without it
  if (buyerPinLat === null || buyerPinLng === null) {
    return await escalate({
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      note: `Pin awal pembeli belum tersedia atau tidak valid. Koordinat tujuan tidak dapat diverifikasi otomatis. ${rawNote ? `Catatan: ${rawNote}` : 'Mohon konfirmasi pembeli atau tinjauan Admin.'}`.trim(),
      mismatchMeters: null,
    });
  }

  // 2. Driver MUST provide explicit reportedLatitude & reportedLongitude (no fallback to buyer pin)
  if (!isAdmin && !hasExplicitSubmittedCoords) {
    return await escalate({
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      note: `Koordinat hasil pemeriksaan aktual dari driver wajib diisi (tidak boleh menggunakan pin awal pembeli secara otomatis). ${rawNote ? `Catatan: ${rawNote}` : 'Mohon ulangi pemeriksaan atau minta konfirmasi pembeli / Admin.'}`.trim(),
      mismatchMeters: null,
    });
  }

  if (!isValidLatLng(candidateLat, candidateLng)) {
    return await escalate({
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      note: rawNote || 'Koordinat tujuan belum tersedia atau tidak valid. Mohon konfirmasi pembeli / tinjauan Admin.',
      mismatchMeters: null,
    });
  }
  const verifiedTargetLat = candidateLat as number;
  const verifiedTargetLng = candidateLng as number;

  // 3. Compare target coordinates against buyer's original pin hint (max 300 m)
  const pinMismatchMeters = Math.round(
    haversineDistanceKm(buyerPinLat, buyerPinLng, verifiedTargetLat, verifiedTargetLng) * 1000
  );
  if (pinMismatchMeters > MAX_PIN_MISMATCH_METERS) {
    return await escalate({
      result: 'needs_confirmation',
      outcome: 'coord_mismatch',
      note: `Koordinat hasil pemeriksaan berbeda ${pinMismatchMeters} m dari pin awal pembeli (batas ${MAX_PIN_MISMATCH_METERS} m). ${rawNote ? `Catatan: ${rawNote}` : 'Perlu konfirmasi pembeli atau tinjauan Admin.'}`,
      mismatchMeters: pinMismatchMeters,
    });
  }

  // 4. Require active service areas configured on server
  if (activeAreas.length === 0) {
    return await escalate({
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      note: 'Belum ada konfigurasi area layanan aktif di server. Menunggu tinjauan Admin.',
      mismatchMeters: pinMismatchMeters,
    });
  }

  // 5. Validate ALL pickup stops exist, have valid coords, AND lie inside active service_areas
  if (!hasCompleteValidStops) {
    return await escalate({
      result: 'needs_confirmation',
      outcome: 'needs_buyer_confirmation',
      note:
        allStops.length === 0
          ? 'Pesanan tidak memiliki titik jemput UMKM. Menunggu tinjauan Admin.'
          : 'Sebagian koordinat titik jemput UMKM hilang atau tidak valid. Pesanan tidak dapat diverifikasi otomatis dan diteruskan ke Admin.',
      mismatchMeters: pinMismatchMeters,
    });
  }

  const outOfAreaStop = validStops.find(
    (s) => !findMatchingServiceArea(s.lat, s.lng, activeAreas)
  );
  if (outOfAreaStop) {
    return await escalate({
      result: 'out_of_area',
      outcome: 'out_of_area',
      note: `Titik jemput "${outOfAreaStop.label}" berada di luar seluruh area layanan aktif. Pembelian dikunci dan diteruskan ke Admin.${rawNote ? ` Catatan: ${rawNote}` : ''}`,
      mismatchMeters: pinMismatchMeters,
    });
  }

  // 6. Validate driver device GPS evidence (supporting evidence only, NOT absolute anti-spoofing).
  //    Distinguish proximity to pickup UMKM vs proximity to buyer's delivery address:
  //    being near an UMKM does NOT prove the buyer's delivery address was checked.
  const nowMs = Date.now();
  let distToDeliveryM: number | null = null;
  let nearestStopM: number | null = null;

  if (!isAdmin) {
    if (
      safeDriverLat === null ||
      safeDriverLng === null ||
      driverGpsTimestampMs === null ||
      gpsCapturedIso === null ||
      driverGpsAccuracyM === null
    ) {
      return await escalate({
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        note: `Bukti GPS perangkat driver tidak lengkap (wajib koordinat, waktu, dan akurasi). ${rawNote ? `Catatan: ${rawNote}` : 'Diteruskan ke konfirmasi pembeli / Admin.'}`,
        mismatchMeters: pinMismatchMeters,
      });
    }

    const gpsAgeMs = nowMs - driverGpsTimestampMs;
    if (gpsAgeMs > MAX_GPS_AGE_MS || gpsAgeMs < -MAX_GPS_FUTURE_SKEW_MS) {
      return await escalate({
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        note: 'Timestamp lokasi GPS perangkat driver kedaluwarsa (> 10 menit) atau di masa depan (> 2 menit). Perlu pemeriksaan ulang atau tinjauan Admin.',
        mismatchMeters: pinMismatchMeters,
      });
    }
    if (driverGpsAccuracyM > MAX_GPS_ACCURACY_METERS) {
      return await escalate({
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        note: `Akurasi GPS perangkat driver terlalu rendah (${Math.round(driverGpsAccuracyM)} m > ${MAX_GPS_ACCURACY_METERS} m). Diteruskan untuk konfirmasi pembeli / Admin.`,
        mismatchMeters: pinMismatchMeters,
      });
    }

    distToDeliveryM = Math.round(
      haversineDistanceKm(safeDriverLat, safeDriverLng, verifiedTargetLat, verifiedTargetLng) * 1000
    );
    nearestStopM = Math.min(
      ...validStops.map((s) =>
        Math.round(haversineDistanceKm(safeDriverLat, safeDriverLng, s.lat, s.lng) * 1000)
      )
    );

    if (distToDeliveryM > MAX_DRIVER_DISTANCE_FROM_DELIVERY_METERS) {
      const nearPickupOnly = nearestStopM <= MAX_DRIVER_DISTANCE_FROM_STOP_METERS;
      return await escalate({
        result: 'needs_confirmation',
        outcome: 'driver_gps_invalid',
        note: nearPickupOnly
          ? `GPS perangkat driver berada di dekat titik jemput UMKM (${nearestStopM} m), namun masih jauh dari alamat tujuan pembeli (${distToDeliveryM} m > ${MAX_DRIVER_DISTANCE_FROM_DELIVERY_METERS} m). Bukti di UMKM belum membuktikan alamat tujuan telah diperiksa — perlu konfirmasi pembeli atau tinjauan Admin.`
          : `Lokasi GPS perangkat driver terlalu jauh dari alamat tujuan pembeli (${distToDeliveryM} m) maupun titik jemput UMKM (${nearestStopM} m). Perlu konfirmasi pembeli atau tinjauan Admin.`,
        mismatchMeters: pinMismatchMeters,
      });
    }
  }

  // 7. Validate delivery destination against active public.service_areas
  const matchedArea = findMatchingServiceArea(verifiedTargetLat, verifiedTargetLng, activeAreas);
  if (!matchedArea) {
    return await escalate({
      result: 'out_of_area',
      outcome: 'out_of_area',
      note: `Koordinat alamat tujuan berada di luar seluruh area layanan aktif. ${rawNote ? `Catatan: ${rawNote}` : ''}`.trim(),
      mismatchMeters: pinMismatchMeters,
    });
  }

  // 8. Fetch real road distance strictly from allowlisted backend OSRM (never use Haversine)
  const osrmRes = await fetchBackendOsrmRoute(
    validStops.map((s) => ({ lat: s.lat, lng: s.lng })),
    { lat: verifiedTargetLat, lng: verifiedTargetLng },
    osrmBaseUrl,
    ALLOWED_OSRM_HOSTS
  );

  const proximityNote =
    distToDeliveryM !== null
      ? ` (GPS pendukung: ${distToDeliveryM} m dari tujuan, ${nearestStopM ?? '—'} m dari UMKM terdekat)`
      : ' (jalur peninjauan manual Admin)';

  const noteWithRouting = osrmRes.ok
    ? rawNote ||
      `Terverifikasi backend dalam area "${matchedArea.name}" dengan rute OSRM backend (${osrmRes.distanceKm} km)${proximityNote}.`
    : `Seluruh titik jemput & tujuan dalam area "${matchedArea.name}", tetapi routing OSRM backend gagal: ${osrmRes.reason} Ongkir dikosongkan dan diteruskan ke Admin.${rawNote ? ` Catatan: ${rawNote}` : ''}`;

  const auditOutcome: Extract<BackendAuditOutcome, 'in_area' | 'routing_failed'> = osrmRes.ok
    ? 'in_area'
    : 'routing_failed';

  const { data: updated, error: rpcErr } = await serviceClient.rpc(
    'apply_verified_regular_order_address_from_backend',
    {
      p_order_id: orderId,
      p_actor_id: user.id,
      p_actor_role: actorRole,
      p_verification_result: 'verified_in_area',
      p_note: noteWithRouting,
      p_target_latitude: verifiedTargetLat,
      p_target_longitude: verifiedTargetLng,
      p_driver_gps_latitude: safeDriverLat,
      p_driver_gps_longitude: safeDriverLng,
      p_driver_gps_accuracy_m: driverGpsAccuracyM,
      p_driver_gps_captured_at: gpsCapturedIso,
      p_pin_mismatch_meters: pinMismatchMeters,
      p_audit_outcome: auditOutcome,
      p_backend_route_ok: osrmRes.ok,
      p_backend_route_distance_km: osrmRes.ok ? osrmRes.distanceKm : null,
      p_backend_route_duration_minutes: osrmRes.ok ? osrmRes.durationMinutes : null,
    }
  );

  if (rpcErr) {
    return jsonResponse(req, { error: 'Gagal menyimpan hasil verifikasi backend ke database.' }, 500);
  }

  return jsonResponse(req, {
    order: updated,
    verification: {
      result: 'verified_in_area',
      outcome: auditOutcome,
      routingOk: osrmRes.ok,
      matchedServiceAreaName: matchedArea.name,
      routeDistanceKm: osrmRes.ok ? osrmRes.distanceKm : null,
      distanceFromDeliveryMeters: distToDeliveryM,
      distanceFromNearestStopMeters: nearestStopM,
      message: noteWithRouting,
    },
  });
});
