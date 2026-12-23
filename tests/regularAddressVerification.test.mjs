import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_DRIVER_DISTANCE_FROM_STOP_OR_DELIVERY_METERS,
  MAX_GPS_ACCURACY_METERS,
  MAX_GPS_AGE_MS,
  MAX_PIN_MISMATCH_METERS,
  computeHaversineChainKm,
  evaluateDriverVerificationEvidence,
  findMatchingServiceArea,
  getRegularPurchaseLockReason,
  haversineDistanceKm,
  isReasonableOsrmRouteDistance,
  isRegularAddressVerified,
  isRegularOrderM14Managed,
  isRegularShippingReady,
  isTrustedRoutingProvider,
  resolveRegularOrderCheckoutState,
} from '../src/lib/regularAddressVerification.ts';
import {
  calculateDpBreakdown,
  canDriverPurchaseProducts,
} from '../src/lib/dp.ts';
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
  {
    id: 'area-inactive',
    name: 'Area Nonaktif',
    center_latitude: -7.25,
    center_longitude: 112.75,
    radius_km: 50,
    is_active: false,
    priority: 2,
  },
];

const INSIDE_UMKM = { lat: -6.205, lng: 106.82 };
const INSIDE_DELIVERY = { lat: -6.215, lng: 106.835 };
const OUTSIDE_POINT = { lat: -6.9175, lng: 107.6191 }; // Bandung
const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');

test('0. Checkout reguler dalam area: unverified hint, auto-dispatch aktif, tidak membanjiri Admin', () => {
  const checkout = resolveRegularOrderCheckoutState({
    pickupStops: [INSIDE_UMKM],
    deliveryLat: INSIDE_DELIVERY.lat,
    deliveryLng: INSIDE_DELIVERY.lng,
    activeAreas: ACTIVE_AREAS,
  });

  assert.equal(checkout.address_verification_status, 'unverified');
  assert.equal(checkout.service_area_status, 'unknown');
  assert.equal(checkout.service_area_review_status, 'not_required');
  assert.equal(checkout.routing_status, 'pending_admin_review');
  assert.equal(checkout.status, 'waiting_driver');
  assert.equal(checkout.dispatch_status, 'searching');
  assert.equal(checkout.notifyAdmin, false);

  assert.equal(
    isExceptionOrder({
      status: checkout.status,
      dispatch_status: checkout.dispatch_status,
      service_area_review_status: checkout.service_area_review_status,
      address_verification_status: checkout.address_verification_status,
      dp_status: 'waiting_availability',
    }),
    false
  );

  // Pin di luar area saat checkout langsung ditahan & masuk pengecualian Admin
  const outsideCheckout = resolveRegularOrderCheckoutState({
    pickupStops: [INSIDE_UMKM],
    deliveryLat: OUTSIDE_POINT.lat,
    deliveryLng: OUTSIDE_POINT.lng,
    activeAreas: ACTIVE_AREAS,
  });
  assert.equal(outsideCheckout.address_verification_status, 'out_of_area');
  assert.equal(outsideCheckout.status, 'awaiting_area_approval');
  assert.equal(outsideCheckout.notifyAdmin, true);
});

test('1. Driver kirim koordinat dalam area padahal pin asli pembeli di luar area -> dieskalasi & terkunci', () => {
  const ev = evaluateDriverVerificationEvidence({
    buyerPin: OUTSIDE_POINT,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 25,
      timestampMs: NOW_MS - 30_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });

  assert.equal(ev.result, 'needs_confirmation');
  assert.equal(ev.outcome, 'coord_mismatch');
  assert.ok(ev.pinMismatchMeters !== null && ev.pinMismatchMeters > MAX_PIN_MISMATCH_METERS);
  assert.equal(ev.matchedArea, null);

  // Pastikan pesanan needs_confirmation mengunci pembelian & masuk antrean pengecualian Admin
  const lockedOrder = {
    order_type: 'regular',
    address_verification_status: ev.result,
    service_area_status: 'unknown',
    service_area_review_status: 'pending',
    routing_status: 'pending_admin_review',
    routing_provider: null,
    route_distance_km: null,
    total_shipping_fee: null,
    buyer_price_approved_at: '2026-12-22T12:00:00Z',
    dp_required: false,
    dp_status: 'not_required',
  };
  assert.equal(canDriverPurchaseProducts(lockedOrder), false);
  assert.ok(getRegularPurchaseLockReason(lockedOrder));
  assert.equal(
    isExceptionOrder({
      status: 'checking_availability',
      dispatch_status: 'accepted',
      service_area_review_status: lockedOrder.service_area_review_status,
      address_verification_status: lockedOrder.address_verification_status,
      dp_status: 'not_required',
    }),
    true
  );

  // Bahkan jika pin pembeli cocok tapi di luar area layanan aktif -> tetap ditolak out_of_area
  assert.equal(findMatchingServiceArea(OUTSIDE_POINT.lat, OUTSIDE_POINT.lng, ACTIVE_AREAS), null);
  assert.equal(findMatchingServiceArea(-7.25, 112.75, ACTIVE_AREAS), null); // area nonaktif diabaikan
});

