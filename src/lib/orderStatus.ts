import type {
  DriverAvailabilityStatus,
  DpStatus,
  OrderActivityType,
  OrderLifecycleStatus,
  OrderType,
  WhatsAppConfirmationStatus,
} from '@/src/types';

export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  regular: 'Pesanan Reguler',
  custom_jastip: 'Jastip Custom Tempat',
};

export const ORDER_STATUS_LABELS: Record<OrderLifecycleStatus, string> = {
  waiting_driver: 'Menunggu Driver',
  awaiting_area_approval: 'Menunggu Persetujuan Area Admin',
  awaiting_driver_acceptance: 'Menawarkan Tugas ke Driver',
  heading_to_umkm: 'Driver Menuju Lokasi',
  checking_availability: 'Pemeriksaan Barang',
  awaiting_price_confirmation: 'Menunggu Konfirmasi Harga',
  awaiting_dp_payment: 'Menunggu Pembayaran DP',
  dp_pending_verification: 'DP Menunggu Verifikasi',
  dp_verified: 'DP Terverifikasi',
  purchasing: 'Proses Pembelian',
  picked_up: 'Barang Diperoleh',
  delivering: 'Pesanan Diantar',
  completed: 'Selesai',
  issue_reported: 'Bermasalah',
  cancelled: 'Dibatalkan',
  // Legacy statuses preserved for old orders
  awaiting_admin_confirmation: 'Menunggu konfirmasi Admin',
  confirmed: 'Terkonfirmasi',
  driver_assigned: 'Driver Menerima Tugas',
  picking_up: 'Driver Menuju Lokasi',
};

export const ORDER_STATUS_SELECT_OPTIONS: OrderLifecycleStatus[] = [
  'waiting_driver',
  'awaiting_area_approval',
  'awaiting_driver_acceptance',
  'driver_assigned',
  'heading_to_umkm',
  'checking_availability',
  'awaiting_price_confirmation',
  'awaiting_dp_payment',
  'dp_pending_verification',
  'dp_verified',
  'purchasing',
  'picked_up',
  'delivering',
  'completed',
  'issue_reported',
  'cancelled',
];

export const ORDER_TRACKING_STEPS_NO_DP: Array<{
  key: OrderLifecycleStatus;
  label: string;
}> = [
  { key: 'waiting_driver', label: 'Mencari Driver' },
  { key: 'heading_to_umkm', label: 'Menuju UMKM' },
  { key: 'checking_availability', label: 'Cek Produk' },
  { key: 'purchasing', label: 'Pembelian' },
  { key: 'picked_up', label: 'Diambil' },
  { key: 'delivering', label: 'Diantar' },
  { key: 'completed', label: 'Selesai' },
];

export const ORDER_TRACKING_STEPS_WITH_DP: Array<{
  key: OrderLifecycleStatus;
  label: string;
}> = [
  { key: 'waiting_driver', label: 'Mencari Driver' },
  { key: 'heading_to_umkm', label: 'Menuju UMKM' },
  { key: 'checking_availability', label: 'Cek Produk' },
  { key: 'awaiting_dp_payment', label: 'Bayar DP 70%' },
  { key: 'dp_verified', label: 'DP Terverifikasi' },
  { key: 'purchasing', label: 'Pembelian' },
  { key: 'delivering', label: 'Diantar' },
  { key: 'completed', label: 'Selesai' },
];

export const ORDER_TRACKING_STEPS_JASTIP_NO_DP: Array<{
  key: OrderLifecycleStatus;
  label: string;
}> = [
  { key: 'waiting_driver', label: 'Cari Driver' },
  { key: 'heading_to_umkm', label: 'Menuju Lokasi' },
  { key: 'checking_availability', label: 'Cek Barang' },
  { key: 'awaiting_price_confirmation', label: 'Setujui Harga' },
  { key: 'purchasing', label: 'Pembelian' },
  { key: 'delivering', label: 'Diantar' },
  { key: 'completed', label: 'Selesai' },
];

export const ORDER_TRACKING_STEPS_JASTIP_WITH_DP: Array<{
  key: OrderLifecycleStatus;
  label: string;
}> = [
  { key: 'waiting_driver', label: 'Cari Driver' },
  { key: 'heading_to_umkm', label: 'Menuju Lokasi' },
  { key: 'checking_availability', label: 'Cek Barang' },
  { key: 'awaiting_price_confirmation', label: 'Setujui Harga' },
  { key: 'awaiting_dp_payment', label: 'DP 70%' },
  { key: 'dp_verified', label: 'DP Valid' },
  { key: 'purchasing', label: 'Pembelian' },
  { key: 'delivering', label: 'Diantar' },
  { key: 'completed', label: 'Selesai' },
];

