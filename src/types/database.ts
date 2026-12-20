import type { DayOfWeek, ModerationStatus } from './umkm';

export type UserRole = 'customer' | 'umkm_owner' | 'driver' | 'admin';

export type SelfAssignableRole = 'customer' | 'umkm_owner';

export interface ProfileRow {
  id: string;
  full_name: string;
  phone: string | null;
  avatar_url: string | null;
  role: UserRole;
  created_at: string;
}

export interface CategoryRow {
  id: string;
  name: string;
  slug: string;
  icon: string;
  created_at: string;
}

export interface LocationRow {
  id: string;
  name: string;
  address: string;
  village: string;
  district: string;
  landmark_note: string | null;
  latitude: number;
  longitude: number;
  created_at: string;
}

export interface UmkmRow {
  id: string;
  owner_id: string;
  location_id: string;
  category_id: string;
  business_name: string;
  slug: string;
  short_description: string | null;
  description: string;
  phone: string | null;
  whatsapp_number: string | null;
  image_url: string | null;
  featured: boolean;
  status: ModerationStatus;
  created_at: string;
  updated_at: string;
}

export interface BusinessHourRow {
  id: string;
  umkm_id: string;
  day_of_week: DayOfWeek;
  opening_time: string | null;
  closing_time: string | null;
  is_closed: boolean;
}

export interface MenuRow {
  id: string;
  umkm_id: string;
  name: string;
  description: string;
  price: number;
  image_url: string | null;
  is_available: boolean;
  is_recommended: boolean;
  created_at: string;
}

export interface UmkmJoinedRow extends UmkmRow {
  location: LocationRow | null;
  category: CategoryRow | null;
  business_hours: BusinessHourRow[];
  menus: MenuRow[];
}

export type RoutingStatus =
  | 'calculated'
  | 'failed'
  | 'missing_coordinates'
  | 'pending_admin_review';

export type OrderLifecycleStatus =
  | 'awaiting_admin_confirmation'
  | 'confirmed'
  | 'driver_assigned'
  | 'heading_to_umkm'
  | 'picking_up'
  | 'picked_up'
  | 'delivering'
  | 'completed'
  | 'cancelled';

export type PaymentStatus = 'unpaid' | 'paid' | 'refunded';

export type SettlementStatus = 'pending' | 'settled';

export type DriverAvailabilityStatus = 'available' | 'busy' | 'offline';

export type WhatsAppConfirmationStatus =
  | 'not_sent'
  | 'whatsapp_opened'
  | 'sent_confirmed';

export type OrderCommunicationEventType =
  | 'whatsapp_opened'
  | 'whatsapp_resent'
  | 'sent_confirmed'
  | 'invalid_phone_warning'
  | 'driver_info_opened'
  | 'driver_info_resent'
  | 'driver_info_sent_confirmed';

export type OrderActivityType =
  | 'order_confirmed'
  | 'driver_assigned'
  | 'driver_changed'
  | 'driver_unassigned'
  | 'status_changed'
  | 'order_completed'
  | 'whatsapp_notification';

export interface OrderCommunicationLogRow {
  id: string;
  order_id: string;
  channel: 'whatsapp';
  event_type: OrderCommunicationEventType;
  communication_status: WhatsAppConfirmationStatus;
  recipient_phone: string | null;
  notes: string | null;
  actor_id: string | null;
  created_at: string;
}

export interface DriverAvailabilityRow {
  driver_id: string;
  availability_status: DriverAvailabilityStatus;
  updated_at: string;
}

export interface OrderAssignmentRow {
  id: string;
  order_id: string;
  driver_id: string;
  assigned_by: string | null;
  assigned_at: string;
  unassigned_at: string | null;
  is_active: boolean;
  change_reason: string | null;
}

export interface OrderActivityLogRow {
  id: string;
  order_id: string;
  activity_type: OrderActivityType;
  from_value: string | null;
  to_value: string | null;
  notes: string | null;
  actor_id: string | null;
  created_at: string;
}

