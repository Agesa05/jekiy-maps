export interface RouteWaypoint {
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  label: string;
}

export interface RouteLegEstimate {
  fromLabel: string;
  toLabel: string;
  distanceKm: number;
  durationMinutes: number;
}

export type RouteCalculationResult =
  | {
      status: 'calculated';
      provider: 'osrm_osm';
      totalDistanceKm: number;
      totalDurationMinutes: number;
      legs: RouteLegEstimate[];
      /** Polyline coordinates formatted as [latitude, longitude] for Leaflet */
      geometryLatLng: Array<[number, number]>;
    }
  | {
      status: 'missing_coordinates';
      message: string;
    }
  | {
      status: 'failed';
      message: string;
    };

interface OsrmLeg {
  distance?: number;
  duration?: number;
}

interface OsrmRoute {
  distance?: number;
  duration?: number;
  legs?: OsrmLeg[];
  geometry?: {
    type?: string;
    coordinates?: Array<[number, number]>;
  };
}

interface OsrmResponse {
  code?: string;
  message?: string;
  routes?: OsrmRoute[];
}

const OSRM_BASE_URL = 'https://router.project-osrm.org/route/v1/driving';
const MIN_ROUTING_INTERVAL_MS = 1000;
const ROUTING_TIMEOUT_MS = 10000;

let lastRoutingCallMs = 0;
const routeCache = new Map<string, Extract<RouteCalculationResult, { status: 'calculated' }>>();

function isValidLatLng(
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

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Permintaan dibatalkan.', 'AbortError'));
      return;
    }
    const id = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(id);
      reject(new DOMException('Permintaan dibatalkan.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Calculates real road driving distance via OpenStreetMap-based OSRM routing.
 * - Single UMKM: UMKM -> Buyer
 * - Multiple UMKM: UMKM 1 -> UMKM 2 -> ... -> Buyer
 *
 * Strictly NEVER falls back to straight-line Haversine distance when routing fails
 * or when coordinates are missing.
 */
export async function calculateOsmRoadRoute(
  umkmWaypoints: RouteWaypoint[],
  buyerWaypoint: RouteWaypoint,
  externalSignal?: AbortSignal
): Promise<RouteCalculationResult> {
  if (umkmWaypoints.length === 0) {
    return {
      status: 'missing_coordinates',
      message: 'Pilih minimal satu Mitra UMKM JEKIY untuk menghitung rute pengiriman.',
    };
  }

  for (const stop of umkmWaypoints) {
    if (!isValidLatLng(stop.latitude, stop.longitude)) {
      return {
        status: 'missing_coordinates',
        message: `Koordinat lokasi untuk "${stop.label}" belum tersedia. Ongkir belum dapat dihitung otomatis—silakan konfirmasi melalui Admin JEKIY.`,
      };
    }
  }

  if (!isValidLatLng(buyerWaypoint.latitude, buyerWaypoint.longitude)) {
    return {
      status: 'missing_coordinates',
      message:
        'Titik koordinat alamat pembeli belum ditentukan. Silakan pilih alamat pengantaran pada peta atau konfirmasi melalui Admin JEKIY.',
    };
  }

  const orderedPoints = [...umkmWaypoints, buyerWaypoint];

  // OSRM strictly expects lon,lat ordering
  const coordPath = orderedPoints
    .map((p) => `${Number(p.longitude).toFixed(6)},${Number(p.latitude).toFixed(6)}`)
    .join(';');

  const cached = routeCache.get(coordPath);
  if (cached) {
    return cached;
  }

  const waitTime = Math.max(0, lastRoutingCallMs + MIN_ROUTING_INTERVAL_MS - Date.now());
  if (waitTime > 0 && typeof window !== 'undefined') {
    await waitMs(waitTime, externalSignal);
  }

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  const timeoutId =
    typeof window !== 'undefined'
      ? window.setTimeout(() => controller.abort(), ROUTING_TIMEOUT_MS)
      : undefined;

  try {
    lastRoutingCallMs = Date.now();
    const url = new URL(`${OSRM_BASE_URL}/${coordPath}`);
    url.searchParams.set('overview', 'full');
    url.searchParams.set('geometries', 'geojson');
    url.searchParams.set('steps', 'false');

    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      return {
        status: 'failed',
        message:
          'Ongkir belum dapat dihitung karena layanan rute jalan OpenStreetMap tidak merespons. Silakan konfirmasi melalui Admin JEKIY.',
      };
    }

    const data = (await response.json()) as OsrmResponse;
    const primaryRoute = data.routes?.[0];
    if (
      data.code !== 'Ok' ||
      !primaryRoute ||
      typeof primaryRoute.distance !== 'number' ||
      !Number.isFinite(primaryRoute.distance)
    ) {
      return {
        status: 'failed',
        message:
          'Rute jalan antar titik tidak ditemukan oleh layanan OpenStreetMap. Ongkir belum dapat dihitung otomatis—silakan konfirmasi melalui Admin JEKIY.',
      };
    }

    const legs: RouteLegEstimate[] = (primaryRoute.legs ?? []).map((leg, idx) => ({
      fromLabel: orderedPoints[idx]?.label ?? `Titik ${idx + 1}`,
      toLabel: orderedPoints[idx + 1]?.label ?? `Titik ${idx + 2}`,
      distanceKm: Number(((leg.distance ?? 0) / 1000).toFixed(3)),
      durationMinutes: Number(((leg.duration ?? 0) / 60).toFixed(1)),
    }));

    const geometryLatLng: Array<[number, number]> = (
      primaryRoute.geometry?.coordinates ?? []
    )
      .filter((pair) => Array.isArray(pair) && pair.length >= 2)
      .map(([lon, lat]) => [lat, lon]);

    const result: Extract<RouteCalculationResult, { status: 'calculated' }> = {
      status: 'calculated',
      provider: 'osrm_osm',
      totalDistanceKm: Number((primaryRoute.distance / 1000).toFixed(3)),
      totalDurationMinutes: Number(((primaryRoute.duration ?? 0) / 60).toFixed(1)),
      legs,
      geometryLatLng,
    };

    if (routeCache.size >= 40) {
      const oldest = routeCache.keys().next().value;
      if (oldest) routeCache.delete(oldest);
    }
    routeCache.set(coordPath, result);
    return result;
  } catch (err) {
    if (externalSignal?.aborted) {
      throw err;
    }
    return {
      status: 'failed',
      message:
        'Ongkir belum dapat dihitung karena koneksi ke layanan rute jalan terganggu. Silakan coba lagi atau konfirmasi melalui Admin JEKIY.',
    };
  } finally {
    if (timeoutId !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(timeoutId);
    }
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}