test('2. Driver kirim koordinat/GPS palsu (jauh, kosong, basi, atau akurasi buruk) -> needs_confirmation', () => {
  // 2a. GPS terlalu jauh dari titik jemput maupun tujuan
  const farGps = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM],
    driverGps: {
      latitude: -6.26, // ~5 km away (> 1500m)
      longitude: 106.86,
      accuracyMeters: 20,
      timestampMs: NOW_MS - 15_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(farGps.result, 'needs_confirmation');
  assert.equal(farGps.outcome, 'driver_gps_invalid');
  assert.ok(
    haversineDistanceKm(-6.26, 106.86, INSIDE_DELIVERY.lat, INSIDE_DELIVERY.lng) * 1000 >
      MAX_DRIVER_DISTANCE_FROM_STOP_OR_DELIVERY_METERS
  );

  // 2b. GPS perangkat kosong / izin ditolak
  const missingGps = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM],
    driverGps: null,
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(missingGps.result, 'needs_confirmation');
  assert.equal(missingGps.outcome, 'driver_gps_invalid');

  // 2c. Timestamp GPS kedaluwarsa
  const staleGps = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM],
    driverGps: {
      latitude: INSIDE_UMKM.lat,
      longitude: INSIDE_UMKM.lng,
      accuracyMeters: 25,
      timestampMs: NOW_MS - (MAX_GPS_AGE_MS + 60_000),
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(staleGps.result, 'needs_confirmation');
  assert.equal(staleGps.outcome, 'driver_gps_invalid');

  // 2d. Akurasi GPS buruk (> 250 m)
  const lowAccuracyGps = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: INSIDE_DELIVERY,
    pickupStops: [INSIDE_UMKM],
    driverGps: {
      latitude: INSIDE_UMKM.lat,
      longitude: INSIDE_UMKM.lng,
      accuracyMeters: MAX_GPS_ACCURACY_METERS + 50,
      timestampMs: NOW_MS - 10_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(lowAccuracyGps.result, 'needs_confirmation');
  assert.equal(lowAccuracyGps.outcome, 'driver_gps_invalid');
});

test('3. Browser memalsukan routing_provider = osrm_osm atau haversine_client -> ditolak & terkunci', () => {
  const chainKm = computeHaversineChainKm([INSIDE_UMKM], INSIDE_DELIVERY);
  for (const spoofedProvider of ['osrm_osm', 'haversine_client', 'browser_manual', null]) {
    assert.equal(isTrustedRoutingProvider(spoofedProvider), false);
    assert.equal(
      isReasonableOsrmRouteDistance({
        provider: spoofedProvider,
        distanceKm: chainKm * 1.35,
        durationMinutes: 12,
        stops: [INSIDE_UMKM],
        destination: INSIDE_DELIVERY,
      }),
      false
    );
    assert.equal(
      isRegularShippingReady({
        routing_status: 'calculated',
        routing_provider: spoofedProvider,
        route_distance_km: 2.6,
        total_shipping_fee: 10000,
      }),
      false
    );

    const spoofedOrder = {
      order_type: 'regular',
      address_verification_status: 'verified_in_area',
      service_area_status: 'inside',
      service_area_review_status: 'not_required',
      routing_status: 'calculated',
      routing_provider: spoofedProvider,
      route_distance_km: 2.6,
      total_shipping_fee: 10000,
      buyer_price_approved_at: '2026-12-22T12:00:00Z',
      dp_required: false,
      dp_status: 'not_required',
    };
    assert.equal(canDriverPurchaseProducts(spoofedOrder), false);
    assert.ok(getRegularPurchaseLockReason(spoofedOrder));
  }
});

