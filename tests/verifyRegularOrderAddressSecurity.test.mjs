import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  BACKEND_ALLOWED_AUDIT_OUTCOMES,
  DEFAULT_ALLOWED_OSRM_HOSTS,
  MAX_GPS_ACCURACY_METERS,
  MAX_GPS_AGE_MS,
  MAX_GPS_FUTURE_SKEW_MS,
  evaluateDriverVerificationEvidence,
  getRegularPurchaseLockReason,
  isConsistentBackendAuditOutcome,
  safeTimestampToIso,
  validateOsrmBaseUrl,
  validateOsrmResponsePayload,
  validatePickupStops,
} from '../src/lib/regularAddressVerification.ts';
import { calculateDpBreakdown, canDriverPurchaseProducts } from '../src/lib/dp.ts';
import { isExceptionOrder } from '../src/lib/orderStatus.ts';

const ACTIVE_AREAS = [
  {
    id: 'area-central',
    name: 'Pusat Kota JEKIY',
    center_latitude: -6.2,
    center_longitude: 106.816666,
    radius_km: 10,
    is_active: true,
    priority: 1,
  },
];

const INSIDE_UMKM_1 = { lat: -6.205, lng: 106.82 };
const INSIDE_UMKM_2 = { lat: -6.208, lng: 106.826 };
const OUTSIDE_UMKM = { lat: -6.9175, lng: 107.6191 }; // Bandung
const INSIDE_DELIVERY = { lat: -6.215, lng: 106.835 };
const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');

test('G1. Driver tidak mengirim reportedLatitude/reportedLongitude -> ditolak & dieskalasi (tanpa fallback pin pembeli)', () => {
  const missingBoth = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: null, lng: null },
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 15,
      timestampMs: NOW_MS - 5_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(missingBoth.authorized, true);
  assert.equal(missingBoth.result, 'needs_confirmation');
  assert.equal(missingBoth.outcome, 'needs_buyer_confirmation');
  assert.match(missingBoth.reason, /wajib diisi/i);

  const missingLng = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: INSIDE_DELIVERY.lat, lng: null },
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 15,
      timestampMs: NOW_MS - 5_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(missingLng.result, 'needs_confirmation');
  assert.equal(missingLng.outcome, 'needs_buyer_confirmation');
});

test('G2. Admin melalui jalur manual tetap berjalan (boleh fallback pin pesanan tanpa GPS driver)', () => {
  const adminManual = evaluateDriverVerificationEvidence({
    actorRole: 'admin',
    actorId: 'admin-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: null, lng: null },
    pickupStops: [INSIDE_UMKM_1, INSIDE_UMKM_2],
    driverGps: null,
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(adminManual.authorized, true);
  assert.equal(adminManual.result, 'verified_in_area');
  assert.equal(adminManual.outcome, 'in_area');
  assert.equal(adminManual.matchedArea?.id, 'area-central');
});

test('G3. Kontrak konsistensi p_audit_outcome (in_area, routing_failed, dan penolakan nilai tidak konsisten)', () => {
  assert.deepEqual(
    [...BACKEND_ALLOWED_AUDIT_OUTCOMES].sort(),
    [
      'coord_mismatch',
      'driver_gps_invalid',
      'in_area',
      'needs_buyer_confirmation',
      'out_of_area',
      'routing_failed',
    ].sort()
  );

  // Diterima
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'verified_in_area',
      auditOutcome: 'in_area',
      backendRouteOk: true,
    }),
    true
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'verified_in_area',
      auditOutcome: 'routing_failed',
      backendRouteOk: false,
    }),
    true
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'out_of_area',
      auditOutcome: 'out_of_area',
      backendRouteOk: false,
    }),
    true
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'needs_confirmation',
      auditOutcome: 'coord_mismatch',
      backendRouteOk: false,
    }),
    true
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'needs_confirmation',
      auditOutcome: 'driver_gps_invalid',
      backendRouteOk: false,
    }),
    true
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'needs_confirmation',
      auditOutcome: 'needs_buyer_confirmation',
      backendRouteOk: false,
    }),
    true
  );

  // Ditolak karena kontradiktif atau tidak dikenal
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'verified_in_area',
      auditOutcome: 'in_area',
      backendRouteOk: false,
    }),
    false
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'verified_in_area',
      auditOutcome: 'routing_failed',
      backendRouteOk: true,
    }),
    false
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'out_of_area',
      auditOutcome: 'in_area',
      backendRouteOk: false,
    }),
    false
  );
  assert.equal(
    isConsistentBackendAuditOutcome({
      verificationResult: 'needs_confirmation',
      auditOutcome: 'unknown_outcome',
      backendRouteOk: false,
    }),
    false
  );
});