// Backward-compatible export
export const ORDER_TRACKING_STEPS = ORDER_TRACKING_STEPS_NO_DP;

export function getTrackingStepsForOrder(
  dpRequired?: boolean,
  orderType: OrderType = 'regular',
) {
  if (orderType === 'custom_jastip') {
    return dpRequired ? ORDER_TRACKING_STEPS_JASTIP_WITH_DP : ORDER_TRACKING_STEPS_JASTIP_NO_DP;
  }
  return dpRequired ? ORDER_TRACKING_STEPS_WITH_DP : ORDER_TRACKING_STEPS_NO_DP;
}

export function getOrderStepIndex(
  status: OrderLifecycleStatus,
  dpRequired = false,
  orderType: OrderType = 'regular',
): number {
  if (status === 'cancelled' || status === 'issue_reported') return -1;

  if (orderType === 'custom_jastip') {
    if (dpRequired) {
      switch (status) {
        case 'awaiting_area_approval':
        case 'waiting_driver':
        case 'awaiting_driver_acceptance':
        case 'driver_assigned':
          return 0;
        case 'heading_to_umkm':
        case 'picking_up':
          return 1;
        case 'checking_availability':
          return 2;
        case 'awaiting_price_confirmation':
          return 3;
        case 'awaiting_dp_payment':
        case 'dp_pending_verification':
          return 4;
        case 'dp_verified':
          return 5;
        case 'purchasing':
        case 'picked_up':
          return 6;
        case 'delivering':
          return 7;
        case 'completed':
          return 8;
        default:
          return 0;
      }
    }

    switch (status) {
      case 'awaiting_area_approval':
      case 'waiting_driver':
      case 'awaiting_driver_acceptance':
      case 'driver_assigned':
        return 0;
      case 'heading_to_umkm':
      case 'picking_up':
        return 1;
      case 'checking_availability':
        return 2;
      case 'awaiting_price_confirmation':
        return 3;
      case 'awaiting_dp_payment':
      case 'dp_pending_verification':
      case 'dp_verified':
      case 'purchasing':
      case 'picked_up':
        return 4;
      case 'delivering':
        return 5;
      case 'completed':
        return 6;
      default:
        return 0;
    }
  }

  if (dpRequired) {
    switch (status) {
      case 'waiting_driver':
      case 'awaiting_driver_acceptance':
      case 'awaiting_admin_confirmation':
      case 'confirmed':
      case 'driver_assigned':
        return 0;
      case 'heading_to_umkm':
      case 'picking_up':
        return 1;
      case 'checking_availability':
        return 2;
      case 'awaiting_dp_payment':
      case 'dp_pending_verification':
        return 3;
      case 'dp_verified':
        return 4;
      case 'purchasing':
      case 'picked_up':
        return 5;
      case 'delivering':
        return 6;
      case 'completed':
        return 7;
      default:
        return 0;
    }
  }

  switch (status) {
    case 'waiting_driver':
    case 'awaiting_driver_acceptance':
    case 'awaiting_admin_confirmation':
    case 'confirmed':
    case 'driver_assigned':
      return 0;
    case 'heading_to_umkm':
    case 'picking_up':
      return 1;
    case 'checking_availability':
    case 'awaiting_dp_payment':
    case 'dp_pending_verification':
    case 'dp_verified':
      return 2;
    case 'purchasing':
      return 3;
    case 'picked_up':
      return 4;
    case 'delivering':
      return 5;
    case 'completed':
      return 6;
    default:
      return 0;
  }
}

export const DRIVER_AVAILABILITY_LABELS: Record<DriverAvailabilityStatus, string> = {
  available: 'Tersedia',
  busy: 'Sedang bertugas',
  offline: 'Offline',
};

export const WHATSAPP_STATUS_LABELS: Record<WhatsAppConfirmationStatus, string> = {
  not_sent: 'Belum dikirim',
  whatsapp_opened: 'WhatsApp dibuka',
  sent_confirmed: 'Dikonfirmasi terkirim oleh Admin',
};