test('4. OSRM backend berhasil (osrm_osm_backend) + GPS driver valid di dekat alamat tujuan -> terverifikasi; GPS dekat UMKM saja -> eskalasi', () => {
  // GPS di dekat UMKM saja TIDAK membuktikan alamat tujuan pembeli telah diperiksa
  const nearUmkmOnly = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: INSIDE_DELIVERY.lat + 0.0005, lng: INSIDE_DELIVERY.lng }, // ~55m mismatch
    pickupStops: [INSIDE_UMKM],
    driverGps: {
      latitude: INSIDE_UMKM.lat + 0.0003,
      longitude: INSIDE_UMKM.lng,
      accuracyMeters: 30,
      timestampMs: NOW_MS - 20_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(nearUmkmOnly.result, 'needs_confirmation');
  assert.equal(nearUmkmOnly.outcome, 'driver_gps_invalid');
  assert.match(nearUmkmOnly.reason, /UMKM/i);

  // GPS di dekat alamat tujuan pembeli (<= 1500 m) lolos verifikasi bukti
  const ev = evaluateDriverVerificationEvidence({
    buyerPin: INSIDE_DELIVERY,
    submittedTarget: { lat: INSIDE_DELIVERY.lat + 0.0005, lng: INSIDE_DELIVERY.lng }, // ~55m mismatch
    pickupStops: [INSIDE_UMKM],
    driverGps: {
      latitude: INSIDE_DELIVERY.lat + 0.0004,
      longitude: INSIDE_DELIVERY.lng,
      accuracyMeters: 30,
      timestampMs: NOW_MS - 20_000,
    },
    activeAreas: ACTIVE_AREAS,
    nowMs: NOW_MS,
  });
  assert.equal(ev.result, 'verified_in_area');
  assert.equal(ev.outcome, 'in_area');
  assert.equal(ev.matchedArea?.id, 'area-central');
  assert.ok(ev.distanceFromDeliveryMeters !== null && ev.distanceFromDeliveryMeters <= MAX_DRIVER_DISTANCE_FROM_STOP_OR_DELIVERY_METERS);

  const chainKm = computeHaversineChainKm([INSIDE_UMKM], INSIDE_DELIVERY);
  assert.equal(isTrustedRoutingProvider('osrm_osm_backend'), true);
  assert.equal(
    isReasonableOsrmRouteDistance({
      provider: 'osrm_osm_backend',
      distanceKm: chainKm * 1.35,
      durationMinutes: 11,
      stops: [INSIDE_UMKM],
      destination: INSIDE_DELIVERY,
    }),
    true
  );

  // Jarak OSRM backend yang tidak masuk akal tetap ditolak
  assert.equal(
    isReasonableOsrmRouteDistance({
      provider: 'osrm_osm_backend',
      distanceKm: chainKm * 0.4,
      durationMinutes: 5,
      stops: [INSIDE_UMKM],
      destination: INSIDE_DELIVERY,
    }),
    false
  );
  assert.equal(
    isReasonableOsrmRouteDistance({
      provider: 'osrm_osm_backend',
      distanceKm: 600,
      durationMinutes: 40,
      stops: [INSIDE_UMKM],
      destination: INSIDE_DELIVERY,
    }),
    false
  );

  assert.equal(
    isRegularShippingReady({
      routing_status: 'calculated',
      routing_provider: 'osrm_osm_backend',
      route_distance_km: 2.6,
      total_shipping_fee: 10000,
    }),
    true
  );
});

