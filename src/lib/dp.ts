import type {
  DispatchStatus,
  DpPaymentMethod,
  DpStatus,
  DpVerificationEventType,
  IssueCategory,
  ProductsAvailabilityStatus,
} from '@/src/types';

export const DP_THRESHOLD_AMOUNT = 30000;
export const DP_PERCENT = 70;
export const MAX_DP_PROOF_SIZE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_DP_PROOF_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export interface DpBreakdown {
  productSubtotal: number;
  shippingFee: number | null;
  dpRequired: boolean;
  dpPercent: number;
  dpAmount: number;
  remainingProductAmount: number;
  finalPaymentDue: number | null;
  totalEstimatedPayment: number | null;
}

/**
 * Computes the 70% DP breakdown strictly on the product subtotal (excluding shipping).
 * Matches PostgreSQL ROUND(product_subtotal * 0.70)::integer identically.
 */
export function calculateDpBreakdown(
  productSubtotal: number,
  shippingFee: number | null = null,
): DpBreakdown {
  const safeSubtotal = Math.max(0, Math.round(Number(productSubtotal) || 0));
  const safeShipping =
    shippingFee === null || shippingFee === undefined || Number.isNaN(Number(shippingFee))
      ? null
      : Math.max(0, Math.round(Number(shippingFee)));

  const dpRequired = safeSubtotal > DP_THRESHOLD_AMOUNT;
  const dpPercent = dpRequired ? DP_PERCENT : 0;
  const dpAmount = dpRequired ? Math.round(safeSubtotal * (DP_PERCENT / 100)) : 0;
  const remainingProductAmount = safeSubtotal - dpAmount;
  const finalPaymentDue = safeShipping !== null ? remainingProductAmount + safeShipping : null;
  const totalEstimatedPayment = safeShipping !== null ? safeSubtotal + safeShipping : null;

  return {
    productSubtotal: safeSubtotal,
    shippingFee: safeShipping,
    dpRequired,
    dpPercent,
    dpAmount,
    remainingProductAmount,
    finalPaymentDue,
    totalEstimatedPayment,
  };
}

export const DP_STATUS_LABELS: Record<DpStatus, string> = {
  not_required: 'Tidak perlu DP',
  waiting_availability: 'Menunggu cek produk UMKM',
  awaiting_payment: 'Menunggu pembayaran DP',
  pending_verification: 'DP menunggu verifikasi',
  verified: 'DP terverifikasi',
  rejected: 'Bukti DP ditolak',
};

export const DP_PAYMENT_METHOD_LABELS: Record<DpPaymentMethod, string> = {
  bank_transfer: 'Transfer Bank',
  qris: 'QRIS',
};

export const PRODUCT_AVAILABILITY_LABELS: Record<ProductsAvailabilityStatus, string> = {
  unchecked: 'Belum diperiksa',
  available: 'Produk tersedia',
  partial: 'Sebagian tersedia',
  unavailable: 'Produk tidak tersedia',
};

export const DISPATCH_STATUS_LABELS: Record<DispatchStatus, string> = {
  searching: 'Mencari driver terdekat',
  offered: 'Menunggu driver menerima',
  accepted: 'Driver menerima tugas',
  waiting_driver: 'Menunggu driver tersedia',
  manual: 'Ditugaskan manual oleh Admin',
};

export const ISSUE_CATEGORY_LABELS: Record<IssueCategory, string> = {
  no_driver: 'Tidak ada driver tersedia',
  driver_rejected_timeout: 'Driver menolak / waktu habis',
  product_unavailable: 'Produk tidak tersedia',
  dp_payment_issue: 'Kendala pembayaran DP',
  address_issue: 'Kendala alamat / lokasi',
  other: 'Kendala lainnya',
};

export const DP_EVENT_LABELS: Record<DpVerificationEventType, string> = {
  dp_required: 'DP 70% ditetapkan',
  dp_recalculated: 'DP 70% dihitung ulang dari harga aktual',
  dp_proof_submitted: 'Bukti DP diunggah',
  dp_verified: 'DP diverifikasi Admin',
  dp_rejected: 'Bukti DP ditolak Admin',
  dp_resubmitted: 'Bukti DP diunggah ulang',
};

export function validateDpProofFile(file: File): string | null {
  if (!file) {
    return 'Pilih file bukti pembayaran DP terlebih dahulu.';
  }
  if (
    !ALLOWED_DP_PROOF_MIME_TYPES.includes(
      file.type as (typeof ALLOWED_DP_PROOF_MIME_TYPES)[number],
    )
  ) {
    return 'Format file harus berupa JPG, PNG, WebP, atau PDF.';
  }
  if (file.size <= 0) {
    return 'File bukti pembayaran kosong.';
  }
  if (file.size > MAX_DP_PROOF_SIZE_BYTES) {
    return 'Ukuran file bukti pembayaran maksimal 5 MB.';
  }
  return null;
}

export function isSafeDpProofPath(path: string, ownerUserId: string): boolean {
  if (!path || !ownerUserId) return false;
  if (path.includes('..') || path.startsWith('/') || path.includes('\\')) return false;
  return path.startsWith(`${ownerUserId}/`);
}

export function getAuthoritativeProductSubtotal(order: {
  order_type?: 'regular' | 'custom_jastip';
  product_subtotal?: number | null;
  actual_product_subtotal?: number | null;
}): number {
  if (order.order_type === 'custom_jastip') {
    return order.actual_product_subtotal ?? 0;
  }
  return order.product_subtotal ?? 0;
}

export function canDriverPurchaseProducts(order: {
  order_type?: 'regular' | 'custom_jastip';
  buyer_price_approved_at?: string | null;
  dp_required?: boolean;
  dp_status?: DpStatus;
  address_verification_status?:
    | 'unverified'
    | 'verified_in_area'
    | 'out_of_area'
    | 'address_not_found'
    | 'needs_confirmation'
    | 'admin_approved'
    | 'admin_rejected'
    | null;
  service_area_status?: 'inside' | 'outside' | 'unknown';
  service_area_review_status?: 'not_required' | 'pending' | 'approved' | 'rejected';
  routing_status?: string;
  routing_provider?: string | null;
  route_distance_km?: number | null;
  total_shipping_fee?: number | null;
}): boolean {
  if (order.order_type === 'custom_jastip' && !order.buyer_price_approved_at) {
    return false;
  }
  if (
    (order.order_type ?? 'regular') === 'regular' &&
    order.address_verification_status !== undefined &&
    order.address_verification_status !== null
  ) {
    const addrOk =
      order.address_verification_status === 'verified_in_area' ||
      order.address_verification_status === 'admin_approved';
    const areaOk =
      order.service_area_status === 'inside' ||
      (order.service_area_review_status === 'approved' &&
        order.address_verification_status === 'admin_approved');
    const providerOk =
      order.routing_provider === 'osrm_osm_backend' ||
      order.routing_provider === 'admin_verified';
    const shippingOk =
      order.routing_status === 'calculated' &&
      providerOk &&
      order.route_distance_km !== null &&
      order.route_distance_km !== undefined &&
      order.total_shipping_fee !== null &&
      order.total_shipping_fee !== undefined;
    if (!addrOk || !areaOk || !shippingOk || !order.buyer_price_approved_at) {
      return false;
    }
  }
  if (!order.dp_required) return true;
  return order.dp_status === 'verified';
}
