import type { ModerationStatus, UmkmCategory, WeeklySchedule } from './umkm';

/**
 * Prepared interfaces for future JEKIY platform modules:
 * - UMKM Owner Portal
 * - JEKIY Driver Dispatch
 * - Admin Moderation & Operations
 * Not wired to live backends in Stage 1.
 */

export type PlatformRole = 'public' | 'umkm_owner' | 'driver' | 'admin';

export interface UmkmOwnerProfile {
  ownerId: string;
  fullName: string;
  phoneNumber: string;
  managedUmkmIds: string[];
  verifiedAt?: string;
}

export interface UmkmRegistrationDraft {
  proposedName: string;
  category: UmkmCategory;
  description: string;
  locationId: string;
  proposedSchedule: WeeklySchedule;
  submittedByOwnerId: string;
  moderationStatus: ModerationStatus;
}

export interface DriverProfile {
  driverId: string;
  fullName: string;
  vehicleType: 'motor';
  operatingArea: string;
  isAvailable: boolean;
}

export type OrderStatus =
  | 'draft'
  | 'awaiting_confirmation'
  | 'preparing'
  | 'picked_up'
  | 'delivered'
  | 'cancelled';

export interface DeliveryOrderItem {
  menuItemId: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface DeliveryOrderDraft {
  orderId: string;
  umkmId: string;
  customerName: string;
  deliveryAddress: string;
  items: DeliveryOrderItem[];
  subtotal: number;
  estimatedDeliveryFee: number;
  assignedDriverId?: string;
  status: OrderStatus;
  createdAt: string;
}

export interface AdminModerationRecord {
  recordId: string;
  umkmId: string;
  reviewerId: string;
  decision: ModerationStatus;
  notes?: string;
  reviewedAt: string;
}