test('5. OSRM backend gagal -> ongkir kosong, tidak fallback Haversine, pembelian terkunci', () => {
  const failedRoutingOrder = {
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
  assert.equal(isRegularShippingReady(failedRoutingOrder), false);
  assert.equal(canDriverPurchaseProducts(failedRoutingOrder), false);
  assert.ok(getRegularPurchaseLockReason(failedRoutingOrder));
});

test('6. Driver melaporkan address_not_found -> pembelian terkunci dan masuk antrean pengecualian Admin', () => {
  const notFoundOrder = {
    order_type: 'regular',
    address_verification_status: 'address_not_found',
    service_area_status: 'unknown',
    service_area_review_status: 'pending',
    routing_status: 'pending_admin_review',
    routing_provider: null,
    route_distance_km: null,
    total_shipping_fee: null,
    buyer_price_approved_at: null,
    dp_required: false,
    dp_status: 'not_required',
  };
  assert.equal(isRegularAddressVerified(notFoundOrder), false);
  assert.equal(canDriverPurchaseProducts(notFoundOrder), false);
  assert.ok(getRegularPurchaseLockReason(notFoundOrder));
  assert.equal(
    isExceptionOrder({
      status: 'awaiting_area_approval',
      dispatch_status: 'waiting_driver',
      service_area_review_status: notFoundOrder.service_area_review_status,
      address_verification_status: notFoundOrder.address_verification_status,
      dp_status: 'not_required',
    }),
    true
  );
});

test('7. Admin menyetujui pengecualian (termasuk setelah address_not_found / needs_confirmation) dengan admin_verified', () => {
  const adminApproved = {
    order_type: 'regular',
    address_verification_status: 'admin_approved',
    service_area_status: 'unknown', // stayed unknown after address_not_found / needs_confirmation
    service_area_review_status: 'approved',
    routing_status: 'calculated',
    routing_provider: 'admin_verified',
    route_distance_km: 3.1,
    total_shipping_fee: 10000,
    buyer_price_approved_at: '2026-12-22T12:15:00Z',
    dp_required: false,
    dp_status: 'not_required',
  };
  assert.equal(isTrustedRoutingProvider('admin_verified'), true);
  assert.equal(isRegularAddressVerified(adminApproved), true);
  assert.equal(isRegularShippingReady(adminApproved), true);
  assert.equal(canDriverPurchaseProducts(adminApproved), true);
  assert.equal(getRegularPurchaseLockReason(adminApproved), null);

  // admin_rejected tetap terkunci
  const adminRejected = {
    ...adminApproved,
    address_verification_status: 'admin_rejected',
    service_area_review_status: 'rejected',
  };
  assert.equal(isRegularAddressVerified(adminRejected), false);
  assert.equal(canDriverPurchaseProducts(adminRejected), false);
});

test('8. Pembeli belum menyetujui harga & ongkir final -> pembelian terkunci', () => {
  const beforeApproval = {
    order_type: 'regular',
    address_verification_status: 'verified_in_area',
    service_area_status: 'inside',
    service_area_review_status: 'not_required',
    routing_status: 'calculated',
    routing_provider: 'osrm_osm_backend',
    route_distance_km: 2.4,
    total_shipping_fee: 10000,
    buyer_price_approved_at: null,
    dp_required: false,
    dp_status: 'not_required',
  };
  assert.equal(canDriverPurchaseProducts(beforeApproval), false);
  assert.ok(getRegularPurchaseLockReason(beforeApproval));

  // Setelah disetujui pembeli & <= Rp30.000 (tanpa DP) -> terbuka
  const approvedNoDp = {
    ...beforeApproval,
    buyer_price_approved_at: '2026-12-22T12:20:00Z',
  };
  assert.equal(canDriverPurchaseProducts(approvedNoDp), true);
  assert.equal(getRegularPurchaseLockReason(approvedNoDp), null);
});

test('9. DP 70% (> Rp30.000 tidak termasuk ongkir) belum diverifikasi -> pembelian terkunci', () => {
  const noDp = calculateDpBreakdown(30000, 15000);
  assert.equal(noDp.dpRequired, false);
  assert.equal(noDp.dpAmount, 0);

  const withDp = calculateDpBreakdown(30001, 15000);
  assert.equal(withDp.dpRequired, true);
  assert.equal(withDp.dpAmount, Math.round(30001 * 0.7)); // tidak termasuk ongkir

  const approvedDpPending = {
    order_type: 'regular',
    address_verification_status: 'verified_in_area',
    service_area_status: 'inside',
    service_area_review_status: 'not_required',
    routing_status: 'calculated',
    routing_provider: 'osrm_osm_backend',
    route_distance_km: 2.4,
    total_shipping_fee: 15000,
    buyer_price_approved_at: '2026-12-22T12:25:00Z',
    dp_required: true,
    dp_status: 'awaiting_payment',
  };
  assert.equal(canDriverPurchaseProducts(approvedDpPending), false);
  assert.ok(getRegularPurchaseLockReason(approvedDpPending));

  assert.equal(
    canDriverPurchaseProducts({ ...approvedDpPending, dp_status: 'verified' }),
    true
  );
});

test('10. Pesanan reguler legacy & Jastip Custom tetap berjalan seperti sebelumnya', () => {
  const legacyOrder = {
    order_type: 'regular',
    address_verification_status: null,
    buyer_price_approved_at: null,
    dp_required: true,
    dp_status: 'verified',
  };
  assert.equal(isRegularOrderM14Managed(legacyOrder), false);
  assert.equal(canDriverPurchaseProducts(legacyOrder), true);

  const jastipOrder = {
    order_type: 'custom_jastip',
    address_verification_status: null,
    buyer_price_approved_at: null,
    dp_required: true,
    dp_status: 'verified',
  };
  assert.equal(isRegularOrderM14Managed(jastipOrder), false);
  assert.equal(canDriverPurchaseProducts(jastipOrder), false);
  assert.equal(
    canDriverPurchaseProducts({
      ...jastipOrder,
      buyer_price_approved_at: '2026-12-22T12:30:00Z',
    }),
    true
  );
});
