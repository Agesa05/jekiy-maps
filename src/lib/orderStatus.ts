import type {
  DriverAvailabilityStatus,
  OrderActivityType,
  OrderLifecycleStatus,
  WhatsAppConfirmationStatus,
} from '@/src/types';

export const ORDER_STATUS_LABELS: Record<OrderLifecycleStatus, string> = {
  awaiting_admin_confirmation: 'Menunggu konfirmasi Admin',
  confirmed: 'Terkonfirmasi',
  driver_assigned: 'Driver ditugaskan',
  heading_to_umkm: 'Dalam perjalanan mengambil',
  picking_up: 'Dalam perjalanan mengambil',
  picked_up: 'Pesanan diambil',
  delivering: 'Dalam pengantaran',
  completed: 'Selesai',
  cancelled: 'Dibatalkan',
};

export const ORDER_STATUS_SELECT_OPTIONS: OrderLifecycleStatus[] = [
  'awaiting_admin_confirmation',
  'confirmed',
  'driver_assigned',
  'heading_to_umkm',
  'picked_up',
  'delivering',
  'completed',
  'cancelled',
];

export const ORDER_TRACKING_STEPS: Array<{
  key: OrderLifecycleStatus;
  label: string;
}> = [
  { key: 'awaiting_admin_confirmation', label: 'Menunggu konfirmasi Admin' },
  { key: 'confirmed', label: 'Terkonfirmasi' },
  { key: 'driver_assigned', label: 'Driver ditugaskan' },
  { key: 'heading_to_umkm', label: 'Dalam perjalanan mengambil' },
  { key: 'picked_up', label: 'Pesanan diambil' },
  { key: 'delivering', label: 'Dalam pengantaran' },
  { key: 'completed', label: 'Selesai' },
];

export function getOrderStepIndex(status: OrderLifecycleStatus): number {
  if (status === 'cancelled') return -1;
  if (status === 'picking_up') return 3;
  return ORDER_TRACKING_STEPS.findIndex((s) => s.key === status);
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
  driver_assigned: 'Driver ditugaskan',
  driver_changed: 'Driver diganti',
  driver_unassigned: 'Penugasan driver dikosongkan',
  status_changed: 'Perubahan status pengantaran',
  order_completed: 'Pesanan selesai',
  whatsapp_notification: 'Notifikasi WhatsApp',
};

export function isOrderConfirmedStatus(order: {
  shipping_confirmed: boolean;
  status: OrderLifecycleStatus;
}): boolean {
  return (
    order.shipping_confirmed ||
    order.status === 'confirmed' ||
    order.status === 'driver_assigned' ||
    order.status === 'heading_to_umkm' ||
    order.status === 'picking_up' ||
    order.status === 'picked_up' ||
    order.status === 'delivering' ||
    order.status === 'completed'
  );
}