test('G4. Profil buyer/customer tidak boleh bertindak sebagai driver', () => {
  for (const role of ['buyer', 'customer', 'merchant', null]) {
    const res = evaluateDriverVerificationEvidence({
      actorRole: role,
      actorId: 'buyer-1',
      assignedDriverId: 'buyer-1', // bahkan jika dimanipulasi cocok
      buyerPin: INSIDE_DELIVERY,
      submittedTarget: INSIDE_DELIVERY,
      pickupStops: [INSIDE_UMKM_1],
      driverGps: {
        latitude: INSIDE_DELIVERY.lat,
        longitude: INSIDE_DELIVERY.lng,
        accuracyMeters: 10,
        timestampMs: NOW_MS - 5_000,
      },
      activeAreas: ACTIVE_AREAS,
      nowMs: NOW_MS,
    });
    assert.equal(res.authorized, false);
    assert.equal(res.outcome, 'unauthorized');
  }
});

test('G5. Driver yang tidak ditugaskan tidak boleh memverifikasi pesanan', () => {
  const otherDriver = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-2',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 10,
      timestampMs: NOW_MS - 5_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(otherDriver.authorized, false);
  assert.equal(otherDriver.outcome, 'unauthorized');
});

test('G6. Satu titik jemput UMKM di luar area layanan -> eskalasi out_of_area', () => {
  const res = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1, OUTSIDE_UMKM],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 15,
      timestampMs: NOW_MS - 5_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(res.authorized, true);
  assert.equal(res.result, 'out_of_area');
  assert.equal(res.outcome, 'out_of_area');
  assert.equal(res.matchedArea, null);
});

test('G7. Semua titik jemput & tujuan dalam area aktif + GPS valid dekat tujuan -> alur boleh lanjut', () => {
  const nearUmkmOnly = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1, INSIDE_UMKM_2],
    driverGps: {
      latitude: INSIDE_UMKM_1.lat,
      longitude: INSIDE_UMKM_1.lng,
      accuracyMeters: 15,
      timestampMs: NOW_MS - 5_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(nearUmkmOnly.result, 'needs_confirmation');
  assert.equal(nearUmkmOnly.outcome, 'driver_gps_invalid');

  const ok = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: INSIDE_DELIVERY.lat + 0.0005, lng: INSIDE_DELIVERY.lng },
    pickupStops: [INSIDE_UMKM_1, INSIDE_UMKM_2],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat + 0.0003,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 20,
      timestampMs: NOW_MS - 15_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(ok.authorized, true);
  assert.equal(ok.result, 'verified_in_area');
  assert.equal(ok.outcome, 'in_area');
  assert.equal(ok.matchedArea?.id, 'area-central');
});