export const ORDER_ACTIVITY_LABELS: Record<OrderActivityType, string> = {
  order_confirmed: 'Pesanan dikonfirmasi',
  order_auto_created: 'Pesanan masuk otomatis',
  area_review_approved: 'Area Jastip disetujui Admin',
  area_review_rejected: 'Area Jastip ditolak Admin',
  driver_assigned: 'Driver ditugaskan',
  driver_changed: 'Driver diganti',
  driver_unassigned: 'Penugasan driver dikosongkan',
  driver_offered: 'Penawaran dikirim ke driver',
  driver_accepted: 'Driver menerima tugas',
  driver_rejected: 'Driver menolak tugas',
  driver_offer_expired: 'Penawaran driver kedaluwarsa',
  no_driver_available: 'Tidak ada driver tersedia',
  products_available: 'Produk tersedia',
  products_unavailable: 'Produk tidak tersedia',
  jastip_price_proposed: 'Harga aktual Jastip dikirim driver',
  jastip_price_recalculated: 'Harga aktual & DP diperbarui',
  jastip_price_approved: 'Pembeli menyetujui harga aktual',
  dp_proof_submitted: 'Bukti DP 70% diunggah',
  dp_verified: 'DP 70% terverifikasi',
  dp_rejected: 'Bukti DP ditolak',
  receipt_uploaded: 'Bukti pembelian diunggah driver',
  issue_reported: 'Kendala dilaporkan',
  issue_resolved: 'Kendala diselesaikan',
  final_payment_collected: 'Pembayaran akhir diterima',
  status_changed: 'Perubahan status pesanan',
  order_completed: 'Pesanan selesai',
  whatsapp_notification: 'Notifikasi WhatsApp',
  address_verified_in_area: 'Alamat terverifikasi dalam area',
  address_routing_failed: 'Routing OSRM backend gagal (ongkir dikosongkan)',
  address_out_of_area: 'Alamat di luar area layanan',
  address_not_found: 'Alamat tidak ditemukan / butuh Admin',
  address_needs_confirmation: 'Perlu konfirmasi pembeli / tinjauan Admin',
  address_backend_verified: 'Alamat & rute OSRM terverifikasi backend',
  regular_price_shipping_approved: 'Pembeli menyetujui harga & ongkir',
  regular_area_exception_approved: 'Pengecualian area disetujui Admin',
  regular_area_rejected: 'Area/alamat ditolak Admin',
  regular_shipping_recalculated: 'Ongkir pesanan reguler dihitung ulang',
  service_area_updated_for_order: 'Area layanan pesanan diperbarui Admin',
};

export function isOrderConfirmedStatus(order: {
  shipping_confirmed: boolean;
  status: OrderLifecycleStatus;
}): boolean {
  return (
    order.shipping_confirmed ||
    order.status !== 'awaiting_admin_confirmation'
  );
}

export function isExceptionOrder(order: {
  status: OrderLifecycleStatus;
  dispatch_status?: string | null;
  dp_status?: DpStatus;
  issue_category?: string | null;
  service_area_review_status?: string | null;
  address_verification_status?: string | null;
  routing_status?: string | null;
}): boolean {
  return (
    order.status === 'issue_reported' ||
    (order.status === 'waiting_driver' && order.dispatch_status !== 'searching') ||
    order.status === 'awaiting_area_approval' ||
    order.status === 'awaiting_admin_confirmation' ||
    order.status === 'dp_pending_verification' ||
    order.dp_status === 'pending_verification' ||
    order.service_area_review_status === 'pending' ||
    order.address_verification_status === 'out_of_area' ||
    order.address_verification_status === 'address_not_found' ||
    order.address_verification_status === 'needs_confirmation' ||
    order.routing_status === 'failed' ||
    Boolean(order.issue_category)
  );
}

export function getStatusBadgeClass(status: OrderLifecycleStatus): string {
  switch (status) {
    case 'completed':
    case 'dp_verified':
      return 'bg-[#5B8C68]/15 text-[#245C43]';
    case 'issue_reported':
    case 'cancelled':
      return 'bg-red-50 text-red-700';
    case 'waiting_driver':
    case 'awaiting_area_approval':
    case 'awaiting_price_confirmation':
    case 'awaiting_dp_payment':
    case 'dp_pending_verification':
    case 'awaiting_admin_confirmation':
      return 'bg-amber-50 text-amber-800';
    case 'awaiting_driver_acceptance':
    case 'driver_assigned':
    case 'heading_to_umkm':
    case 'checking_availability':
    case 'purchasing':
    case 'picking_up':
    case 'picked_up':
    case 'delivering':
      return 'bg-sky-50 text-sky-800';
    default:
      return 'bg-[#DCE5DC]/70 text-[#245C43]';
  }
}
