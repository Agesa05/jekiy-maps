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

export type OrderType = 'regular' | 'custom_jastip';

export type ServiceAreaStatus = 'inside' | 'outside' | 'unknown';

export type ServiceAreaReviewStatus = 'not_required' | 'pending' | 'approved' | 'rejected';

export type JastipItemAvailabilityStatus = 'pending' | 'available' | 'partial' | 'unavailable';

export type OrderLifecycleStatus =
  | 'waiting_driver'
  | 'awaiting_area_approval'
  | 'awaiting_driver_acceptance'
  | 'heading_to_umkm'
  | 'checking_availability'
  | 'awaiting_price_confirmation'
  | 'awaiting_dp_payment'
  | 'dp_pending_verification'
  | 'dp_verified'
  | 'purchasing'
  | 'picked_up'
  | 'delivering'
  | 'completed'
  | 'issue_reported'
  | 'cancelled'
  // Legacy statuses kept for backward compatibility
  | 'awaiting_admin_confirmation'
  | 'confirmed'
  | 'driver_assigned'
  | 'picking_up';

export type PaymentStatus = 'unpaid' | 'paid' | 'refunded';

export type SettlementStatus = 'pending' | 'settled';

export type DriverAvailabilityStatus = 'available' | 'busy' | 'offline';

export type DpStatus =
  | 'not_required'
  | 'waiting_availability'
  | 'awaiting_payment'
  | 'pending_verification'
  | 'verified'
  | 'rejected';

export type DpPaymentMethod = 'bank_transfer' | 'qris';

export type DpVerificationEventType =
  | 'dp_required'
  | 'dp_recalculated'
  | 'dp_proof_submitted'
  | 'dp_verified'
  | 'dp_rejected'
  | 'dp_resubmitted';

export type ProductsAvailabilityStatus = 'unchecked' | 'available' | 'partial' | 'unavailable';

export type DispatchStatus =
  | 'searching'
  | 'offered'
  | 'accepted'
  | 'waiting_driver'
  | 'manual';

export type IssueCategory =
  | 'no_driver'
  | 'driver_rejected_timeout'
  | 'product_unavailable'
  | 'dp_payment_issue'
  | 'address_issue'
  | 'other';

export type OfferStatus =
  | 'offered'
  | 'accepted'
  | 'rejected'
  | 'expired'
  | 'reassigned'
  | 'cancelled'
  | 'completed';

export type AdminNotificationCategory =
  | 'no_driver'
  | 'driver_rejected_timeout'
  | 'product_unavailable'
  | 'out_of_area_jastip'
  | 'jastip_price_issue'
  | 'dp_pending_verification'
  | 'dp_payment_issue'
  | 'address_issue'
  | 'other';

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
  | 'order_auto_created'
  | 'area_review_approved'
  | 'area_review_rejected'
  | 'driver_assigned'
  | 'driver_changed'
  | 'driver_unassigned'
  | 'driver_offered'
  | 'driver_accepted'
  | 'driver_rejected'
  | 'driver_offer_expired'
  | 'no_driver_available'
  | 'products_available'
  | 'products_unavailable'
  | 'jastip_price_proposed'
  | 'jastip_price_recalculated'
  | 'jastip_price_approved'
  | 'dp_proof_submitted'
  | 'dp_verified'
  | 'dp_rejected'
  | 'receipt_uploaded'
  | 'issue_reported'
  | 'issue_resolved'
  | 'final_payment_collected'
  | 'status_changed'
  | 'order_completed'
  | 'whatsapp_notification'
  | 'address_verified_in_area'
  | 'address_routing_failed'
  | 'address_out_of_area'
  | 'address_not_found'
  | 'address_needs_confirmation'
  | 'address_backend_verified'
  | 'regular_price_shipping_approved'
  | 'regular_area_exception_approved'
  | 'regular_area_rejected'
  | 'regular_shipping_recalculated'
  | 'service_area_updated_for_order';

export type AddressVerificationStatus =
  | 'unverified'
  | 'verified_in_area'
  | 'out_of_area'
  | 'address_not_found'
  | 'needs_confirmation'
  | 'admin_approved'
  | 'admin_rejected';

export type AddressVerificationOutcome =
  | 'in_area'
  | 'out_of_area'
  | 'address_not_found'
  | 'coord_mismatch'
  | 'driver_gps_invalid'
  | 'needs_buyer_confirmation'
  | 'admin_approved_exception'
  | 'admin_rejected'
  | 'admin_area_updated'
  | 'routing_failed'
  | 'shipping_calculated';

export type AddressVerificationSource =
  | 'backend_edge_fn'
  | 'driver_exception_report'
  | 'admin_review';

export interface OrderAddressVerificationLogRow {
  id: string;
  order_id: string;
  actor_id: string | null;
  actor_role: 'driver' | 'admin' | 'system';
  outcome: AddressVerificationOutcome;
  previous_status: string | null;
  new_status: string | null;
  reported_latitude: number | null;
  reported_longitude: number | null;
  driver_gps_latitude?: number | null;
  driver_gps_longitude?: number | null;
  driver_gps_accuracy_m?: number | null;
  driver_gps_captured_at?: string | null;
  buyer_pin_latitude?: number | null;
  buyer_pin_longitude?: number | null;
  pin_mismatch_meters?: number | null;
  verification_source?: AddressVerificationSource | null;
  matched_service_area_id: string | null;
  matched_service_area_name: string | null;
  routing_provider: string | null;
  route_distance_km: number | null;
  route_duration_minutes: number | null;
  notes: string | null;
  created_at: string;
}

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
  last_latitude?: number | null;
  last_longitude?: number | null;
  location_updated_at?: string | null;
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
  offer_status?: OfferStatus;
  offer_expires_at?: string | null;
  responded_at?: string | null;
  distance_to_pickup_km?: number | null;
  rejection_reason?: string | null;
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