test('G8. Routing OSRM gagal -> tidak ada ongkir final (null) & pembelian terkunci', () => {
  // Respons OSRM rusak / durasi hilang / leg kurang / jarak tidak konsisten ditolak
  assert.equal(
    validateOsrmResponsePayload(
      { code: 'Ok', routes: [{ distance: 2600, legs: [{ distance: 2600, duration: 480 }] }] },
      [INSIDE_UMKM_1],
      INSIDE_DELIVERY
    ).ok,
    false
  );
  assert.equal(
    validateOsrmResponsePayload(
      { code: 'Ok', routes: [{ distance: 3200, duration: 600, legs: [{ distance: 3200, duration: 600 }] }] },
      [INSIDE_UMKM_1, INSIDE_UMKM_2],
      INSIDE_DELIVERY
    ).ok,
    false
  );
  assert.equal(
    validateOsrmResponsePayload(
      {
        code: 'Ok',
        routes: [
          {
            distance: 3200,
            duration: 600,
            legs: [
              { distance: 500, duration: 120 },
              { distance: 1000, duration: 240 },
            ],
          },
        ],
      },
      [INSIDE_UMKM_1, INSIDE_UMKM_2],
      INSIDE_DELIVERY
    ).ok,
    false
  );

  const lockedOnRoutingFail = {
    order_type: 'regular',
    address_verification_status: 'verified_in_area',
    service_area_status: 'inside',
    service_area_review_status: 'not_required',
    routing_status: 'failed',
    routing_provider: null,
    route_distance_km: null,
    total_shipping_fee: null,
    buyer_price_approved_at: '2026-12-22T12:00:00Z',
    dp_required: false,
    dp_status: 'not_required',
  };
  assert.equal(lockedOnRoutingFail.total_shipping_fee, null);
  assert.equal(canDriverPurchaseProducts(lockedOnRoutingFail), false);
  assert.ok(getRegularPurchaseLockReason(lockedOnRoutingFail));
});

test('G9. Pembeli belum menyetujui harga/ongkir -> pembelian terkunci', () => {
  const unapproved = {
    order_type: 'regular',
    address_verification_status: 'verified_in_area',
    service_area_status: 'inside',
    service_area_review_status: 'not_required',
    routing_status: 'calculated',
    routing_provider: 'osrm_osm_backend',
    route_distance_km: 2.8,
    total_shipping_fee: 10000,
    buyer_price_approved_at: null,
    dp_required: false,
    dp_status: 'not_required',
  };
  assert.equal(canDriverPurchaseProducts(unapproved), false);
  assert.ok(getRegularPurchaseLockReason(unapproved));

  assert.equal(
    canDriverPurchaseProducts({ ...unapproved, buyer_price_approved_at: '2026-12-22T12:10:00Z' }),
    true
  );
});

test('G10. Aturan DP 70% (> Rp30.000 tidak termasuk ongkir) & Jastip Custom tetap utuh', () => {
  const eq30k = calculateDpBreakdown(30000, 15000);
  assert.equal(eq30k.dpRequired, false);
  assert.equal(eq30k.dpAmount, 0);

  const gt30k = calculateDpBreakdown(35000, 20000);
  assert.equal(gt30k.dpRequired, true);
  assert.equal(gt30k.dpAmount, Math.round(35000 * 0.7));

  const jastip = {
    order_type: 'custom_jastip',
    address_verification_status: null,
    buyer_price_approved_at: null,
    dp_required: true,
    dp_status: 'awaiting_payment',
  };
  assert.equal(canDriverPurchaseProducts(jastip), false);
  assert.equal(
    canDriverPurchaseProducts({
      ...jastip,
      buyer_price_approved_at: '2026-12-22T12:15:00Z',
    }),
    false
  );
  assert.equal(
    canDriverPurchaseProducts({
      ...jastip,
      buyer_price_approved_at: '2026-12-22T12:15:00Z',
      dp_status: 'verified',
    }),
    true
  );
});