export interface DriverNotificationRow {
  id: string;
  driver_id: string;
  order_id: string;
  title: string;
  body: string;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface ShippingSettingsRow {
  id: number;
  base_distance_km: number;
  base_fee: number;
  extra_fee_per_km: number;
  extra_umkm_fee: number;
  jekiy_share_percent: number;
  driver_share_percent: number;
  admin_whatsapp_number: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface OrderRow {
  id: string;
  order_code: string;
  customer_id: string | null;
  customer_name: string;
  customer_phone: string | null;
  driver_id: string | null;
  delivery_address: string;
  delivery_latitude: number | null;
  delivery_longitude: number | null;
  notes: string | null;
  snapshot_base_distance_km: number;
  snapshot_base_fee: number;
  snapshot_extra_fee_per_km: number;
  snapshot_extra_umkm_fee: number;
  snapshot_jekiy_share_percent: number;
  snapshot_driver_share_percent: number;
  routing_status: RoutingStatus;
  routing_provider: string | null;
  route_distance_km: number | null;
  route_duration_minutes: number | null;
  total_umkm: number;
  additional_distance_km: number | null;
  additional_km_billed: number | null;
  distance_fee: number | null;
  umkm_extra_fee: number | null;
  total_shipping_fee: number | null;
  product_subtotal: number;
  total_estimated_payment: number | null;
  jekiy_share: number | null;
  driver_share: number | null;
  shipping_confirmed: boolean;
  shipping_confirmed_at: string | null;
  shipping_confirmed_by: string | null;
  driver_assigned_at?: string | null;
  driver_assigned_by?: string | null;
  driver_accepted_at?: string | null;
  heading_to_umkm_at?: string | null;
  picked_up_at?: string | null;
  delivering_at?: string | null;
  completed_at?: string | null;
  status: OrderLifecycleStatus;
  payment_status: PaymentStatus;
  settlement_status: SettlementStatus;
  settled_at: string | null;
  whatsapp_confirmation_status?: WhatsAppConfirmationStatus;
  whatsapp_opened_at?: string | null;
  whatsapp_sent_confirmed_at?: string | null;
  whatsapp_sent_confirmed_by?: string | null;
  whatsapp_send_count?: number;
  driver_wa_notification_status?: WhatsAppConfirmationStatus;
  driver_wa_opened_at?: string | null;
  driver_wa_sent_confirmed_at?: string | null;
  driver_wa_sent_confirmed_by?: string | null;
  driver_wa_send_count?: number;
  created_at: string;
  updated_at: string;
}

export interface OrderStopRow {
  id: string;
  order_id: string;
  umkm_id: string;
  pickup_order: number;
  umkm_name_snapshot: string;
  location_address_snapshot: string;
  location_lat_snapshot: number | null;
  location_lng_snapshot: number | null;
  picked_up: boolean;
  picked_up_at: string | null;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  umkm_id: string;
  menu_id: string | null;
  item_name_snapshot: string;
  unit_price_snapshot: number;
  quantity: number;
  line_total: number;
}

export interface OrderWithDetails extends OrderRow {
  order_stops: OrderStopRow[];
  order_items: OrderItemRow[];
}

export type DepositStatus =
  | 'unpaid'
  | 'pending_verification'
  | 'verified'
  | 'overdue';

export type DepositPaymentMethod = 'bank_transfer' | 'qris';

export type DepositVerificationEventType =
  | 'proof_submitted'
  | 'proof_resubmitted'
  | 'approved'
  | 'rejected';

export interface CommissionSettingsRow {
  id: number;
  product_commission_percent: number;
  daily_deadline_hour: number;
  daily_deadline_minute: number;
  bank_name: string | null;
  account_number: string | null;
  account_holder: string | null;
  qris_enabled?: boolean;
  qris_merchant_name?: string | null;
  qris_image_storage_path?: string | null;
  qris_instructions?: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface DriverDailyDepositRow {
  id: string;
  driver_id: string;
  deposit_date: string;
  due_at: string;
  total_orders: number;
  total_product_subtotal: number;
  total_umkm_share: number;
  total_product_commission: number;
  total_shipping_fee: number;
  total_driver_shipping_share: number;
  total_shipping_commission: number;
  total_deposit_due: number;
  status: DepositStatus;
  payment_method?: DepositPaymentMethod | null;
  payment_amount_submitted?: number | null;
  paid_at?: string | null;
  proof_storage_path: string | null;
  proof_file_name: string | null;
  proof_mime_type: string | null;
  proof_uploaded_at: string | null;
  driver_note: string | null;
  submitted_at: string | null;
  verified_at: string | null;
  verified_by: string | null;
  rejected_at: string | null;
  rejection_reason: string | null;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriverDepositVerificationLogRow {
  id: string;
  deposit_id: string;
  driver_id: string;
  deposit_date: string;
  event_type: DepositVerificationEventType;
  payment_method: DepositPaymentMethod | null;
  amount: number;
  proof_storage_path: string | null;
  notes: string | null;
  actor_id: string | null;
  created_at: string;
}

export interface DriverCommissionEntryRow {
  id: string;
  deposit_id: string;
  order_id: string;
  driver_id: string;
  order_code_snapshot: string;
  deposit_date: string;
  product_subtotal_snapshot: number;
  product_commission_percent_snapshot: number;
  umkm_share_snapshot: number;
  jekiy_product_commission_snapshot: number;
  shipping_fee_snapshot: number;
  shipping_commission_percent_snapshot: number;
  driver_shipping_share_snapshot: number;
  jekiy_shipping_commission_snapshot: number;
  total_driver_deposit_snapshot: number;
  order_completed_at: string;
  created_at: string;
}

export interface DriverDailyDepositWithEntries extends DriverDailyDepositRow {
  entries: DriverCommissionEntryRow[];
  verification_logs: DriverDepositVerificationLogRow[];
  effective_status: DepositStatus;
}

