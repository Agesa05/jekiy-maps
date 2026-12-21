export const OFFER_TIMEOUT_SECONDS = 90;

export interface CoordinatePoint {
  lat: number | null | undefined;
  lng: number | null | undefined;
  pickupOrder?: number;
}

export interface DispatchCandidateDriver {
  driverId: string;
  fullName: string;
  availabilityStatus: 'available' | 'busy' | 'offline';
  latitude: number | null;
  longitude: number | null;
  hasActiveOrderOrOffer: boolean;
  updatedAt: string;
}

export interface SelectedDriverMatch {
  driver: DispatchCandidateDriver;
  scoreKm: number | null;
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in kilometers.
 * Mirrors public.haversine_distance_km in migration 011.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6371.0;
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.asin(Math.min(1, Math.sqrt(a)));
  return R * c;
}

/**
 * Scores a driver's distance across ALL UMKM stops on an order:
 * average of (distance to first pickup stop) and (mean distance to all stops).
 * Mirrors public.dispatch_order_to_nearest_driver in migration 011.
 */
export function calculateMultiStopDriverScoreKm(
  driverLat: number | null | undefined,
  driverLng: number | null | undefined,
  stops: CoordinatePoint[],
): number | null {
  if (
    driverLat === null ||
    driverLat === undefined ||
    driverLng === null ||
    driverLng === undefined ||
    Number.isNaN(driverLat) ||
    Number.isNaN(driverLng)
  ) {
    return null;
  }

  const validStops = stops
    .filter(
      (s): s is { lat: number; lng: number; pickupOrder?: number } =>
        s.lat !== null &&
        s.lat !== undefined &&
        s.lng !== null &&
        s.lng !== undefined &&
        !Number.isNaN(s.lat) &&
        !Number.isNaN(s.lng),
    )
    .sort((a, b) => (a.pickupOrder ?? 1) - (b.pickupOrder ?? 1));

  if (validStops.length === 0) {
    return null;
  }

  const distances = validStops.map((s) => haversineDistanceKm(driverLat, driverLng, s.lat, s.lng));
  const firstStopDist = distances[0];
  const avgDist = distances.reduce((sum, d) => sum + d, 0) / distances.length;
  return Math.round(((firstStopDist + avgDist) / 2) * 1000) / 1000;
}

/**
 * Pure reference selector matching SQL dispatch_order_to_nearest_driver logic.
 * Excludes offline/busy drivers, drivers with active orders/offers, and previously rejected/expired drivers.
 */
export function selectNearestAvailableDriver(
  drivers: DispatchCandidateDriver[],
  stops: CoordinatePoint[],
  excludedDriverIds: Iterable<string> = [],
): SelectedDriverMatch | null {
  const excluded = new Set(excludedDriverIds);

  const eligible = drivers
    .filter(
      (d) =>
        d.availabilityStatus === 'available' &&
        !d.hasActiveOrderOrOffer &&
        !excluded.has(d.driverId),
    )
    .map((driver) => ({
      driver,
      scoreKm: calculateMultiStopDriverScoreKm(driver.latitude, driver.longitude, stops),
    }));

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    const aHasGps = a.scoreKm !== null;
    const bHasGps = b.scoreKm !== null;
    if (aHasGps !== bHasGps) return aHasGps ? -1 : 1;
    if (a.scoreKm !== null && b.scoreKm !== null && a.scoreKm !== b.scoreKm) {
      return a.scoreKm - b.scoreKm;
    }
    return new Date(b.driver.updatedAt).getTime() - new Date(a.driver.updatedAt).getTime();
  });

  return eligible[0];
}