test('Keamanan tambahan: GPS driver tidak lengkap, timestamp ekstrem, pin pembeli kosong, & allowlist OSRM', () => {
  const nullAccuracy = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: null,
      timestampMs: NOW_MS - 10_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(nullAccuracy.outcome, 'driver_gps_invalid');

  const highAcc = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: MAX_GPS_ACCURACY_METERS + 1,
      timestampMs: NOW_MS - 10_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(highAcc.outcome, 'driver_gps_invalid');

  assert.equal(safeTimestampToIso(1e20), null);
  assert.equal(safeTimestampToIso(-1e20), null);
  assert.equal(safeTimestampToIso(Number.NaN), null);
  assert.equal(safeTimestampToIso(Date.UTC(1990, 0, 1)), null);
  assert.equal(safeTimestampToIso(NOW_MS), '2026-12-22T12:00:00.000Z');

  const stale = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 20,
      timestampMs: NOW_MS - MAX_GPS_AGE_MS - 1,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(stale.outcome, 'driver_gps_invalid');

  const future = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 20,
      timestampMs: NOW_MS + MAX_GPS_FUTURE_SKEW_MS + 1,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(future.outcome, 'driver_gps_invalid');

  const missingBuyerPin = evaluateDriverVerificationEvidence({
    buyerPin: { lat: null, lng: null },
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 15,
      timestampMs: NOW_MS - 5_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(missingBuyerPin.outcome, 'needs_buyer_confirmation');

  assert.equal(validatePickupStops([]).ok, false);
  assert.equal(validatePickupStops([INSIDE_UMKM_1, { lat: null, lng: 106.826 }]).ok, false);

  assert.equal(
    validateOsrmBaseUrl('https://router.project-osrm.org/route/v1/driving', DEFAULT_ALLOWED_OSRM_HOSTS).ok,
    true
  );
  assert.equal(validateOsrmBaseUrl('http://router.project-osrm.org/route/v1/driving').ok, false);
  assert.equal(validateOsrmBaseUrl('https://attacker.example.com/route/v1/driving').ok, false);
  assert.equal(validateOsrmBaseUrl('https://user:pass@router.project-osrm.org/route/v1/driving').ok, false);
  assert.equal(validateOsrmBaseUrl('https://router.project-osrm.org:8443/route/v1/driving').ok, false);
  assert.equal(validateOsrmBaseUrl('https://10.0.0.1/route/v1/driving', ['10.0.0.1']).ok, false);
  assert.equal(validateOsrmBaseUrl('https://router.project-osrm.org/route/v1/driving?foo=bar').ok, false);
  assert.equal(validateOsrmBaseUrl('https://router.project-osrm.org/table/v1/driving').ok, false);
});

test('Audit statis kontrak Edge Function & RPC SQL Migration 014', () => {
  const edgePath = path.resolve('supabase/functions/verify-regular-order-address/index.ts');
  const sqlPath = path.resolve('supabase/migrations/014_atomic_regular_order_creation.sql');
  const edgeCode = fs.readFileSync(edgePath, 'utf8');
  const sqlCode = fs.readFileSync(sqlPath, 'utf8');

  // Edge Function checks (A-E)
  assert.match(edgeCode, /profile\.role !== 'admin' && profile\.role !== 'driver'/);
  assert.match(edgeCode, /const isAdmin = profile\.role === 'admin'/);
  assert.match(edgeCode, /if \(!isAdmin && order\.driver_id !== user\.id\)/);
  assert.match(edgeCode, /!isAdmin && !hasExplicitSubmittedCoords/);
  assert.match(edgeCode, /distToDeliveryM > MAX_DRIVER_DISTANCE_FROM_DELIVERY_METERS/);
  assert.match(edgeCode, /redirect:\s*'manual'/);
  assert.match(edgeCode, /if \(res\.status >= 300 && res\.status < 400\)/);
  assert.match(edgeCode, /if \(profileError\)/);
  assert.match(edgeCode, /if \(orderError\)/);
  assert.match(edgeCode, /if \(stopsError\)/);
  assert.match(edgeCode, /if \(areasError\)/);
  assert.match(edgeCode, /safeTimestampToIso/);
  assert.match(edgeCode, /driverGpsAccuracyM === null/);
  assert.match(edgeCode, /OSRM_ALLOWED_HOSTS/);

  // SQL RPC checks (A-E)
  assert.match(sqlCode, /'address_routing_failed'/);
  assert.match(sqlCode, /v_db_role NOT IN \('admin', 'driver'\)/);
  assert.match(sqlCode, /p_actor_role IS NOT NULL AND p_actor_role <> v_db_role/);
  assert.match(sqlCode, /v_role = 'driver' AND v_order\.driver_id IS DISTINCT FROM p_actor_id/);
  assert.match(sqlCode, /v_out_of_area_stop_name/);
  assert.match(sqlCode, /v_valid_stops <> v_total_stops/);
  assert.match(sqlCode, /p_audit_outcome NOT IN \([\s\S]*'in_area'[\s\S]*'routing_failed'[\s\S]*\)/);
  assert.match(sqlCode, /p_backend_route_duration_minutes IS NOT NULL/);
  assert.match(sqlCode, /REVOKE ALL ON FUNCTION public\.apply_verified_regular_order_address_from_backend[\s\S]*FROM PUBLIC, anon, authenticated;/);
  assert.match(sqlCode, /GRANT EXECUTE ON FUNCTION public\.apply_verified_regular_order_address_from_backend[\s\S]*TO service_role;/);
});

test('Final Audit: Jalur eskalasi driver tetap aman meski GPS NULL/parsial/tidak akurat/jauh', () => {
  // 1. GPS sepenuhnya NULL -> driver_gps_invalid
  const nullGps = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: null,
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(nullGps.authorized, true);
  assert.equal(nullGps.result, 'needs_confirmation');
  assert.equal(nullGps.outcome, 'driver_gps_invalid');

  // 2. GPS parsial (lat/lng ada, akurasi & timestamp null) -> driver_gps_invalid
  const partialGps = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: null,
      timestampMs: null,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(partialGps.result, 'needs_confirmation');
  assert.equal(partialGps.outcome, 'driver_gps_invalid');

  // 3. Akurasi ekstrem > 999999.99 (risiko overflow numeric(8,2)) -> driver_gps_invalid tanpa crash
  const extremeAcc = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 2_500_000,
      timestampMs: NOW_MS - 1_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(extremeAcc.result, 'needs_confirmation');
  assert.equal(extremeAcc.outcome, 'driver_gps_invalid');

  // 4. Pin pembeli kosong + GPS null -> needs_buyer_confirmation
  const missingPinAndGps = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: { lat: null, lng: null },
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: null,
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(missingPinAndGps.result, 'needs_confirmation');
  assert.equal(missingPinAndGps.outcome, 'needs_buyer_confirmation');

  // 5. Beda koordinat > 300 m -> coord_mismatch (meski GPS driver null)
  const mismatch = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: INSIDE_DELIVERY.lat + 0.005, lng: INSIDE_DELIVERY.lng },
    pickupStops: [INSIDE_UMKM_1],
    driverGps: null,
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(mismatch.result, 'needs_confirmation');
  assert.equal(mismatch.outcome, 'coord_mismatch');
  assert.ok((mismatch.pinMismatchMeters ?? 0) > 300);

  // 6. Tidak ada area layanan aktif -> needs_buyer_confirmation (graceful escalation)
  const noActiveAreas = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: null,
    activeAreas: [],
    nowMs: NOW_MS,
  });
  assert.equal(noActiveAreas.result, 'needs_confirmation');
  assert.equal(noActiveAreas.outcome, 'needs_buyer_confirmation');

  // 7a. Tujuan di luar area + GPS driver valid di dekat tujuan -> out_of_area
  const outOfArea = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: OUTSIDE_UMKM,
    submittedTarget: OUTSIDE_UMKM,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: OUTSIDE_UMKM.lat,
      longitude: OUTSIDE_UMKM.lng,
      accuracyMeters: 20,
      timestampMs: NOW_MS - 1_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(outOfArea.result, 'out_of_area');
  assert.equal(outOfArea.outcome, 'out_of_area');

  // 7b. Titik jemput di luar area + GPS driver NULL -> tetap dieskalasi out_of_area
  const outOfAreaStopNullGps = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [OUTSIDE_UMKM],
    driverGps: null,
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(outOfAreaStopNullGps.result, 'out_of_area');
  assert.equal(outOfAreaStopNullGps.outcome, 'out_of_area');

  // 7c. Tujuan di luar area + GPS driver jauh -> tetap dieskalasi sebagai driver_gps_invalid (tidak pernah lolos)
  const outOfAreaFarGps = evaluateDriverVerificationEvidence({
    actorRole: 'driver',
    actorId: 'driver-1',
    assignedDriverId: 'driver-1',
    buyerPin: OUTSIDE_UMKM,
    submittedTarget: OUTSIDE_UMKM,
    pickupStops: [INSIDE_UMKM_1],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 20,
      timestampMs: NOW_MS - 1_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(outOfAreaFarGps.result, 'needs_confirmation');
  assert.equal(outOfAreaFarGps.outcome, 'driver_gps_invalid');
});

test('Final Audit: isExceptionOrder menangkap routing_status failed walau review_status not_required', () => {
  assert.equal(
    isExceptionOrder({
      status: 'checking_availability',
      address_verification_status: 'verified_in_area',
      service_area_review_status: 'not_required',
      routing_status: 'failed',
      issue_category: null,
    }),
    true
  );

  assert.equal(
    isExceptionOrder({
      status: 'awaiting_price_confirmation',
      address_verification_status: 'verified_in_area',
      service_area_review_status: 'not_required',
      routing_status: 'calculated',
      issue_category: null,
    }),
    false
  );
});

test('Final Audit: Kecocokan eksak 16 parameter Edge Function <-> SQL RPC & seluruh perbaikan keamanan 014', () => {
  const edgeCode = fs.readFileSync(
    path.resolve('supabase/functions/verify-regular-order-address/index.ts'),
    'utf8'
  );
  const sqlCode = fs.readFileSync(
    path.resolve('supabase/migrations/014_atomic_regular_order_creation.sql'),
    'utf8'
  );
  const serviceCode = fs.readFileSync(
    path.resolve('src/services/shippingService.ts'),
    'utf8'
  );

  // Extract SQL signature parameter names for apply_verified_regular_order_address_from_backend
  const sigMatch = sqlCode.match(
    /CREATE OR REPLACE FUNCTION public\.apply_verified_regular_order_address_from_backend\(([\s\S]*?)\)\s*RETURNS public\.orders/
  );
  assert.ok(sigMatch, 'SQL signature apply_verified_regular_order_address_from_backend tidak ditemukan');
  const sqlParams = [...sigMatch[1].matchAll(/^\s*(p_[a-z_]+)\s+/gm)].map((m) => m[1]);
  assert.equal(sqlParams.length, 16);

  // Both Edge Function RPC invocations (escalate & final apply) must pass the exact 16 parameter names
  const rpcCalls = [
    ...edgeCode.matchAll(
      /serviceClient\.rpc\(\s*'apply_verified_regular_order_address_from_backend',\s*\{([\s\S]*?)\}\s*\)/g
    ),
  ];
  assert.equal(rpcCalls.length, 2, 'Harus ada tepat 2 pemanggilan RPC backend di Edge Function');
  for (const call of rpcCalls) {
    const edgeParams = [...call[1].matchAll(/^\s*(p_[a-z_]+)\s*:/gm)].map((m) => m[1]);
    assert.deepEqual(edgeParams, sqlParams);
  }

  // Numeric(8,2) accuracy clamping in both Edge Function & SQL
  assert.match(edgeCode, /MAX_DB_ACCURACY_METERS\s*=\s*999999\.99/);
  assert.match(edgeCode, /Math\.min\(Math\.round\(rawAccuracy \* 100\) \/ 100,\s*MAX_DB_ACCURACY_METERS\)/);

  // safeTimestampToIso imported and used in shippingService.ts
  assert.match(serviceCode, /import\s*\{\s*safeTimestampToIso\s*\}\s*from\s*'@\/src\/lib\/regularAddressVerification'/);
  assert.match(serviceCode, /safeTimestampToIso\(input\.driverGpsTimestampMs\)/);

  // Extract body of apply_verified_regular_order_address_from_backend
  const fnStart = sqlCode.indexOf(
    'CREATE OR REPLACE FUNCTION public.apply_verified_regular_order_address_from_backend('
  );
  const fnEnd = sqlCode.indexOf(
    'REVOKE ALL ON FUNCTION public.apply_verified_regular_order_address_from_backend('
  );
  const applyFnBody = sqlCode.slice(fnStart, fnEnd);

  // Pin-drift protection: delivery_latitude/longitude must NEVER be written in apply_verified_regular_order_address_from_backend
  assert.doesNotMatch(applyFnBody, /\bdelivery_latitude\s*=/);
  assert.doesNotMatch(applyFnBody, /\bdelivery_longitude\s*=/);
  assert.match(applyFnBody, /v_safe_accuracy\s*:=\s*LEAST\(ROUND\(p_driver_gps_accuracy_m,\s*2\),\s*999999\.99\)/);
  assert.match(applyFnBody, /v_safe_mismatch\s*:=\s*LEAST\(ROUND\(p_pin_mismatch_meters,\s*2\),\s*99999999\.99\)/);
  assert.match(applyFnBody, /p_audit_outcome = 'routing_failed' AND p_backend_route_ok = true/);
  assert.match(applyFnBody, /p_driver_gps_accuracy_m = 'NaN'::numeric/);
  assert.match(applyFnBody, /IF NOT v_has_active_area THEN[\s\S]*?'needs_confirmation'/);
  assert.match(applyFnBody, /service_area_review_status = CASE WHEN v_route_valid THEN 'not_required' ELSE 'pending' END/);
  assert.match(applyFnBody, /WHEN NOT v_route_valid THEN 'address_issue'/);

  // Guard trigger freezes delivery_* and gates awaiting_price_confirmation
  const guardStart = sqlCode.indexOf('CREATE OR REPLACE FUNCTION public.guard_unverified_regular_order_geo()');
  const guardEnd = sqlCode.indexOf('REVOKE ALL ON FUNCTION public.guard_unverified_regular_order_geo()');
  const guardFnBody = sqlCode.slice(guardStart, guardEnd);
  assert.match(guardFnBody, /NEW\.delivery_latitude\s*:=\s*OLD\.delivery_latitude;/);
  assert.match(guardFnBody, /NEW\.delivery_longitude\s*:=\s*OLD\.delivery_longitude;/);
  assert.match(guardFnBody, /NEW\.delivery_address\s*:=\s*OLD\.delivery_address;/);
  assert.match(guardFnBody, /NEW\.status = 'awaiting_price_confirmation'/);

  // driver_verify_regular_address clears shipping/confirmed and does not fabricate now() timestamp
  const driverStart = sqlCode.indexOf('CREATE OR REPLACE FUNCTION public.driver_verify_regular_address(');
  const driverEnd = sqlCode.indexOf('REVOKE ALL ON FUNCTION public.driver_verify_regular_address(');
  const driverFnBody = sqlCode.slice(driverStart, driverEnd);
  assert.match(driverFnBody, /v_safe_accuracy\s*:=\s*LEAST\(ROUND\(p_driver_gps_accuracy_m,\s*2\),\s*999999\.99\)/);
  assert.match(driverFnBody, /total_shipping_fee = NULL/);
  assert.match(driverFnBody, /shipping_confirmed = false/);
  assert.match(driverFnBody, /routing_status = 'failed'/);
  assert.doesNotMatch(driverFnBody, /driver_check_captured_at = COALESCE\(p_driver_gps_captured_at,\s*now\(\)\)/);

  // review_regular_order_area_as_admin protects buyer approval & DP state
  const adminStart = sqlCode.indexOf('CREATE OR REPLACE FUNCTION public.review_regular_order_area_as_admin(');
  const adminEnd = sqlCode.indexOf('REVOKE ALL ON FUNCTION public.review_regular_order_area_as_admin(');
  const adminFnBody = sqlCode.slice(adminStart, adminEnd);
  assert.match(adminFnBody, /v_order\.buyer_price_approved_at IS NOT NULL OR COALESCE\(v_order\.dp_status, ''\) IN \('pending_verification', 'verified'\)/);
  assert.match(adminFnBody, /v_order\.total_shipping_fee IS NOT NULL/);
  assert.match(adminFnBody, /COALESCE\(v_order\.dp_status, ''\) = 'verified'/);
});