export interface OrderDpVerificationLogRow {
  id: string;
  order_id: string;
  event_type: DpVerificationEventType;
  payment_method: DpPaymentMethod | null;
  amount: number | null;
  proof_storage_path: string | null;
  previous_status: string | null;
  new_status: string;
  notes: string | null;
  actor_id: string | null;
  created_at: string;
}

export interface AdminNotificationRow {
  id: string;
  order_id: string | null;
  category: AdminNotificationCategory;
  title: string;
  body: string;
  is_read: boolean;
  read_at: string | null;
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
  checking_availability_at?: string | null;
  purchasing_at?: string | null;
  picked_up_at?: string | null;
  delivering_at?: string | null;
  completed_at?: string | null;
  // Migration 011: DP 70% fields
  dp_required?: boolean;
  dp_percent?: number;
  dp_amount?: number;
  remaining_product_amount?: number;
  final_payment_due?: number | null;
  final_payment_collected_at?: string | null;
  dp_status?: DpStatus;
  dp_payment_method?: DpPaymentMethod | null;
  dp_amount_submitted?: number | null;
  dp_paid_at?: string | null;
  dp_proof_storage_path?: string | null;
  dp_proof_file_name?: string | null;
  dp_proof_mime_type?: string | null;
  dp_proof_uploaded_at?: string | null;
  dp_buyer_note?: string | null;
  dp_verified_at?: string | null;
  dp_verified_by?: string | null;
  dp_rejected_at?: string | null;
  dp_rejection_reason?: string | null;
  // Migration 011: product availability check
  products_availability_status?: ProductsAvailabilityStatus;
  products_checked_at?: string | null;
  products_checked_by?: string | null;
  products_availability_note?: string | null;
  // Migration 011: auto-dispatch
  dispatch_status?: DispatchStatus;
  dispatch_offer_expires_at?: string | null;
  dispatch_attempt_count?: number;
  // Migration 011: exception/issue reporting
  issue_category?: IssueCategory | null;
  issue_description?: string | null;
  issue_reported_at?: string | null;
  issue_reported_by?: string | null;
  issue_resolved_at?: string | null;
  // Migration 012: regular vs custom_jastip separation & service area
  order_type?: OrderType;
  pickup_place_name?: string | null;
  pickup_address?: string | null;
  pickup_latitude?: number | null;
  pickup_longitude?: number | null;
  pickup_location_notes?: string | null;
  service_area_status?: ServiceAreaStatus;
  service_area_id?: string | null;
  service_area_name_snapshot?: string | null;
  service_area_review_status?: ServiceAreaReviewStatus;
  service_area_reviewed_at?: string | null;
  service_area_reviewed_by?: string | null;
  service_area_review_note?: string | null;
  jastip_service_fee?: number | null;
  jastip_fee_configured?: boolean;
  actual_product_subtotal?: number | null;
  actual_price_confirmed_at?: string | null;
  actual_price_confirmed_by?: string | null;
  buyer_price_approved_at?: string | null;
  buyer_price_approved_by?: string | null;
  purchase_receipt_storage_path?: string | null;
  purchase_receipt_file_name?: string | null;
  purchase_receipt_mime_type?: string | null;
  purchase_receipt_uploaded_at?: string | null;
  // Migration 014: combined Driver + Admin address verification & backend GPS/OSRM audit
  address_verification_status?: AddressVerificationStatus | null;
  address_verified_at?: string | null;
  address_verified_by?: string | null;
  address_verification_note?: string | null;
  address_verified_latitude?: number | null;
  address_verified_longitude?: number | null;
  driver_check_latitude?: number | null;
  driver_check_longitude?: number | null;
  driver_check_accuracy_m?: number | null;
  driver_check_captured_at?: string | null;
  address_coord_mismatch_m?: number | null;
  address_verification_source?: AddressVerificationSource | null;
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

export interface ServiceAreaRow {
  id: string;
  name: string;
  center_latitude: number;
  center_longitude: number;
  radius_km: number;
  is_active: boolean;
  priority: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
}

export interface JastipSettingsRow {
  id: number;
  is_configured: boolean;
  jastip_service_fee: number | null;
  offer_timeout_seconds: number;
  notes: string | null;
  updated_at: string;
  updated_by: string | null;
}

export interface CustomJastipItemRow {
  id: string;
  order_id: string;
  item_order: number;
  item_name: string;
  quantity: number;
  item_notes: string | null;
  reference_photo_path: string | null;
  reference_photo_name: string | null;
  reference_photo_mime: string | null;
  availability_status: JastipItemAvailabilityStatus;
  found_quantity: number;
  actual_unit_price: number | null;
  actual_line_total: number;
  driver_item_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderWithDetails extends OrderRow {
  order_stops: OrderStopRow[];
  order_items: OrderItemRow[];
  custom_jastip_items?: CustomJastipItemRow[];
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

