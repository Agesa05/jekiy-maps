import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Clock,
  CreditCard,
  ExternalLink,
  Eye,
  FileText,
  History,
  Info,
  Loader2,
  MapPin,
  MessageCircle,
  Package,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Store,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import {
  DISPATCH_STATUS_LABELS,
  DP_EVENT_LABELS,
  DP_PAYMENT_METHOD_LABELS,
  DP_STATUS_LABELS,
  ISSUE_CATEGORY_LABELS,
  PRODUCT_AVAILABILITY_LABELS,
  calculateDpBreakdown,
  getAuthoritativeProductSubtotal,
} from '@/src/lib/dp';
import {
  DRIVER_AVAILABILITY_LABELS,
  ORDER_ACTIVITY_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUS_SELECT_OPTIONS,
  ORDER_TYPE_LABELS,
  WHATSAPP_STATUS_LABELS,
  getStatusBadgeClass,
  isExceptionOrder,
  isOrderConfirmedStatus,
} from '@/src/lib/orderStatus';
import {
  ADDRESS_VERIFICATION_OUTCOME_LABELS,
  ADDRESS_VERIFICATION_STATUS_LABELS,
  isRegularAddressVerified,
  isRegularOrderM14Managed,
} from '@/src/lib/regularAddressVerification';
import { buildExternalNavigationUrl, buildOsmViewUrl } from '@/src/lib/serviceArea';
import {
  buildCustomerConfirmationWhatsAppUrl,
  buildDriverAssignedWhatsAppUrl,
  calculateShippingBreakdown,
  formatDistanceKm,
  validateIndonesianWhatsAppNumber,
} from '@/src/lib/shipping';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  fetchServiceAreas,
  getJastipAssetSignedUrl,
  reviewJastipServiceAreaAsAdmin,
} from '@/src/services/jastipService';
import {
  assignDriverToOrderAsAdmin,
  confirmOrderShippingAsAdmin,
  dispatchOrderToNearestDriver,
  fetchAdminNotifications,
  fetchOrderAddressVerificationLogs,
  fetchOrderDpVerificationLogs,
  getDpProofSignedUrl,
  markAdminNotificationRead,
  markAllAdminNotificationsRead,
  recordOrderActivityLog,
  recordOrderCommunicationLog,
  resolveOrderIssueAsAdmin,
  reviewRegularOrderAreaAsAdmin,
  updateDriverWaNotificationStatusAsAdmin,
  updateOrderAsAdmin,
  updateOrderWhatsAppStatusAsAdmin,
  verifyOrderDpAsAdmin,
  type AddressVerificationLogsQueryResult,
  type AdminNotificationsQueryResult,
  type AdminRegularAreaReviewDecision,
  type CommunicationLogsQueryResult,
  type DpVerificationLogsQueryResult,
  type DriverAvailabilityQueryResult,
  type OrderActivityLogsQueryResult,
  type OrderAssignmentsQueryResult,
  type OrdersQueryResult,
} from '@/src/services/shippingService';
import type {
  DriverAvailabilityStatus,
  JastipItemAvailabilityStatus,
  OrderActivityLogRow,
  OrderAddressVerificationLogRow,
  OrderAssignmentRow,
  OrderCommunicationEventType,
  OrderCommunicationLogRow,
  OrderDpVerificationLogRow,
  OrderLifecycleStatus,
  OrderType,
  OrderWithDetails,
  PaymentStatus,
  ProfileRow,
  RoutingStatus,
  ServiceAreaRow,
  SettlementStatus,
  WhatsAppConfirmationStatus,
} from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

interface OrdersManagementPanelProps {
  ordersResult: OrdersQueryResult | null;
  communicationLogsResult?: CommunicationLogsQueryResult | null;
  driverAvailabilityResult?: DriverAvailabilityQueryResult | null;
  orderAssignmentsResult?: OrderAssignmentsQueryResult | null;
  orderActivityLogsResult?: OrderActivityLogsQueryResult | null;
  drivers: ProfileRow[];
  allProfiles?: ProfileRow[];
  onUpdated: () => Promise<void>;
}

const COMM_EVENT_LABELS: Record<OrderCommunicationEventType, string> = {
  whatsapp_opened: 'WhatsApp konfirmasi dibuka',
  whatsapp_resent: 'WhatsApp konfirmasi dikirim ulang',
  sent_confirmed: 'Dikonfirmasi terkirim oleh Admin',
  invalid_phone_warning: 'Peringatan nomor WhatsApp tidak valid',
  driver_info_opened: 'WhatsApp info driver dibuka',
  driver_info_resent: 'WhatsApp info driver dikirim ulang',
  driver_info_sent_confirmed: 'Info driver dikonfirmasi terkirim oleh Admin',
};

const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  unpaid: 'Belum Dibayar',
  paid: 'Lunas',
  refunded: 'Dikembalikan',
};

const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = {
  pending: 'Belum Settle',
  settled: 'Sudah Settle',
};

function getPaymentBadgeClass(status: PaymentStatus): string {
  switch (status) {
    case 'paid':
      return 'border border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]';
    case 'refunded':
      return 'border border-red-200 bg-red-50 text-red-800';
    default:
      return 'border border-amber-300 bg-amber-50 text-amber-900';
  }
}

function getSettlementBadgeClass(status: SettlementStatus): string {
  return status === 'settled'
    ? 'border border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]'
    : 'border border-amber-300 bg-amber-50 text-amber-900';
}

function getWhatsAppBadgeClass(status: WhatsAppConfirmationStatus): string {
  if (status === 'sent_confirmed') {
    return 'border border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]';
  }
  if (status === 'whatsapp_opened') {
    return 'border border-amber-300 bg-amber-50 text-amber-900';
  }
  return 'border border-[#C9D4CB] bg-[#F4F6F4] text-[#3E4F45]';
}

function getOrderStatusPillBorder(status: OrderLifecycleStatus): string {
  switch (status) {
    case 'completed':
    case 'dp_verified':
      return 'border border-[#9BC0A4]';
    case 'issue_reported':
    case 'cancelled':
      return 'border border-red-200';
    case 'waiting_driver':
    case 'awaiting_area_approval':
    case 'awaiting_price_confirmation':
    case 'awaiting_dp_payment':
    case 'dp_pending_verification':
    case 'awaiting_admin_confirmation':
      return 'border border-amber-300';
    default:
      return 'border border-sky-200';
  }
}

type AccordionSectionKey =
  | 'products'
  | 'stops'
  | 'shipping'
  | 'whatsapp'
  | 'verification'
  | 'timeline'
  | 'admin_actions';

function OrderAccordionSection({
  title,
  icon,
  meta,
  metaTone = 'neutral',
  open,
  onToggle,
  children,
}: {
  title: string;
  icon: React.ReactNode;
  meta?: string;
  metaTone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info';
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const metaCls =
    metaTone === 'success'
      ? 'border border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]'
      : metaTone === 'warning'
        ? 'border border-amber-300 bg-amber-50 text-amber-900'
        : metaTone === 'danger'
          ? 'border border-red-200 bg-red-50 text-red-800'
          : metaTone === 'info'
            ? 'border border-sky-200 bg-sky-50 text-sky-900'
            : 'border border-[#D0DAD1] bg-white text-[#3E4F45]';

  return (
    <div className="overflow-hidden rounded-xl border border-[#DCE5DC] bg-white">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          'flex min-h-[44px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors cursor-pointer sm:px-4',
          open ? 'bg-[#F8F5EC] border-b border-[#DCE5DC]' : 'bg-white hover:bg-[#F8F5EC]/70'
        )}
      >
        <span className="flex min-w-0 items-center gap-2 text-xs font-bold text-[#26352C]">
          <span className="shrink-0 text-[#245C43]">{icon}</span>
          <span className="truncate">{title}</span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {meta && (
            <span
              className={cn(
                'hidden rounded-md px-2 py-0.5 text-[10px] font-bold sm:inline-flex',
                metaCls
              )}
            >
              {meta}
            </span>
          )}
          <ChevronDown
            className={cn(
              'h-4 w-4 text-[#4A5A50] transition-transform duration-150',
              open && 'rotate-180 text-[#245C43]'
            )}
            aria-hidden="true"
          />
        </span>
      </button>
      {open && <div className="p-3.5 sm:p-4">{children}</div>}
    </div>
  );
}

const ROUTING_STATUS_LABELS: Record<RoutingStatus, string> = {
  calculated: 'Rute Dihitung',
  failed: 'Routing Gagal',
  missing_coordinates: 'Koordinat Kurang',
  pending_admin_review: 'Tinjauan Admin',
};

const JASTIP_ITEM_AVAILABILITY_LABELS: Record<JastipItemAvailabilityStatus, string> = {
  pending: 'Belum dicek',
  available: 'Tersedia',
  partial: 'Sebagian',
  unavailable: 'Tidak tersedia',
};

const ADMIN_NOTIF_CATEGORY_LABELS: Record<string, string> = {
  ...ISSUE_CATEGORY_LABELS,
  out_of_area_jastip: 'Jastip Luar Area',
  jastip_price_issue: 'Harga Jastip',
};

function formatRupiah(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  return `Rp${Math.round(Number(amount)).toLocaleString('id-ID')}`;
}

/**
 * Opens a strictly validated https://wa.me/62... URL via anchor click
 * (avoids window.open popup crashes inside embedded/iframe previews).
 */
function triggerSafeExternalWhatsAppLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'wa.me') {
      return false;
    }
    const anchor = document.createElement('a');
    anchor.href = parsed.toString();
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    return true;
  } catch {
    return false;
  }
}

function resolveProfileLabel(
  profileId: string | null | undefined,
  profilesById: Map<string, ProfileRow>
): string {
  if (!profileId) return '—';
  const matched = profilesById.get(profileId);
  if (matched?.full_name) return matched.full_name;
  return `Admin (${profileId.slice(0, 8)}…)`;
}

function OrderEditorCard({
  order,
  commLogs,
  commLogTableAvailable,
  assignments,
  assignmentsTableAvailable,
  activityLogs,
  activityLogsTableAvailable,
  dpLogs,
  dpLogsTableAvailable,
  addrVerifLogs,
  addrVerifLogsTableAvailable,
  serviceAreas,
  availabilityByDriverId,
  availabilityTableAvailable,
  drivers,
  profilesById,
  onUpdated,
  onOpenDpPreview,
  onOpenJastipPreview,
  onFeedback,
  onWarning,
  onError,
}: {
  order: OrderWithDetails;
  commLogs: OrderCommunicationLogRow[];
  commLogTableAvailable: boolean;
  assignments: OrderAssignmentRow[];
  assignmentsTableAvailable: boolean;
  activityLogs: OrderActivityLogRow[];
  activityLogsTableAvailable: boolean;
  dpLogs: OrderDpVerificationLogRow[];
  dpLogsTableAvailable: boolean;
  addrVerifLogs: OrderAddressVerificationLogRow[];
  addrVerifLogsTableAvailable: boolean;
  serviceAreas: ServiceAreaRow[];
  availabilityByDriverId: Record<string, DriverAvailabilityStatus>;
  availabilityTableAvailable: boolean;
  drivers: ProfileRow[];
  profilesById: Map<string, ProfileRow>;
  onUpdated: () => Promise<void>;
  onOpenDpPreview: (order: OrderWithDetails) => void;
  onOpenJastipPreview: (
    storagePath: string,
    title: string,
    mime: string | null | undefined
  ) => void;
  onFeedback: (msg: string) => void;
  onWarning: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [distanceInput, setDistanceInput] = useState(
    order.route_distance_km !== null ? String(order.route_distance_km) : ''
  );
  const [subtotalInput, setSubtotalInput] = useState(String(order.product_subtotal ?? 0));
  const [driverId, setDriverId] = useState(order.driver_id ?? '');
  const [assignReason, setAssignReason] = useState('');
  const [status, setStatus] = useState<OrderLifecycleStatus>(order.status);
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>(
    order.payment_status
  );
  const [settlementStatus, setSettlementStatus] = useState<SettlementStatus>(
    order.settlement_status
  );
  const [saving, setSaving] = useState(false);
  const [assigningDriver, setAssigningDriver] = useState(false);
  const [redispatching, setRedispatching] = useState(false);
  const [verifyingDp, setVerifyingDp] = useState(false);
  const [dpRejectReason, setDpRejectReason] = useState('');
  const [showDpRejectForm, setShowDpRejectForm] = useState(false);
  const [reviewingArea, setReviewingArea] = useState(false);
  const [areaReviewNote, setAreaReviewNote] = useState('');
  const [showAreaRejectForm, setShowAreaRejectForm] = useState(false);
  const [reviewingRegArea, setReviewingRegArea] = useState(false);
  const [regReviewNote, setRegReviewNote] = useState('');
  const [regSelectedAreaId, setRegSelectedAreaId] = useState(
    order.service_area_id ?? ''
  );
  const [regVerifiedDistanceInput, setRegVerifiedDistanceInput] = useState(
    order.route_distance_km !== null ? String(order.route_distance_km) : ''
  );
  const [showRegRejectForm, setShowRegRejectForm] = useState(false);
  const [resolvingIssue, setResolvingIssue] = useState(false);
  const [resolveTargetStatus, setResolveTargetStatus] = useState<
    | 'waiting_driver'
    | 'awaiting_area_approval'
    | 'driver_assigned'
    | 'checking_availability'
    | 'awaiting_price_confirmation'
    | 'awaiting_dp_payment'
    | 'cancelled'
  >('waiting_driver');
  const [resolveNote, setResolveNote] = useState('');
  const [waBusy, setWaBusy] = useState(false);
  const [driverWaBusy, setDriverWaBusy] = useState(false);
  const [lastWaUrl, setLastWaUrl] = useState<string | null>(null);
  const [lastDriverWaUrl, setLastDriverWaUrl] = useState<string | null>(null);
  const [waColumnMissing, setWaColumnMissing] = useState(false);
  const [driverWaColumnMissing, setDriverWaColumnMissing] = useState(false);
  const [localWaWarning, setLocalWaWarning] = useState<string | null>(null);
  const [detailExpanded, setDetailExpanded] = useState(false);
  const [openSections, setOpenSections] = useState<Record<AccordionSectionKey, boolean>>({
    products: false,
    stops: false,
    shipping: false,
    whatsapp: false,
    verification: false,
    timeline: false,
    admin_actions: false,
  });

  const toggleSection = (key: AccordionSectionKey) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const openSpecificSection = (key: AccordionSectionKey) => {
    setDetailExpanded(true);
    setOpenSections((prev) => ({ ...prev, [key]: true }));
  };

  // Synchronous mutex to prevent duplicate requests from rapid double-clicks
  const actionLockRef = useRef(false);

  // Keep form fields synced when Supabase Realtime updates the order (e.g., driver accepts/rejects/advances)
  useEffect(() => {
    setDistanceInput(order.route_distance_km !== null ? String(order.route_distance_km) : '');
    setSubtotalInput(String(order.product_subtotal ?? 0));
    setDriverId(order.driver_id ?? '');
    setStatus(order.status);
    setPaymentStatus(order.payment_status);
    setSettlementStatus(order.settlement_status);
  }, [
    order.updated_at,
    order.route_distance_km,
    order.product_subtotal,
    order.driver_id,
    order.status,
    order.payment_status,
    order.settlement_status,
  ]);

  const orderType: OrderType = order.order_type ?? 'regular';
  const isJastip = orderType === 'custom_jastip';
  const isM14Regular = isRegularOrderM14Managed(order);
  const isOrderConfirmed = isOrderConfirmedStatus(order);
  const isLegacyAwaitingAdmin = order.status === 'awaiting_admin_confirmation';
  const isOrderFinished = order.status === 'completed' || order.status === 'cancelled';
  const needsFallbackDispatch =
    isLegacyAwaitingAdmin ||
    order.status === 'issue_reported' ||
    order.status === 'awaiting_area_approval' ||
    (order.status === 'waiting_driver' && order.dispatch_status === 'waiting_driver');

  const authoritativeSubtotal = getAuthoritativeProductSubtotal(order);
  const hasConfirmedActualPrice = isJastip
    ? order.actual_product_subtotal !== null && order.actual_product_subtotal !== undefined
    : true;
  const jastipFeeValue =
    order.jastip_fee_configured &&
    order.jastip_service_fee !== null &&
    order.jastip_service_fee !== undefined
      ? Number(order.jastip_service_fee)
      : null;
  const dpCalc = calculateDpBreakdown(authoritativeSubtotal, order.total_shipping_fee);
  const dpRequired = order.dp_required ?? dpCalc.dpRequired;
  const dpAmount = order.dp_amount ?? dpCalc.dpAmount;
  const remainingProduct = order.remaining_product_amount ?? dpCalc.remainingProductAmount;
  const finalPaymentDue =
    order.final_payment_due ??
    (dpCalc.finalPaymentDue !== null
      ? dpCalc.finalPaymentDue + (isJastip && jastipFeeValue !== null ? jastipFeeValue : 0)
      : null);
  const dpStatus = order.dp_status ?? (dpRequired ? 'waiting_availability' : 'not_required');
  const availabilityStatus = order.products_availability_status ?? 'unchecked';
  const jastipItems = order.custom_jastip_items ?? [];
  const pickupNavUrl = isJastip
    ? buildExternalNavigationUrl(order.pickup_latitude, order.pickup_longitude)
    : null;
  const pickupOsmUrl = isJastip
    ? buildOsmViewUrl(order.pickup_latitude, order.pickup_longitude)
    : null;

  const handleReviewServiceArea = async (decision: 'approve' | 'reject') => {
    if (actionLockRef.current) return;
    if (decision === 'reject' && !areaReviewNote.trim()) {
      onError('Isi alasan penolakan permintaan luar area terlebih dahulu.');
      return;
    }
    actionLockRef.current = true;
    setReviewingArea(true);
    try {
      await reviewJastipServiceAreaAsAdmin(order.id, decision, areaReviewNote);
      setShowAreaRejectForm(false);
      setAreaReviewNote('');
      onFeedback(
        decision === 'approve'
          ? `Area Jastip ${order.order_code} disetujui! Sistem otomatis mencari driver terdekat.`
          : `Permintaan Jastip ${order.order_code} ditolak dan dibatalkan.`
      );
      await onUpdated();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal meninjau area layanan.');
    } finally {
      setReviewingArea(false);
      actionLockRef.current = false;
    }
  };

  const handleReviewRegularArea = async (decision: AdminRegularAreaReviewDecision) => {
    if (actionLockRef.current) return;
    if (!regReviewNote.trim()) {
      onError('Catatan keputusan Admin wajib diisi untuk jejak audit.');
      return;
    }
    if (decision === 'update_service_area' && !regSelectedAreaId) {
      onError('Pilih area layanan aktif terlebih dahulu.');
      return;
    }
    let parsedDist: number | null = null;
    if (regVerifiedDistanceInput.trim() !== '') {
      const n = Number(regVerifiedDistanceInput);
      if (!Number.isFinite(n) || n <= 0 || n > 500) {
        onError('Jarak terverifikasi harus berupa angka antara 0 dan 500 km.');
        return;
      }
      parsedDist = n;
    }

    actionLockRef.current = true;
    setReviewingRegArea(true);
    try {
      const updated = await reviewRegularOrderAreaAsAdmin({
        orderId: order.id,
        decision,
        note: regReviewNote.trim(),
        verifiedDistanceKm: parsedDist,
        serviceAreaId: decision === 'update_service_area' ? regSelectedAreaId : null,
      });
      setShowRegRejectForm(false);
      setRegReviewNote('');
      const msg =
        decision === 'reject'
          ? `Pesanan reguler ${order.order_code} ditolak karena area/alamat dan telah dibatalkan.`
          : decision === 'update_service_area'
            ? `Area layanan ${order.order_code} diperbarui & disetujui (${ORDER_STATUS_LABELS[updated.status]}).`
            : `Pengecualian area ${order.order_code} disetujui (${ORDER_STATUS_LABELS[updated.status]}).`;
      onFeedback(msg);
      await onUpdated();
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : 'Gagal memproses tinjauan area layanan pesanan reguler.'
      );
    } finally {
      setReviewingRegArea(false);
      actionLockRef.current = false;
    }
  };

  const handleAutoRedispatch = async () => {
    if (actionLockRef.current) return;
    actionLockRef.current = true;
    setRedispatching(true);
    try {
      const res = await dispatchOrderToNearestDriver(order.id);
      if (!res.migration011Available) {
        onWarning(
          'Pencarian driver otomatis belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
        );
      } else {
        onFeedback(
          `Pencarian driver otomatis dijalankan untuk ${order.order_code}. Status saat ini: ${ORDER_STATUS_LABELS[res.order.status]}.`
        );
      }
      await onUpdated();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal mencari driver otomatis.');
    } finally {
      setRedispatching(false);
      actionLockRef.current = false;
    }
  };

  const handleVerifyDp = async (decision: 'verify' | 'reject') => {
    if (actionLockRef.current) return;
    if (decision === 'reject' && !dpRejectReason.trim()) {
      onError('Isi alasan penolakan bukti DP terlebih dahulu.');
      return;
    }
    actionLockRef.current = true;
    setVerifyingDp(true);
    try {
      await verifyOrderDpAsAdmin(
        order.id,
        decision,
        decision === 'reject' ? dpRejectReason : 'DP 70% terverifikasi oleh Admin.'
      );
      setShowDpRejectForm(false);
      setDpRejectReason('');
      onFeedback(
        decision === 'verify'
          ? `DP 70% pesanan ${order.order_code} telah diverifikasi! Driver kini dapat membeli produk.`
          : `Bukti DP pesanan ${order.order_code} ditolak. Pembeli akan diminta mengunggah ulang.`
      );
      await onUpdated();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal memverifikasi DP.');
    } finally {
      setVerifyingDp(false);
      actionLockRef.current = false;
    }
  };

  const handleResolveIssue = async () => {
    if (actionLockRef.current) return;
    if (!resolveNote.trim()) {
      onError('Isi catatan penyelesaian kendala terlebih dahulu.');
      return;
    }
    actionLockRef.current = true;
    setResolvingIssue(true);
    try {
      await resolveOrderIssueAsAdmin(order.id, resolveTargetStatus, resolveNote);
      setResolveNote('');
      onFeedback(
        `Kendala pesanan ${order.order_code} diselesaikan. Status baru: ${ORDER_STATUS_LABELS[resolveTargetStatus]}.`
      );
      await onUpdated();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menyelesaikan kendala.');
    } finally {
      setResolvingIssue(false);
      actionLockRef.current = false;
    }
  };

  const phoneValidation = useMemo(
    () => validateIndonesianWhatsAppNumber(order.customer_phone),
    [order.customer_phone]
  );

  // Preview breakdown using the order's frozen tariff snapshot (never changes formula)
  const previewCalc = useMemo(() => {
    const dist = distanceInput.trim() === '' ? null : Number(distanceInput);
    const subtotal = subtotalInput.trim() === '' ? order.product_subtotal : Number(subtotalInput);
    return calculateShippingBreakdown({
      routeDistanceKm: dist !== null && Number.isFinite(dist) && dist >= 0 ? dist : null,
      totalUmkm: order.total_umkm,
      productSubtotal: Number.isFinite(subtotal) && subtotal >= 0 ? subtotal : 0,
      tariff: {
        baseDistanceKm: Number(order.snapshot_base_distance_km),
        baseFee: Number(order.snapshot_base_fee),
        extraFeePerKm: Number(order.snapshot_extra_fee_per_km),
        extraUmkmFee: Number(order.snapshot_extra_umkm_fee),
        jekiySharePercent: Number(order.snapshot_jekiy_share_percent),
        driverSharePercent: Number(order.snapshot_driver_share_percent),
      },
      unavailableReason: 'routing_failed',
    });
  }, [distanceInput, subtotalInput, order]);

  const effectiveWaStatus: WhatsAppConfirmationStatus =
    order.whatsapp_confirmation_status ?? 'not_sent';

  const effectiveDriverWaStatus: WhatsAppConfirmationStatus =
    order.driver_wa_notification_status ?? 'not_sent';

  const getDriverAvailability = (id: string): DriverAvailabilityStatus =>
    availabilityByDriverId[id] ?? 'available';

  const buildOrderWaLink = (confirmedOrder: OrderWithDetails) => {
    const finalShippingFee = Number(confirmedOrder.total_shipping_fee ?? 0);
    const finalSubtotal = Number(confirmedOrder.product_subtotal ?? 0);
    const finalTotal =
      confirmedOrder.total_estimated_payment !== null
        ? Number(confirmedOrder.total_estimated_payment)
        : finalSubtotal + finalShippingFee;

    return buildCustomerConfirmationWhatsAppUrl({
      customerPhone: confirmedOrder.customer_phone,
      orderCode: confirmedOrder.order_code,
      customerName: confirmedOrder.customer_name,
      deliveryAddress: confirmedOrder.delivery_address,
      routeDistanceKm: confirmedOrder.route_distance_km,
      items: confirmedOrder.order_items.map((item) => ({
        name: item.item_name_snapshot,
        quantity: item.quantity,
        unitPrice: item.unit_price_snapshot,
        lineTotal: item.line_total,
      })),
      productSubtotal: finalSubtotal,
      finalShippingFee,
      totalPayment: finalTotal,
    });
  };

  const handleConfirmShipping = async () => {
    if (actionLockRef.current) return;

    const trimmedDist = distanceInput.trim();
    const parsedDist = trimmedDist !== '' ? Number(trimmedDist) : order.route_distance_km;
    if (parsedDist === null || !Number.isFinite(parsedDist) || parsedDist < 0) {
      onError(
        `Masukkan jarak rute terverifikasi yang valid untuk pesanan ${order.order_code} sebelum mengonfirmasi ongkir final.`
      );
      return;
    }

    const parsedSubtotal =
      subtotalInput.trim() !== '' ? Number(subtotalInput) : Number(order.product_subtotal);
    if (!Number.isFinite(parsedSubtotal) || parsedSubtotal < 0) {
      onError(
        `Total produk pesanan ${order.order_code} harus berupa angka non-negatif.`
      );
      return;
    }

    actionLockRef.current = true;
    setSaving(true);
    setLocalWaWarning(null);
    setLastWaUrl(null);

    try {
      const canOpenWa = phoneValidation.valid;
      const nextSendCount = (order.whatsapp_send_count ?? 0) + (canOpenWa ? 1 : 0);

      const { order: savedOrder, waColumnsAvailable } = await confirmOrderShippingAsAdmin(
        order.id,
        {
          routeDistanceKm: parsedDist,
          productSubtotal: parsedSubtotal,
          paymentStatus,
          settlementStatus,
          markWhatsAppOpened: canOpenWa,
          nextWhatsAppSendCount: canOpenWa ? nextSendCount : undefined,
          preserveStatus: !isLegacyAwaitingAdmin,
        }
      );

      setStatus(savedOrder.status);
      setDistanceInput(
        savedOrder.route_distance_km !== null ? String(savedOrder.route_distance_km) : ''
      );
      setSubtotalInput(String(savedOrder.product_subtotal ?? 0));

      if (!waColumnsAvailable) {
        setWaColumnMissing(true);
      }

      if (!canOpenWa) {
        const logRes = await recordOrderCommunicationLog({
          orderId: savedOrder.id,
          eventType: 'invalid_phone_warning',
          communicationStatus: 'not_sent',
          recipientPhone: savedOrder.customer_phone,
          notes: phoneValidation.message,
        });
        if (!logRes.logTableAvailable) setWaColumnMissing(true);

        const warnText = `Konfirmasi pesanan ${savedOrder.order_code} BERHASIL disimpan, namun WhatsApp tidak dibuka: ${phoneValidation.message} Silakan periksa nomor pelanggan lalu kirim konfirmasi secara manual.`;
        setLocalWaWarning(warnText);
        onWarning(warnText);
      } else {
        const waBuild = buildOrderWaLink(savedOrder);
        if (!waBuild.ok) {
          const warnText = `Konfirmasi pesanan ${savedOrder.order_code} BERHASIL disimpan, namun tautan WhatsApp tidak dapat dibuat: ${waBuild.error}`;
          setLocalWaWarning(warnText);
          onWarning(warnText);
        } else {
          // Best-effort log; failure NEVER cancels order confirmation
          const logRes = await recordOrderCommunicationLog({
            orderId: savedOrder.id,
            eventType: 'whatsapp_opened',
            communicationStatus: 'whatsapp_opened',
            recipientPhone: waBuild.normalizedPhone,
            notes: 'Konfirmasi ongkir final tersimpan dan tautan WhatsApp dibuka.',
          });
          if (!logRes.logTableAvailable) {
            setWaColumnMissing(true);
          }

          setLastWaUrl(waBuild.url);
          triggerSafeExternalWhatsAppLink(waBuild.url);
          const fallbackSuffix =
            !waColumnsAvailable || !logRes.logTableAvailable
              ? ' (Catatan: riwayat komunikasi belum tersimpan permanen — jalankan migration 007.)'
              : !logRes.logged && logRes.errorMessage
                ? ' (Catatan: gagal mencatat log komunikasi, namun konfirmasi pesanan tetap tersimpan.)'
                : '';
          onFeedback(
            `Pesanan ${savedOrder.order_code} dikonfirmasi (Terkonfirmasi). WhatsApp Click to Chat dibuka untuk +${waBuild.normalizedPhone} — silakan tekan tombol Kirim secara manual di WhatsApp lalu konfirmasi status pengiriman di bawah.${fallbackSuffix}`
          );
        }
      }

      await onUpdated();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal mengonfirmasi ongkir final pesanan.'
      );
    } finally {
      setSaving(false);
      actionLockRef.current = false;
    }
  };

  const handleSaveGeneralChanges = async () => {
    if (actionLockRef.current) return;

    const trimmedDist = distanceInput.trim();
    let parsedDist: number | null | undefined = undefined;
    let nextRoutingStatus: RoutingStatus | undefined = undefined;

    if (trimmedDist !== '') {
      const num = Number(trimmedDist);
      if (!Number.isFinite(num) || num < 0) {
        onError(`Jarak rute pesanan ${order.order_code} harus berupa angka non-negatif.`);
        return;
      }
      parsedDist = num;
      nextRoutingStatus = isOrderConfirmed ? 'calculated' : 'pending_admin_review';
    }

    const parsedSubtotal = Number(subtotalInput);
    if (!Number.isFinite(parsedSubtotal) || parsedSubtotal < 0) {
      onError(`Total produk pesanan ${order.order_code} harus berupa angka non-negatif.`);
      return;
    }

    actionLockRef.current = true;
    setSaving(true);
    try {
      await updateOrderAsAdmin(order.id, {
        routeDistanceKm: parsedDist,
        routingStatus: nextRoutingStatus,
        productSubtotal: parsedSubtotal,
        status,
        paymentStatus,
        settlementStatus,
      });
      onFeedback(`Perubahan pesanan ${order.order_code} berhasil disimpan.`);
      await onUpdated();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal memperbarui data pesanan.'
      );
    } finally {
      setSaving(false);
      actionLockRef.current = false;
    }
  };

  const handleAssignDriver = async () => {
    if (actionLockRef.current) return;

    const targetDriverId = driverId || null;
    if (targetDriverId && targetDriverId !== order.driver_id) {
      const targetAvail = getDriverAvailability(targetDriverId);
      if (availabilityTableAvailable && targetAvail !== 'available') {
        onError(
          `Driver ${resolveProfileLabel(targetDriverId, profilesById)} berstatus "${DRIVER_AVAILABILITY_LABELS[targetAvail]}" dan tidak dapat dipilih. Pilih driver berstatus Tersedia.`
        );
        return;
      }
    }

    actionLockRef.current = true;
    setAssigningDriver(true);
    try {
      const result = await assignDriverToOrderAsAdmin(
        order.id,
        targetDriverId,
        assignReason
      );
      setStatus(result.order.status);
      setDriverId(result.order.driver_id ?? '');
      setAssignReason('');
      const driverName = targetDriverId
        ? resolveProfileLabel(targetDriverId, profilesById)
        : 'belum ditugaskan';
      const migrationHint = !result.migration008Available
        ? ' (Catatan: jalankan migration 008 untuk riwayat penugasan, ketersediaan otomatis, dan notifikasi in-app driver.)'
        : '';
      onFeedback(
        targetDriverId
          ? `Driver ${driverName} berhasil ditugaskan untuk pesanan ${order.order_code}.${migrationHint}`
          : `Penugasan driver untuk pesanan ${order.order_code} berhasil dikosongkan.${migrationHint}`
      );
      await onUpdated();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal menugaskan driver.'
      );
    } finally {
      setAssigningDriver(false);
      actionLockRef.current = false;
    }
  };

  const buildDriverInfoWaLink = (targetOrder: OrderWithDetails) => {
    const assignedName = targetOrder.driver_id
      ? resolveProfileLabel(targetOrder.driver_id, profilesById)
      : null;
    return buildDriverAssignedWhatsAppUrl({
      customerPhone: targetOrder.customer_phone,
      orderCode: targetOrder.order_code,
      customerName: targetOrder.customer_name,
      driverName: assignedName,
      deliveryAddress: targetOrder.delivery_address,
    });
  };

  const handleOpenDriverInfoWhatsApp = async (isResend: boolean) => {
    if (actionLockRef.current) return;

    const waBuild = buildDriverInfoWaLink(order);
    if (!waBuild.ok) {
      const warnText = `Tidak dapat membuka WhatsApp info driver untuk ${order.order_code}: ${waBuild.error}`;
      setLocalWaWarning(warnText);
      onWarning(warnText);
      return;
    }

    actionLockRef.current = true;
    setDriverWaBusy(true);
    setLocalWaWarning(null);
    try {
      const res = await updateDriverWaNotificationStatusAsAdmin(order.id, 'whatsapp_opened', {
        incrementSendCountFrom: order.driver_wa_send_count ?? 0,
      });
      if (!res.waColumnsAvailable) {
        setDriverWaColumnMissing(true);
      }
      const logRes = await recordOrderCommunicationLog({
        orderId: order.id,
        eventType: isResend ? 'driver_info_resent' : 'driver_info_opened',
        communicationStatus: 'whatsapp_opened',
        recipientPhone: waBuild.normalizedPhone,
        notes: isResend
          ? 'Admin membuka ulang WhatsApp informasi penugasan driver.'
          : 'Admin membuka WhatsApp informasi penugasan driver.',
      });
      await recordOrderActivityLog({
        orderId: order.id,
        activityType: 'whatsapp_notification',
        toValue: 'whatsapp_opened',
        notes: isResend
          ? `WhatsApp informasi driver dibuka ulang (+${waBuild.normalizedPhone}).`
          : `WhatsApp informasi driver dibuka (+${waBuild.normalizedPhone}).`,
      });

      setLastDriverWaUrl(waBuild.url);
      triggerSafeExternalWhatsAppLink(waBuild.url);
      const fallbackNote =
        !res.waColumnsAvailable || !logRes.logTableAvailable
          ? ' (Catatan: jalankan migration 008 agar status & riwayat info driver tersimpan permanen.)'
          : '';
      onFeedback(
        `WhatsApp informasi driver dibuka untuk +${waBuild.normalizedPhone}. Harap tekan tombol Kirim secara manual di WhatsApp.${fallbackNote}`
      );
      if (res.waColumnsAvailable || logRes.logged) {
        await onUpdated();
      }
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : 'Gagal memperbarui status notifikasi driver via WhatsApp.'
      );
    } finally {
      setDriverWaBusy(false);
      actionLockRef.current = false;
    }
  };

  const handleMarkDriverWaSent = async () => {
    if (actionLockRef.current) return;

    actionLockRef.current = true;
    setDriverWaBusy(true);
    try {
      const res = await updateDriverWaNotificationStatusAsAdmin(order.id, 'sent_confirmed');
      const logRes = await recordOrderCommunicationLog({
        orderId: order.id,
        eventType: 'driver_info_sent_confirmed',
        communicationStatus: 'sent_confirmed',
        recipientPhone: phoneValidation.valid ? phoneValidation.normalized : order.customer_phone,
        notes: 'Admin mengonfirmasi informasi driver telah terkirim secara manual via WhatsApp.',
      });
      await recordOrderActivityLog({
        orderId: order.id,
        activityType: 'whatsapp_notification',
        toValue: 'sent_confirmed',
        notes: 'Admin mengonfirmasi pesan informasi driver terkirim di WhatsApp.',
      });
      if (!res.waColumnsAvailable || !logRes.logTableAvailable) {
        setDriverWaColumnMissing(true);
        onWarning(
          'Status notifikasi informasi driver belum tersimpan permanen. Jalankan migration 008_driver_assignment_and_tracking.sql di Supabase SQL Editor.'
        );
      } else {
        onFeedback(
          `Notifikasi informasi driver pesanan ${order.order_code} ditandai: Dikonfirmasi terkirim oleh Admin.`
        );
        await onUpdated();
      }
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : 'Gagal menandai informasi driver terkirim.'
      );
    } finally {
      setDriverWaBusy(false);
      actionLockRef.current = false;
    }
  };

  const handleResendWhatsApp = async () => {
    if (actionLockRef.current) return;

    const waBuild = buildOrderWaLink(order);
    if (!waBuild.ok) {
      const warnText = `Tidak dapat mengirim ulang WhatsApp untuk ${order.order_code}: ${waBuild.error}`;
      setLocalWaWarning(warnText);
      onWarning(warnText);
      return;
    }

    actionLockRef.current = true;
    setWaBusy(true);
    setLocalWaWarning(null);
    try {
      const res = await updateOrderWhatsAppStatusAsAdmin(order.id, 'whatsapp_opened', {
        incrementSendCountFrom: order.whatsapp_send_count ?? 0,
      });
      if (!res.waColumnsAvailable) {
        setWaColumnMissing(true);
      }
      const logRes = await recordOrderCommunicationLog({
        orderId: order.id,
        eventType: 'whatsapp_resent',
        communicationStatus: 'whatsapp_opened',
        recipientPhone: waBuild.normalizedPhone,
        notes: 'Admin membuka ulang tautan konfirmasi WhatsApp.',
      });
      if (!logRes.logTableAvailable) {
        setWaColumnMissing(true);
      }

      setLastWaUrl(waBuild.url);
      triggerSafeExternalWhatsAppLink(waBuild.url);
      const fallbackNote =
        !res.waColumnsAvailable || !logRes.logTableAvailable
          ? ' (Riwayat komunikasi belum tersimpan permanen — jalankan migration 007.)'
          : '';
      onFeedback(
        `Tautan WhatsApp Click to Chat dibuka ulang untuk +${waBuild.normalizedPhone}. Harap tekan Kirim secara manual di WhatsApp.${fallbackNote}`
      );
      if (res.waColumnsAvailable || logRes.logged) {
        await onUpdated();
      }
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal memperbarui status WhatsApp.'
      );
    } finally {
      setWaBusy(false);
      actionLockRef.current = false;
    }
  };

  const handleMarkWhatsAppSent = async () => {
    if (actionLockRef.current) return;

    actionLockRef.current = true;
    setWaBusy(true);
    try {
      const res = await updateOrderWhatsAppStatusAsAdmin(order.id, 'sent_confirmed');
      const logRes = await recordOrderCommunicationLog({
        orderId: order.id,
        eventType: 'sent_confirmed',
        communicationStatus: 'sent_confirmed',
        recipientPhone: phoneValidation.valid ? phoneValidation.normalized : order.customer_phone,
        notes: 'Admin mengonfirmasi pesan telah terkirim secara manual di WhatsApp.',
      });
      if (!res.waColumnsAvailable || !logRes.logTableAvailable) {
        setWaColumnMissing(true);
        onWarning(
          'Riwayat komunikasi belum tersimpan permanen di database. Jalankan migration 007_order_whatsapp_confirmation.sql di Supabase SQL Editor.'
        );
      } else {
        onFeedback(
          `Status komunikasi pesanan ${order.order_code} ditandai: Dikonfirmasi terkirim oleh Admin.`
        );
        await onUpdated();
      }
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal menandai status terkirim.'
      );
    } finally {
      setWaBusy(false);
      actionLockRef.current = false;
    }
  };

  const extraDistanceFee =
    order.additional_km_billed !== null
      ? Number(order.additional_km_billed) * Number(order.snapshot_extra_fee_per_km)
      : null;

  const readyWaUrl = useMemo(() => {
    if (lastWaUrl) return lastWaUrl;
    if (!isOrderConfirmed || !phoneValidation.valid) return null;
    const built = buildOrderWaLink(order);
    return built.ok ? built.url : null;
  }, [lastWaUrl, isOrderConfirmed, phoneValidation.valid, order]); // eslint-disable-line react-hooks/exhaustive-deps

  const readyDriverWaUrl = useMemo(() => {
    if (lastDriverWaUrl) return lastDriverWaUrl;
    if (!order.driver_id || !phoneValidation.valid) return null;
    const built = buildDriverInfoWaLink(order);
    return built.ok ? built.url : null;
  }, [lastDriverWaUrl, order, phoneValidation.valid, profilesById]); // eslint-disable-line react-hooks/exhaustive-deps

  const statusSelectOptions = useMemo(() => {
    if (
      order.status === 'picking_up' &&
      !ORDER_STATUS_SELECT_OPTIONS.includes('picking_up')
    ) {
      return [...ORDER_STATUS_SELECT_OPTIONS, 'picking_up' as OrderLifecycleStatus];
    }
    return ORDER_STATUS_SELECT_OPTIONS;
  }, [order.status]);

  const hasItemSubtotalMismatch =
    !isJastip && order.order_items.length === 0 && authoritativeSubtotal > 0;

  const assignedDriverName = order.driver_id
    ? resolveProfileLabel(order.driver_id, profilesById)
    : null;

  const driverStatusSummary = useMemo(() => {
    if (order.status === 'awaiting_driver_acceptance') {
      return {
        label: 'Ditawarkan',
        toneClass: 'border border-sky-200 bg-sky-50 text-sky-900',
      };
    }
    if (order.status === 'waiting_driver' && order.dispatch_status === 'waiting_driver') {
      return {
        label: 'Antrean (Tidak ada)',
        toneClass: 'border border-amber-300 bg-amber-50 text-amber-900',
      };
    }
    if (order.status === 'waiting_driver') {
      return {
        label: 'Mencari driver',
        toneClass: 'border border-amber-300 bg-amber-50 text-amber-900',
      };
    }
    if (order.driver_id) {
      return {
        label: order.status === 'completed' ? 'Selesai' : 'Aktif bertugas',
        toneClass: 'border border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]',
      };
    }
    return {
      label: 'Belum ditugaskan',
      toneClass: 'border border-[#C9D4CB] bg-[#F4F6F4] text-[#3E4F45]',
    };
  }, [order.dispatch_status, order.driver_id, order.status]);

  const createdAtDate = new Date(order.created_at);
  const createdAtLabel = createdAtDate.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const waMetaTone: 'success' | 'warning' | 'neutral' =
    effectiveWaStatus === 'sent_confirmed'
      ? 'success'
      : effectiveWaStatus === 'whatsapp_opened'
        ? 'warning'
        : 'neutral';

  const shortWaLabel =
    effectiveWaStatus === 'sent_confirmed'
      ? 'Terkirim'
      : effectiveWaStatus === 'whatsapp_opened'
        ? 'Dibuka'
        : 'Belum dikirim';

  const cardAccentBorder =
    order.status === 'issue_reported'
      ? 'border-red-300'
      : isLegacyAwaitingAdmin ||
          order.status === 'awaiting_area_approval' ||
          dpStatus === 'pending_verification' ||
          (order.status === 'waiting_driver' && order.dispatch_status === 'waiting_driver')
        ? 'border-amber-300'
        : order.status === 'completed'
          ? 'border-[#9BC0A4]'
          : 'border-[#DCE5DC]';

  return (
    <Card className={cn('overflow-hidden p-0 transition-shadow hover:shadow-sm', cardAccentBorder)}>
      {/* Compact Summary Card (Default View) */}
      <div className="p-4 sm:p-5 space-y-3.5 bg-white">
        {/* Row 1: Order Code, Type, Status, Date */}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-sm font-extrabold tracking-tight text-[#245C43]">
              {order.order_code}
            </span>
            <span
              className={cn(
                'rounded-md px-2 py-0.5 text-[11px] font-bold',
                isJastip
                  ? 'bg-[#245C43] text-white'
                  : 'border border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]'
              )}
            >
              {ORDER_TYPE_LABELS[orderType]}
            </span>
            <span
              className={cn(
                'rounded-md px-2 py-0.5 text-[11px] font-bold',
                getStatusBadgeClass(order.status),
                getOrderStatusPillBorder(order.status)
              )}
            >
              {ORDER_STATUS_LABELS[order.status]}
            </span>
            {isJastip && order.service_area_status === 'inside' && (
              <span className="rounded-md border border-[#B8D4BE] bg-[#E8F0E8] px-2 py-0.5 text-[11px] font-semibold text-[#1D4E37]">
                Dalam Area{order.service_area_name_snapshot ? `: ${order.service_area_name_snapshot}` : ''}
              </span>
            )}
            {isJastip && order.service_area_status === 'outside' && (
              <span
                className={cn(
                  'rounded-md border px-2 py-0.5 text-[11px] font-semibold',
                  order.service_area_review_status === 'approved'
                    ? 'border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]'
                    : order.service_area_review_status === 'rejected'
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : 'border-amber-300 bg-amber-100 text-amber-950'
                )}
              >
                {order.service_area_review_status === 'approved'
                  ? 'Luar Area (Disetujui)'
                  : order.service_area_review_status === 'rejected'
                    ? 'Luar Area (Ditolak)'
                    : 'Luar Area — Perlu Tinjauan'}
              </span>
            )}
            {isM14Regular && order.address_verification_status && (
              <span
                className={cn(
                  'rounded-md border px-2 py-0.5 text-[11px] font-semibold',
                  isRegularAddressVerified(order)
                    ? 'border-[#B8D4BE] bg-[#E8F0E8] text-[#1D4E37]'
                    : order.address_verification_status === 'out_of_area' ||
                        order.address_verification_status === 'address_not_found' ||
                        order.address_verification_status === 'admin_rejected'
                      ? 'border-red-200 bg-red-50 text-red-800'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                )}
              >
                {ADDRESS_VERIFICATION_STATUS_LABELS[order.address_verification_status]}
              </span>
            )}
            {dpStatus === 'pending_verification' && (
              <span className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900">
                Verifikasi DP
              </span>
            )}
            {hasItemSubtotalMismatch && (
              <span
                title="Subtotal produk > Rp0 tetapi tidak ada baris item pada order_items"
                className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-900"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>0 item tercatat</span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#4A5A50] shrink-0 sm:justify-end">
            <span className="font-medium tabular-nums">{createdAtLabel}</span>
            <span className="text-[#C9D4CB]" aria-hidden="true">•</span>
            <span className="font-semibold text-[#26352C]">
              {ROUTING_STATUS_LABELS[order.routing_status]}
            </span>
          </div>
        </div>

        {/* Row 2: Customer Identity, Phone & Concise Address */}
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h3 className="font-display text-base font-bold text-[#26352C]">
                {order.customer_name}
              </h3>
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#3E4F45] tabular-nums">
                <MessageCircle className="h-3.5 w-3.5 text-[#5B8C68]" aria-hidden="true" />
                {order.customer_phone || 'No. WA belum diisi'}
              </span>
              {phoneValidation.valid ? (
                <span className="inline-flex items-center gap-1 rounded bg-[#E8F0E8] px-1.5 py-0.5 text-[10px] font-bold text-[#1D4E37]">
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                  WA Valid
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 border border-amber-300">
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  Cek No. WA
                </span>
              )}
            </div>
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-[#4A5A50]">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#5B8C68]" aria-hidden="true" />
              <span className="truncate">{order.delivery_address}</span>
            </p>
          </div>
        </div>

        {/* Row 3: Compact Horizontal Summary Metrics Grid */}
        <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/75 p-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[#4A5A50]">Status Driver</p>
            <p className="mt-0.5 truncate text-xs font-bold text-[#26352C]">
              {assignedDriverName ?? 'Belum ada'}
            </p>
            <span
              className={cn(
                'mt-1 inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold',
                driverStatusSummary.toneClass
              )}
            >
              {driverStatusSummary.label}
            </span>
          </div>

          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[#4A5A50]">
              {isJastip ? 'Barang Aktual' : 'Total Produk'}
            </p>
            <p className="mt-0.5 text-sm font-bold text-[#26352C] tabular-nums">
              {isJastip && !hasConfirmedActualPrice
                ? 'Menunggu cek'
                : formatRupiah(authoritativeSubtotal)}
            </p>
            <p className="text-[10px] font-medium text-[#4A5A50] tabular-nums">
              {isJastip
                ? `${jastipItems.length} item titipan`
                : `${order.order_items.length} item menu`}
            </p>
          </div>

          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[#4A5A50]">Ongkir</p>
            <p className="mt-0.5 text-sm font-bold text-[#26352C] tabular-nums">
              {formatRupiah(order.total_shipping_fee)}
            </p>
            <p className="text-[10px] font-medium text-[#4A5A50] tabular-nums">
              {order.route_distance_km !== null
                ? formatDistanceKm(Number(order.route_distance_km))
                : 'Jarak belum ada'}
            </p>
          </div>

          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[#4A5A50]">Total Bayar</p>
            <p className="mt-0.5 text-sm font-extrabold text-[#245C43] tabular-nums">
              {isJastip && !hasConfirmedActualPrice
                ? formatRupiah(order.total_shipping_fee)
                : formatRupiah(order.total_estimated_payment)}
            </p>
            <p className="text-[10px] font-medium text-[#4A5A50]">
              {isJastip && !hasConfirmedActualPrice ? 'Baru ongkir' : dpRequired ? 'Termasuk DP 70%' : 'Tanpa DP'}
            </p>
          </div>

          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[#4A5A50]">Pembayaran</p>
            <span
              className={cn(
                'mt-1 inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold',
                getPaymentBadgeClass(order.payment_status)
              )}
            >
              {PAYMENT_STATUS_LABELS[order.payment_status]}
            </span>
            {dpRequired && (
              <p className="mt-0.5 truncate text-[10px] font-medium text-[#4A5A50]">
                {DP_STATUS_LABELS[dpStatus]}
              </p>
            )}
          </div>

          <div className="min-w-0">
            <p className="text-[11px] font-semibold text-[#4A5A50]">Settlement</p>
            <span
              className={cn(
                'mt-1 inline-flex rounded-md px-2 py-0.5 text-[11px] font-bold',
                getSettlementBadgeClass(order.settlement_status)
              )}
            >
              {SETTLEMENT_STATUS_LABELS[order.settlement_status]}
            </span>
            <p className="mt-0.5 text-[10px] font-medium text-[#4A5A50] tabular-nums">
              {order.dispatch_status ? DISPATCH_STATUS_LABELS[order.dispatch_status] : '—'}
            </p>
          </div>
        </div>

        {/* Urgent Action Alerts (Always visible when Admin action is genuinely required) */}
        {isLegacyAwaitingAdmin && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-3.5 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <p className="font-bold">
                  Pesanan Tertahan di Status Legacy (Menunggu Konfirmasi Admin)
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-amber-900">
                  Pesanan reguler seharusnya langsung masuk auto-dispatch tanpa konfirmasi Admin. Klik tombol di kanan untuk menjalankan pencarian driver terdekat.
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={redispatching}
              onClick={() => void handleAutoRedispatch()}
            >
              {redispatching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Jalankan Auto-Dispatch Sekarang</span>
            </Button>
          </div>
        )}

        {order.status === 'awaiting_driver_acceptance' && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-950">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Clock className="h-3.5 w-3.5 shrink-0 text-sky-700" aria-hidden="true" />
              Sedang ditawarkan otomatis ke driver terdekat
            </span>
            {order.dispatch_offer_expires_at && (
              <span className="text-[11px] font-bold tabular-nums text-sky-900">
                Batas respons: {new Date(order.dispatch_offer_expires_at).toLocaleTimeString('id-ID')}
              </span>
            )}
          </div>
        )}

        {order.status === 'waiting_driver' && order.dispatch_status === 'waiting_driver' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <p className="font-bold">Belum Ada Driver Tersedia — Pesanan Masuk Antrean</p>
                <p className="mt-0.5 text-[11px] text-amber-900">
                  Sistem telah mencoba mencari driver otomatis
                  {(order.dispatch_attempt_count ?? 0) > 0
                    ? ` (${order.dispatch_attempt_count} percobaan)`
                    : ''}{' '}
                  namun belum ada yang online &amp; tersedia.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={redispatching}
                onClick={() => void handleAutoRedispatch()}
                className="border-amber-400 bg-white text-amber-950 hover:bg-amber-100"
              >
                {redispatching ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Cari Driver Otomatis</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openSpecificSection('admin_actions')}
                className="border-amber-300 bg-white text-[#26352C] hover:bg-amber-100"
              >
                Tugaskan Manual
              </Button>
            </div>
          </div>
        )}

        {isJastip && order.status === 'awaiting_area_approval' && (
          <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3.5 text-xs space-y-2.5">
            <div className="flex items-start gap-2 text-amber-950">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <div>
                <p className="font-bold">
                  Tinjau Area Layanan — Lokasi Belanja di Luar Wilayah Aktif
                </p>
                <p className="mt-0.5 text-amber-900">
                  {order.pickup_place_name || 'Lokasi Pilihan Peta'} — {order.pickup_address || 'Alamat belum tercatat'}
                </p>
              </div>
            </div>

            <Input
              value={areaReviewNote}
              onChange={(e) => setAreaReviewNote(e.target.value)}
              placeholder="Catatan tinjauan Admin (wajib jika menolak)..."
              className="h-9 bg-white text-xs"
            />

            {showAreaRejectForm ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={reviewingArea || !areaReviewNote.trim()}
                  onClick={() => void handleReviewServiceArea('reject')}
                  className="border-red-300 bg-red-600 text-white hover:bg-red-700 hover:text-white"
                >
                  {reviewingArea ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Konfirmasi Tolak Permintaan</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setShowAreaRejectForm(false)}
                >
                  Batal
                </Button>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={reviewingArea}
                  onClick={() => void handleReviewServiceArea('approve')}
                >
                  {reviewingArea ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>Setujui &amp; Cari Driver</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={reviewingArea}
                  onClick={() => setShowAreaRejectForm(true)}
                  className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-800"
                >
                  Tolak Area
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Migration 014: Regular-Order Exception Review Banner (Exceptions Only) */}
        {isM14Regular &&
          !isOrderFinished &&
          order.address_verification_status !== 'admin_rejected' &&
          (order.status === 'awaiting_area_approval' ||
            order.service_area_review_status === 'pending' ||
            order.address_verification_status === 'needs_confirmation' ||
            (order.address_verification_status === 'verified_in_area' &&
              order.routing_status === 'failed')) && (
            <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3.5 text-xs space-y-3">
              <div className="flex items-start gap-2 text-amber-950">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <div className="space-y-0.5">
                  <p className="font-bold">
                    {order.address_verification_status === 'needs_confirmation'
                      ? 'Pengecualian Reguler — Lokasi Perlu Konfirmasi Pembeli / Admin'
                      : order.address_verification_status === 'address_not_found'
                        ? 'Pengecualian Reguler — Alamat Tidak Ditemukan'
                        : order.address_verification_status === 'verified_in_area' &&
                            order.routing_status === 'failed'
                          ? 'Pengecualian Reguler — Routing OSRM Backend Gagal / Perlu Jarak Terverifikasi'
                          : 'Pengecualian Reguler — Alamat / Titik Jemput Di Luar Area Layanan'}
                  </p>
                  <p className="text-amber-900">{order.delivery_address}</p>
                  {order.address_verification_note && (
                    <p className="text-[11px] text-amber-900">
                      <strong>Catatan Backend/Driver:</strong> {order.address_verification_note}
                    </p>
                  )}
                  <p className="text-[11px] text-amber-800 tabular-nums">
                    Koordinat target:{' '}
                    {(order.address_verified_latitude ?? order.delivery_latitude) !== null &&
                    (order.address_verified_longitude ?? order.delivery_longitude) !== null
                      ? `${Number(order.address_verified_latitude ?? order.delivery_latitude).toFixed(5)}, ${Number(order.address_verified_longitude ?? order.delivery_longitude).toFixed(5)}`
                      : 'Tidak tersedia'}
                    {order.address_coord_mismatch_m !== null &&
                    order.address_coord_mismatch_m !== undefined
                      ? ` · Selisih pin pembeli: ${Math.round(Number(order.address_coord_mismatch_m))} m`
                      : ''}
                  </p>
                  {order.driver_check_latitude !== null &&
                    order.driver_check_latitude !== undefined &&
                    order.driver_check_longitude !== null &&
                    order.driver_check_longitude !== undefined && (
                      <p className="text-[11px] text-amber-800 tabular-nums">
                        GPS perangkat driver: {Number(order.driver_check_latitude).toFixed(5)},{' '}
                        {Number(order.driver_check_longitude).toFixed(5)}
                        {order.driver_check_accuracy_m !== null &&
                        order.driver_check_accuracy_m !== undefined
                          ? ` (akurasi ±${Math.round(Number(order.driver_check_accuracy_m))} m)`
                          : ''}
                        {order.driver_check_captured_at
                          ? ` · ${new Date(order.driver_check_captured_at).toLocaleString('id-ID')}`
                          : ''}
                      </p>
                    )}
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-amber-950">
                    Area Layanan Aktif (jika memilih Ubah Area)
                  </label>
                  <select
                    value={regSelectedAreaId}
                    onChange={(e) => setRegSelectedAreaId(e.target.value)}
                    className="h-9 w-full rounded-lg border border-amber-300 bg-white px-2.5 text-xs text-[#26352C]"
                  >
                    <option value="">Pilih area layanan...</option>
                    {serviceAreas
                      .filter((a) => a.is_active)
                      .map((area) => (
                        <option key={area.id} value={area.id}>
                          {area.name} (radius {area.radius_km} km)
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-amber-950">
                    Jarak Terverifikasi Admin (km, opsional)
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max="500"
                    value={regVerifiedDistanceInput}
                    onChange={(e) => setRegVerifiedDistanceInput(e.target.value)}
                    placeholder="Kosongkan jika sudah ada rute OSRM"
                    className="h-9 bg-white text-xs"
                  />
                </div>
              </div>

              <Input
                value={regReviewNote}
                onChange={(e) => setRegReviewNote(e.target.value)}
                placeholder="Catatan keputusan Admin (wajib untuk semua tindakan)..."
                className="h-9 bg-white text-xs"
              />

              {showRegRejectForm ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reviewingRegArea || !regReviewNote.trim()}
                    onClick={() => void handleReviewRegularArea('reject')}
                    className="border-red-300 bg-red-600 text-white hover:bg-red-700 hover:text-white"
                  >
                    {reviewingRegArea ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Konfirmasi Tolak &amp; Batalkan</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reviewingRegArea}
                    onClick={() => setShowRegRejectForm(false)}
                  >
                    Batal
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={reviewingRegArea || !regReviewNote.trim()}
                    onClick={() => void handleReviewRegularArea('approve_exception')}
                  >
                    {reviewingRegArea ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Setujui Pengecualian</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={
                      reviewingRegArea || !regReviewNote.trim() || !regSelectedAreaId
                    }
                    onClick={() => void handleReviewRegularArea('update_service_area')}
                    className="border-[#245C43]/40 bg-white text-[#245C43] hover:bg-[#E8F0E8]"
                  >
                    <span>Ubah Area Layanan &amp; Setujui</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reviewingRegArea}
                    onClick={() => setShowRegRejectForm(true)}
                    className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-800"
                  >
                    Tolak &amp; Batalkan
                  </Button>
                </div>
              )}
            </div>
          )}

        {order.status === 'issue_reported' && (
          <div className="rounded-xl border border-red-300 bg-red-50 p-3.5 text-xs space-y-2.5">
            <div className="flex items-start gap-2 text-red-950">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
              <div>
                <p className="font-bold">
                  Kendala Dilaporkan:{' '}
                  {order.issue_category
                    ? ISSUE_CATEGORY_LABELS[order.issue_category]
                    : 'Kendala operasional'}
                </p>
                {order.issue_description && (
                  <p className="mt-0.5 text-red-900">{order.issue_description}</p>
                )}
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-3">
              <select
                value={resolveTargetStatus}
                onChange={(e) =>
                  setResolveTargetStatus(
                    e.target.value as
                      | 'waiting_driver'
                      | 'awaiting_area_approval'
                      | 'driver_assigned'
                      | 'checking_availability'
                      | 'awaiting_price_confirmation'
                      | 'awaiting_dp_payment'
                      | 'cancelled'
                  )
                }
                className="h-9 rounded-lg border border-red-200 bg-white px-2.5 text-xs text-[#26352C]"
              >
                <option value="waiting_driver">Cari Driver Ulang</option>
                <option value="awaiting_area_approval">Tinjau Ulang Area Layanan</option>
                <option value="driver_assigned">Lanjutkan dengan Driver</option>
                <option value="checking_availability">Cek Ulang Ketersediaan</option>
                <option value="awaiting_price_confirmation">Minta Ulang Persetujuan Harga</option>
                <option value="awaiting_dp_payment">Minta Ulang Pembayaran DP</option>
                <option value="cancelled">Batalkan Pesanan</option>
              </select>
              <Input
                value={resolveNote}
                onChange={(e) => setResolveNote(e.target.value)}
                placeholder="Catatan solusi / tindak lanjut Admin (wajib)..."
                className="h-9 bg-white text-xs sm:col-span-2"
              />
            </div>

            <Button
              type="button"
              size="sm"
              disabled={resolvingIssue || !resolveNote.trim()}
              onClick={() => void handleResolveIssue()}
            >
              {resolvingIssue ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Selesaikan Kendala</span>
            </Button>
          </div>
        )}

        {dpStatus === 'pending_verification' && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
            <span className="inline-flex items-center gap-1.5 font-bold">
              <CreditCard className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              Bukti DP 70% ({formatRupiah(dpAmount)}) menunggu verifikasi Admin
            </span>
            <div className="flex flex-wrap gap-2">
              {order.dp_proof_storage_path && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => onOpenDpPreview(order)}
                  className="bg-white"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Lihat Bukti</span>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                onClick={() => openSpecificSection('shipping')}
              >
                Verifikasi DP
              </Button>
            </div>
          </div>
        )}

        {/* Row 4: Separate WA Communication Status + Main Expand/Collapse Detail Control */}
        <div className="flex flex-col gap-2.5 border-t border-[#DCE5DC] pt-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-semibold text-[#4A5A50]">Komunikasi WA:</span>
            <span
              className={cn(
                'rounded-md px-2 py-0.5 text-[11px] font-bold',
                getWhatsAppBadgeClass(effectiveWaStatus)
              )}
            >
              {shortWaLabel}
            </span>
            <span className="font-medium text-[#4A5A50] tabular-nums">
              ({order.whatsapp_send_count ?? 0}× konfirmasi/buka)
            </span>
          </div>

          <button
            type="button"
            onClick={() => setDetailExpanded((prev) => !prev)}
            aria-expanded={detailExpanded}
            className={cn(
              'inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-bold transition-colors cursor-pointer sm:min-h-[36px]',
              detailExpanded
                ? 'border-[#245C43] bg-[#245C43] text-white hover:bg-[#1C4935]'
                : 'border-[#5B8C68] bg-[#E8F0E8] text-[#1D4E37] hover:bg-[#D8E7DA]'
            )}
          >
            <span>{detailExpanded ? 'Tutup Detail Pesanan' : 'Lihat Detail Pesanan (7 Bagian)'}</span>
            <ChevronDown
              className={cn(
                'h-4 w-4 transition-transform duration-150',
                detailExpanded && 'rotate-180'
              )}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {/* Collapsible Accordion Detail Sections */}
      {detailExpanded && (
        <div className="space-y-2.5 border-t border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5 sm:p-5">
          {(localWaWarning || waColumnMissing) && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
              <div className="space-y-1">
                {localWaWarning && <p>{localWaWarning}</p>}
                {waColumnMissing && (
                  <p>
                    Catatan database: jalankan migration{' '}
                    <code className="font-mono font-semibold">
                      007_order_whatsapp_confirmation.sql
                    </code>{' '}
                    di Supabase SQL Editor agar status komunikasi WhatsApp tersimpan permanen.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* 1. Detail Produk */}
          <OrderAccordionSection
            title="Detail Produk"
            icon={<Package className="h-4 w-4" aria-hidden="true" />}
            meta={
              isJastip
                ? `${jastipItems.length} item`
                : hasItemSubtotalMismatch
                  ? '0 item · Perlu Cek'
                  : `${order.order_items.length} item`
            }
            metaTone={hasItemSubtotalMismatch ? 'warning' : 'neutral'}
            open={openSections.products}
            onToggle={() => toggleSection('products')}
          >
            {isJastip ? (
              <div className="text-xs space-y-2">
                {jastipItems.length === 0 ? (
                  <p className="text-[#4A5A50]">Tidak ada barang titipan tercatat.</p>
                ) : (
                  <ul className="divide-y divide-[#DCE5DC] tabular-nums">
                    {jastipItems.map((item) => (
                      <li key={item.id} className="py-2.5 space-y-1">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold text-[#26352C]">
                            {item.item_order}. {item.item_name}{' '}
                            <span className="font-normal text-[#4A5A50]">
                              (minta ×{item.quantity})
                            </span>
                          </span>
                          <span className="font-bold text-[#26352C] shrink-0">
                            {item.availability_status === 'pending'
                              ? '—'
                              : item.availability_status === 'unavailable'
                                ? 'Rp0'
                                : formatRupiah(item.actual_line_total)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#4A5A50]">
                          <span>
                            {JASTIP_ITEM_AVAILABILITY_LABELS[item.availability_status]}
                            {item.availability_status !== 'pending' &&
                            item.availability_status !== 'unavailable'
                              ? ` · ×${item.found_quantity} @ ${formatRupiah(item.actual_unit_price)}`
                              : ''}
                          </span>
                          {item.reference_photo_path && (
                            <button
                              type="button"
                              onClick={() =>
                                onOpenJastipPreview(
                                  item.reference_photo_path!,
                                  `Foto Referensi — ${item.item_name}`,
                                  item.reference_photo_mime
                                )
                              }
                              className="inline-flex items-center gap-1 font-semibold text-[#245C43] hover:underline cursor-pointer"
                            >
                              <Eye className="h-3 w-3" aria-hidden="true" />
                              <span>Foto Referensi</span>
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <div className="text-xs space-y-3">
                {order.order_items.length === 0 ? (
                  hasItemSubtotalMismatch ? (
                    <div
                      role="note"
                      className="flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950"
                    >
                      <AlertTriangle
                        className="mt-0.5 h-4 w-4 shrink-0 text-amber-700"
                        aria-hidden="true"
                      />
                      <div className="space-y-1">
                        <p className="font-bold">
                          Subtotal produk tercatat {formatRupiah(authoritativeSubtotal)}, namun rincian item tidak tersedia (0 item)
                        </p>
                        <p className="text-[11px] leading-relaxed text-amber-900">
                          Data pesanan di tabel <code className="font-mono font-semibold">order_items</code> memang kosong. Hal ini terjadi jika pembeli mengisi nominal subtotal manual saat checkout tanpa memilih item menu, atau bila penyimpanan detail item sebelumnya gagal.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <p className="text-[#4A5A50]">
                      Tidak ada rincian item menu tercatat untuk pesanan ini.
                    </p>
                  )
                ) : (
                  <ul className="divide-y divide-[#DCE5DC] tabular-nums">
                    {order.order_items.map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-2 py-2">
                        <span className="font-medium text-[#26352C]">
                          {item.item_name_snapshot}{' '}
                          <span className="text-[#4A5A50]">×{item.quantity}</span>
                        </span>
                        <span className="font-bold text-[#26352C]">
                          {formatRupiah(item.line_total)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex items-center justify-between rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/80 px-3 py-2 text-xs tabular-nums">
                  <span className="font-semibold text-[#4A5A50]">Subtotal Produk Tersimpan</span>
                  <span className="font-extrabold text-[#245C43]">
                    {formatRupiah(authoritativeSubtotal)}
                  </span>
                </div>
              </div>
            )}
          </OrderAccordionSection>

          {/* 2. Urutan Penjemputan UMKM / Titik Pembelian Jastip */}
          <OrderAccordionSection
            title={isJastip ? 'Titik Pembelian Jastip Custom' : 'Urutan Penjemputan UMKM'}
            icon={<Store className="h-4 w-4" aria-hidden="true" />}
            meta={isJastip ? '1 lokasi' : `${order.total_umkm} UMKM`}
            open={openSections.stops}
            onToggle={() => toggleSection('stops')}
          >
            <div className="space-y-3 text-xs">
              {isJastip ? (
                <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3 space-y-1.5">
                  <p className="font-bold text-[#26352C]">
                    {order.pickup_place_name || 'Lokasi Pilihan di Peta'}
                  </p>
                  {order.pickup_address && (
                    <p className="text-[#4A5A50]">{order.pickup_address}</p>
                  )}
                  {order.pickup_location_notes && (
                    <p className="text-[11px] font-medium text-[#245C43]">
                      Patokan: {order.pickup_location_notes}
                    </p>
                  )}
                  {order.pickup_latitude != null && order.pickup_longitude != null && (
                    <p className="font-mono text-[11px] text-[#4A5A50] tabular-nums">
                      {Number(order.pickup_latitude).toFixed(6)},{' '}
                      {Number(order.pickup_longitude).toFixed(6)}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-3 pt-1 text-[11px]">
                    {pickupNavUrl && (
                      <a
                        href={pickupNavUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold text-[#245C43] hover:underline"
                      >
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                        <span>Google Maps</span>
                      </a>
                    )}
                    {pickupOsmUrl && (
                      <a
                        href={pickupOsmUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold text-[#245C43] hover:underline"
                      >
                        <MapPin className="h-3 w-3" aria-hidden="true" />
                        <span>OpenStreetMap</span>
                      </a>
                    )}
                  </div>
                </div>
              ) : order.order_stops.length === 0 ? (
                <p className="text-[#4A5A50]">Tidak ada titik penjemputan tercatat.</p>
              ) : (
                <ol className="space-y-2">
                  {order.order_stops.map((stop) => (
                    <li
                      key={stop.id}
                      className="flex items-start gap-2.5 rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/60 p-2.5"
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#245C43] text-[11px] font-bold text-white tabular-nums">
                        {stop.pickup_order}
                      </span>
                      <div className="min-w-0">
                        <p className="font-bold text-[#26352C]">{stop.umkm_name_snapshot}</p>
                        <p className="text-[#4A5A50]">{stop.location_address_snapshot}</p>
                        <p className="mt-0.5 text-[11px] font-semibold text-[#245C43]">
                          {stop.picked_up ? 'Sudah dijemput driver' : 'Belum dijemput'}
                        </p>
                      </div>
                    </li>
                  ))}
                </ol>
              )}

              <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                <p className="text-[11px] font-bold text-[#26352C]">Alamat Pengantaran Lengkap</p>
                <p className="mt-0.5 text-xs text-[#3E4F45]">{order.delivery_address}</p>
              </div>
            </div>
          </OrderAccordionSection>

          {/* 3. Snapshot Tarif, Rincian Ongkir & DP 70% */}
          <OrderAccordionSection
            title="Snapshot Tarif dan Rincian Ongkir"
            icon={<CreditCard className="h-4 w-4" aria-hidden="true" />}
            meta={
              dpStatus === 'pending_verification'
                ? 'Verifikasi DP'
                : `Ongkir ${formatRupiah(order.total_shipping_fee)}`
            }
            metaTone={dpStatus === 'pending_verification' ? 'warning' : 'info'}
            open={openSections.shipping}
            onToggle={() => toggleSection('shipping')}
          >
            <div className="space-y-4 text-xs">
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5">
                  <p className="font-bold text-[#26352C]">Rincian Kalkulasi Ongkir</p>
                  <dl className="mt-2.5 space-y-1.5 tabular-nums">
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#4A5A50]">Jarak Rute Jalan</dt>
                      <dd className="font-semibold text-[#26352C]">
                        {order.route_distance_km !== null
                          ? formatDistanceKm(Number(order.route_distance_km))
                          : 'Belum tersedia'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#4A5A50]">Ongkir Dasar</dt>
                      <dd className="font-medium text-[#26352C]">
                        {formatRupiah(order.snapshot_base_fee)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#4A5A50]">
                        Tambahan Jarak ({order.additional_km_billed ?? '—'} km)
                      </dt>
                      <dd className="font-medium text-[#26352C]">
                        {formatRupiah(extraDistanceFee)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-[#4A5A50]">Tambahan Kunjungan UMKM</dt>
                      <dd className="font-medium text-[#26352C]">
                        {formatRupiah(order.umkm_extra_fee)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3 border-t border-[#DCE5DC] pt-1.5 font-bold text-[#245C43]">
                      <dt>Total Ongkir</dt>
                      <dd>{formatRupiah(order.total_shipping_fee)}</dd>
                    </div>
                    <div className="flex justify-between gap-3 text-[#26352C]">
                      <dt>Bagian JEKIY ({Number(order.snapshot_jekiy_share_percent)}%)</dt>
                      <dd className="font-semibold">{formatRupiah(order.jekiy_share)}</dd>
                    </div>
                    <div className="flex justify-between gap-3 text-[#26352C]">
                      <dt>Bagian Driver ({Number(order.snapshot_driver_share_percent)}%)</dt>
                      <dd className="font-semibold">{formatRupiah(order.driver_share)}</dd>
                    </div>
                    <div className="flex justify-between gap-3 border-t border-[#DCE5DC] pt-1.5">
                      <dt className="text-[#4A5A50]">
                        {isJastip ? 'Harga Barang Aktual' : 'Total Produk'}
                      </dt>
                      <dd className="font-semibold text-[#26352C]">
                        {isJastip && !hasConfirmedActualPrice
                          ? 'Menunggu cek driver'
                          : formatRupiah(authoritativeSubtotal)}
                      </dd>
                    </div>
                    {isJastip && (
                      <div className="flex justify-between gap-3">
                        <dt className="text-[#4A5A50]">Biaya Layanan Jastip</dt>
                        <dd className="font-medium text-[#26352C]">
                          {jastipFeeValue !== null
                            ? formatRupiah(jastipFeeValue)
                            : 'Belum dikonfigurasi Admin'}
                        </dd>
                      </div>
                    )}
                    <div className="flex justify-between gap-3 font-extrabold text-[#26352C]">
                      <dt>Total Pembayaran</dt>
                      <dd>
                        {isJastip && !hasConfirmedActualPrice
                          ? `Ongkir ${formatRupiah(order.total_shipping_fee)}`
                          : formatRupiah(order.total_estimated_payment)}
                      </dd>
                    </div>
                  </dl>
                  {previewCalc.ok && (
                    <p className="mt-2.5 rounded-lg border border-[#DCE5DC] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#245C43] tabular-nums">
                      Pratinjau simpan: Ongkir {formatRupiah(previewCalc.breakdown.totalShippingFee)} · Total Bayar {formatRupiah(previewCalc.breakdown.totalEstimatedPayment)}
                    </p>
                  )}
                </div>

                <div className="space-y-3">
                  <div className="rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-[#3E4F45]">
                    <p className="font-bold text-[#26352C]">Snapshot Tarif Saat Pesanan Dibuat</p>
                    <p className="mt-1 leading-relaxed tabular-nums">
                      Dasar {formatRupiah(order.snapshot_base_fee)} ({formatDistanceKm(Number(order.snapshot_base_distance_km))}) · +{formatRupiah(order.snapshot_extra_fee_per_km)}/km · +{formatRupiah(order.snapshot_extra_umkm_fee)}/UMKM ekstra · Bagi hasil JEKIY {Number(order.snapshot_jekiy_share_percent)}% / Driver {Number(order.snapshot_driver_share_percent)}%
                    </p>
                    {order.shipping_confirmed_at && (
                      <p className="mt-2 border-t border-[#DCE5DC] pt-2 text-[11px] font-medium text-[#245C43] tabular-nums">
                        Dikonfirmasi: {new Date(order.shipping_confirmed_at).toLocaleString('id-ID')} oleh{' '}
                        {resolveProfileLabel(order.shipping_confirmed_by, profilesById)}
                      </p>
                    )}
                  </div>

                  {/* DP 70% Verification Box */}
                  <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/75 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-[#26352C]">
                        {dpRequired ? 'Verifikasi DP 70% (Barang/Produk Saja)' : 'Pembayaran Tanpa DP'}
                      </p>
                      <span className="text-[11px] font-semibold text-[#245C43]">
                        Cek Produk: {PRODUCT_AVAILABILITY_LABELS[availabilityStatus]}
                      </span>
                    </div>

                    <div
                      className={cn(
                        'grid gap-2 grid-cols-2 tabular-nums',
                        isJastip ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                      )}
                    >
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2">
                        <p className="text-[10px] font-semibold text-[#4A5A50]">
                          {isJastip ? 'Harga Barang' : 'Subtotal Produk'}
                        </p>
                        <p className="font-bold text-[#26352C]">
                          {isJastip && !hasConfirmedActualPrice
                            ? 'Menunggu cek'
                            : formatRupiah(authoritativeSubtotal)}
                        </p>
                      </div>
                      {isJastip && (
                        <div className="rounded-lg border border-[#DCE5DC] bg-white p-2">
                          <p className="text-[10px] font-semibold text-[#4A5A50]">Biaya Jastip</p>
                          <p className="font-bold text-[#26352C]">
                            {jastipFeeValue !== null ? formatRupiah(jastipFeeValue) : 'Belum diatur'}
                          </p>
                        </div>
                      )}
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2">
                        <p className="text-[10px] font-semibold text-[#4A5A50]">DP 70%</p>
                        <p className="font-bold text-[#245C43]">
                          {dpRequired ? formatRupiah(dpAmount) : 'Tidak wajib'}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2">
                        <p className="text-[10px] font-semibold text-[#4A5A50]">Sisa Barang (30%)</p>
                        <p className="font-bold text-[#26352C]">{formatRupiah(remainingProduct)}</p>
                      </div>
                      <div className="rounded-lg border border-[#5B8C68]/50 bg-[#E8F0E8] p-2">
                        <p className="text-[10px] font-semibold text-[#1D4E37]">Pembayaran Akhir</p>
                        <p className="font-extrabold text-[#1D4E37]">
                          {isJastip && !hasConfirmedActualPrice
                            ? 'Menunggu cek'
                            : formatRupiah(finalPaymentDue)}
                        </p>
                      </div>
                    </div>

                    {order.purchase_receipt_storage_path && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          onOpenJastipPreview(
                            order.purchase_receipt_storage_path!,
                            `Bukti Belanja ${order.order_code}`,
                            order.purchase_receipt_mime_type
                          )
                        }
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Lihat Bukti Belanja</span>
                      </Button>
                    )}

                    {dpRequired && (
                      <div className="space-y-2 border-t border-[#DCE5DC] pt-2.5">
                        <div className="text-[11px] text-[#3E4F45] space-y-0.5">
                          <p>
                            Status DP:{' '}
                            <strong className="text-[#26352C]">{DP_STATUS_LABELS[dpStatus]}</strong>
                            {order.dp_payment_method
                              ? ` · ${DP_PAYMENT_METHOD_LABELS[order.dp_payment_method]}`
                              : ''}
                          </p>
                          {order.dp_buyer_note && <p>Catatan pembeli: {order.dp_buyer_note}</p>}
                          {order.dp_verified_at && (
                            <p className="font-medium text-[#245C43]">
                              Diverifikasi {new Date(order.dp_verified_at).toLocaleString('id-ID')} oleh{' '}
                              {resolveProfileLabel(order.dp_verified_by, profilesById)}
                            </p>
                          )}
                          {order.dp_rejection_reason && (
                            <p className="font-medium text-red-700">
                              Alasan tolak: {order.dp_rejection_reason}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {order.dp_proof_storage_path && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => onOpenDpPreview(order)}
                            >
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Lihat Bukti DP</span>
                            </Button>
                          )}
                          {dpStatus === 'pending_verification' && (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={verifyingDp}
                                onClick={() => void handleVerifyDp('verify')}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Setujui DP (Terverifikasi)</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={verifyingDp}
                                onClick={() => setShowDpRejectForm((prev) => !prev)}
                                className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-800"
                              >
                                Tolak DP
                              </Button>
                            </>
                          )}
                        </div>

                        {showDpRejectForm && dpStatus === 'pending_verification' && (
                          <div className="rounded-lg border border-red-200 bg-red-50 p-3 space-y-2">
                            <Input
                              value={dpRejectReason}
                              onChange={(e) => setDpRejectReason(e.target.value)}
                              placeholder="Alasan penolakan DP (wajib, misal: nominal kurang / foto buram)..."
                              className="h-9 bg-white text-xs"
                            />
                            <div className="flex flex-wrap gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={verifyingDp || !dpRejectReason.trim()}
                                onClick={() => void handleVerifyDp('reject')}
                                className="border-red-300 bg-red-600 text-white hover:bg-red-700 hover:text-white"
                              >
                                Konfirmasi Tolak DP
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setShowDpRejectForm(false);
                                  setDpRejectReason('');
                                }}
                              >
                                Batal
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {dpLogsTableAvailable && dpLogs.length > 0 && (
                      <div className="border-t border-[#DCE5DC] pt-2">
                        <p className="text-[11px] font-bold text-[#26352C]">Riwayat Verifikasi DP</p>
                        <ul className="mt-1 max-h-32 space-y-1 overflow-y-auto pr-1 text-[11px] text-[#3E4F45]">
                          {dpLogs.map((log) => (
                            <li key={log.id} className="flex flex-wrap justify-between gap-2">
                              <span>
                                <strong className="text-[#26352C]">
                                  {DP_EVENT_LABELS[log.event_type]}
                                </strong>
                                {log.notes ? ` — ${log.notes}` : ''}
                              </span>
                              <span className="text-[10px] text-[#4A5A50] tabular-nums">
                                {new Date(log.created_at).toLocaleString('id-ID')}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </OrderAccordionSection>

          {/* 4. Komunikasi WhatsApp dan Riwayat Pengiriman (Ringkas) */}
          <OrderAccordionSection
            title="Komunikasi WhatsApp dan Riwayat Pengiriman"
            icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
            meta={`${shortWaLabel} · ${order.whatsapp_send_count ?? 0}×`}
            metaTone={waMetaTone}
            open={openSections.whatsapp}
            onToggle={() => toggleSection('whatsapp')}
          >
            <div className="space-y-3 text-xs">
              <div className="flex flex-col gap-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-semibold text-[#4A5A50]">
                      Status Komunikasi:
                    </span>
                    <span
                      className={cn(
                        'rounded-md px-2 py-0.5 text-[11px] font-bold',
                        getWhatsAppBadgeClass(effectiveWaStatus)
                      )}
                    >
                      {WHATSAPP_STATUS_LABELS[effectiveWaStatus]}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#3E4F45] tabular-nums">
                    Pengiriman/pembukaan dikonfirmasi:{' '}
                    <strong className="text-[#26352C]">{order.whatsapp_send_count ?? 0}×</strong>
                    {order.whatsapp_opened_at
                      ? ` · Terakhir dibuka: ${new Date(order.whatsapp_opened_at).toLocaleString('id-ID')}`
                      : ''}
                  </p>
                  {order.whatsapp_sent_confirmed_at && (
                    <p className="text-[11px] font-medium text-[#245C43] tabular-nums">
                      Dikonfirmasi terkirim: {new Date(order.whatsapp_sent_confirmed_at).toLocaleString('id-ID')} oleh{' '}
                      {resolveProfileLabel(order.whatsapp_sent_confirmed_by, profilesById)}
                    </p>
                  )}
                </div>

                {isOrderConfirmed && (
                  <div className="flex flex-wrap gap-2">
                    {readyWaUrl && (
                      <Button asChild type="button" size="sm" variant="secondary">
                        <a href={readyWaUrl} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Buka WhatsApp</span>
                        </a>
                      </Button>
                    )}

                    {effectiveWaStatus !== 'sent_confirmed' && (
                      <Button
                        type="button"
                        size="sm"
                        disabled={waBusy}
                        onClick={() => void handleMarkWhatsAppSent()}
                      >
                        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Konfirmasi Pesan Terkirim</span>
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={waBusy || !phoneValidation.valid}
                      onClick={() => void handleResendWhatsApp()}
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Kirim Ulang</span>
                    </Button>
                  </div>
                )}
              </div>

              <p className="text-[11px] leading-relaxed text-[#4A5A50]">
                {phoneValidation.valid
                  ? `Nomor valid (+${phoneValidation.normalized}). `
                  : `${phoneValidation.message} `}
                Membuka tautan WhatsApp tidak otomatis dianggap terkirim sebelum Admin menekan <strong className="text-[#26352C]">Konfirmasi Pesan Terkirim</strong>.
              </p>

              {/* Collapsible Communication History */}
              <details className="rounded-lg border border-[#DCE5DC] bg-white px-3 py-2">
                <summary className="flex cursor-pointer items-center justify-between text-[11px] font-bold text-[#26352C]">
                  <span>Riwayat Komunikasi ({commLogs.length})</span>
                  <span className="text-[10px] font-semibold text-[#4A5A50]">Buka / Tutup</span>
                </summary>
                <div className="mt-2 border-t border-[#DCE5DC] pt-2">
                  {!commLogTableAvailable || waColumnMissing ? (
                    <p className="text-[11px] text-amber-900">
                      Riwayat komunikasi belum tersimpan permanen. Jalankan migration{' '}
                      <code className="font-mono font-semibold">
                        007_order_whatsapp_confirmation.sql
                      </code>{' '}
                      di Supabase SQL Editor.
                    </p>
                  ) : commLogs.length === 0 ? (
                    <p className="text-[11px] text-[#4A5A50]">
                      Belum ada aktivitas komunikasi yang tercatat untuk pesanan ini.
                    </p>
                  ) : (
                    <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                      {commLogs.map((log) => (
                        <li
                          key={log.id}
                          className="rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/60 px-2.5 py-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold text-[#26352C]">
                              {COMM_EVENT_LABELS[log.event_type]}
                            </span>
                            <span className="text-[10px] text-[#4A5A50] tabular-nums">
                              {new Date(log.created_at).toLocaleString('id-ID')}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[10px] text-[#4A5A50]">
                            Oleh: {resolveProfileLabel(log.actor_id, profilesById)}
                            {log.recipient_phone ? ` · Tujuan: ${log.recipient_phone}` : ''}
                          </p>
                          {log.notes && (
                            <p className="mt-0.5 text-[10px] text-[#3E4F45]">{log.notes}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
            </div>
          </OrderAccordionSection>

          {/* 5. Verifikasi Jarak dan Pembayaran */}
          <OrderAccordionSection
            title="Verifikasi Jarak dan Pembayaran"
            icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            meta={ROUTING_STATUS_LABELS[order.routing_status]}
            open={openSections.verification}
            onToggle={() => toggleSection('verification')}
          >
            <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#26352C]">
                    Verifikasi Jarak (km)
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={distanceInput}
                    onChange={(e) => setDistanceInput(e.target.value)}
                    placeholder="Mis. 3.4"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#26352C]">
                    Total Produk (Rp)
                  </label>
                  <Input
                    type="number"
                    step="500"
                    min="0"
                    value={subtotalInput}
                    onChange={(e) => setSubtotalInput(e.target.value)}
                    placeholder="0"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#26352C]">
                    Status Pesanan
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as OrderLifecycleStatus)}
                    className="h-10 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C]"
                  >
                    {statusSelectOptions.map((key) => (
                      <option key={key} value={key}>
                        {ORDER_STATUS_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#26352C]">
                    Status Pembayaran
                  </label>
                  <select
                    value={paymentStatus}
                    onChange={(e) => setPaymentStatus(e.target.value as PaymentStatus)}
                    className="h-10 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C]"
                  >
                    {(Object.keys(PAYMENT_STATUS_LABELS) as PaymentStatus[]).map((key) => (
                      <option key={key} value={key}>
                        {PAYMENT_STATUS_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-bold text-[#26352C]">
                    Status Settlement Driver
                  </label>
                  <select
                    value={settlementStatus}
                    onChange={(e) => setSettlementStatus(e.target.value as SettlementStatus)}
                    className="h-10 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C]"
                  >
                    {(Object.keys(SETTLEMENT_STATUS_LABELS) as SettlementStatus[]).map((key) => (
                      <option key={key} value={key}>
                        {SETTLEMENT_STATUS_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#DCE5DC] pt-3">
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[#4A5A50]">
                  <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#5B8C68]" aria-hidden="true" />
                  {isLegacyAwaitingAdmin
                    ? 'Pesanan legacy: konfirmasi ongkir hanya untuk data lama sebelum auto-dispatch aktif.'
                    : 'Auto-dispatch berjalan otomatis tanpa perlu konfirmasi ongkir Admin. Tombol ini hanya untuk koreksi opsional.'}
                </span>
                <div className="flex flex-wrap gap-2.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={saving || assigningDriver || waBusy}
                    onClick={() => void handleSaveGeneralChanges()}
                  >
                    Simpan Perubahan
                  </Button>
                  <Button
                    type="button"
                    variant={isLegacyAwaitingAdmin ? 'default' : 'outline'}
                    size="sm"
                    disabled={saving || assigningDriver || waBusy}
                    onClick={() => void handleConfirmShipping()}
                  >
                    <Truck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {saving
                        ? 'Menyimpan...'
                        : isLegacyAwaitingAdmin
                          ? 'Konfirmasi Ongkir Final (Legacy)'
                          : 'Perbarui Jarak/Ongkir (Opsional)'}
                    </span>
                  </Button>
                </div>
              </div>
            </div>
          </OrderAccordionSection>

          {/* 6. Riwayat Aktivitas Pesanan (Timeline) */}
          <OrderAccordionSection
            title="Riwayat Aktivitas Pesanan (Timeline)"
            icon={<History className="h-4 w-4" aria-hidden="true" />}
            meta={`${activityLogs.length} aktivitas`}
            open={openSections.timeline}
            onToggle={() => toggleSection('timeline')}
          >
            <div className="text-xs">
              {!activityLogsTableAvailable ? (
                <p className="text-[11px] text-amber-900">
                  Riwayat aktivitas terpadu belum tersedia. Jalankan migration{' '}
                  <code className="font-mono font-semibold">
                    008_driver_assignment_and_tracking.sql
                  </code>{' '}
                  di Supabase SQL Editor.
                </p>
              ) : activityLogs.length === 0 ? (
                <p className="text-[11px] text-[#4A5A50]">
                  Belum ada aktivitas pesanan yang tercatat.
                </p>
              ) : (
                <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                  {activityLogs.map((log) => (
                    <li
                      key={log.id}
                      className="rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/60 px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-bold text-[#26352C]">
                          {ORDER_ACTIVITY_LABELS[log.activity_type]}
                        </span>
                        <span className="text-[10px] font-medium text-[#4A5A50] tabular-nums">
                          {new Date(log.created_at).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#3E4F45]">
                        Oleh: {resolveProfileLabel(log.actor_id, profilesById)}
                        {log.notes ? ` · ${log.notes}` : ''}
                      </p>
                    </li>
                  ))}
                </ul>
              )}

              {/* Migration 014: Read-only Address Verification Audit Log */}
              {isM14Regular && (
                <div className="mt-4 border-t border-[#DCE5DC] pt-3 space-y-2">
                  <p className="text-[11px] font-bold text-[#1D2C24]">
                    Audit Verifikasi Alamat &amp; Area Layanan ({addrVerifLogs.length})
                  </p>
                  {!addrVerifLogsTableAvailable ? (
                    <p className="text-[11px] text-amber-900">
                      Tabel audit verifikasi alamat belum tersedia. Jalankan migration{' '}
                      <code className="font-mono font-semibold">
                        014_atomic_regular_order_creation.sql
                      </code>{' '}
                      di Supabase SQL Editor.
                    </p>
                  ) : addrVerifLogs.length === 0 ? (
                    <p className="text-[11px] text-[#4A5A50]">
                      Belum ada catatan verifikasi alamat untuk pesanan ini.
                    </p>
                  ) : (
                    <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                      {addrVerifLogs.map((log) => (
                        <li
                          key={log.id}
                          className="rounded-lg border border-[#DCE5DC] bg-white px-3 py-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-bold text-[#1D2C24]">
                              {ADDRESS_VERIFICATION_OUTCOME_LABELS[log.outcome]}
                            </span>
                            <span className="text-[10px] font-medium text-[#4A5A50] tabular-nums">
                              {new Date(log.created_at).toLocaleString('id-ID')}
                            </span>
                          </div>
                          <p className="mt-0.5 text-[10px] text-[#4A5A50]">
                            Peran: <strong className="text-[#1D2C24] uppercase">{log.actor_role}</strong>
                            {' · '}
                            {resolveProfileLabel(log.actor_id, profilesById)}
                            {log.verification_source
                              ? ` · Sumber: ${log.verification_source}`
                              : ''}
                            {log.matched_service_area_name
                              ? ` · Area: ${log.matched_service_area_name}`
                              : ''}
                            {log.route_distance_km !== null
                              ? ` · Rute: ${formatDistanceKm(Number(log.route_distance_km))}`
                              : ''}
                            {log.pin_mismatch_meters !== null &&
                            log.pin_mismatch_meters !== undefined
                              ? ` · Selisih pin: ${Math.round(Number(log.pin_mismatch_meters))} m`
                              : ''}
                          </p>
                          {log.driver_gps_latitude !== null &&
                            log.driver_gps_latitude !== undefined &&
                            log.driver_gps_longitude !== null &&
                            log.driver_gps_longitude !== undefined && (
                              <p className="mt-0.5 text-[10px] text-[#4A5A50] tabular-nums">
                                GPS perangkat driver: {Number(log.driver_gps_latitude).toFixed(5)},{' '}
                                {Number(log.driver_gps_longitude).toFixed(5)}
                                {log.driver_gps_accuracy_m !== null &&
                                log.driver_gps_accuracy_m !== undefined
                                  ? ` (±${Math.round(Number(log.driver_gps_accuracy_m))} m)`
                                  : ''}
                              </p>
                            )}
                          {log.notes && (
                            <p className="mt-0.5 text-[11px] text-[#26352C]">{log.notes}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </OrderAccordionSection>

          {/* 7. Pengaturan dan Tindakan Admin (Fallback Override & Info Driver WA) */}
          <OrderAccordionSection
            title="Pengaturan dan Tindakan Admin"
            icon={<Settings2 className="h-4 w-4" aria-hidden="true" />}
            meta={needsFallbackDispatch ? 'Perlu perhatian' : 'Cadangan opsional'}
            metaTone={needsFallbackDispatch ? 'warning' : 'neutral'}
            open={openSections.admin_actions}
            onToggle={() => toggleSection('admin_actions')}
          >
            <div className="space-y-4">
              <p className="text-[11px] leading-relaxed text-[#4A5A50]">
                Gunakan kontrol di bawah ini <strong className="text-[#26352C]">hanya untuk pengecualian</strong> (tidak ada driver tersedia, semua driver menolak, atau perlu penggantian darurat). Pesanan reguler normal sudah diproses otomatis oleh sistem.
              </p>

              <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <div className="grid flex-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-[#26352C]">
                      <UserCheck className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                      <span>Penugasan Driver (Override Manual)</span>
                    </label>
                    <select
                      value={driverId}
                      disabled={isOrderFinished}
                      onChange={(e) => setDriverId(e.target.value)}
                      className="h-10 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C] disabled:opacity-60"
                    >
                      <option value="">Belum ditugaskan</option>
                      {drivers.map((d) => {
                        const avail = getDriverAvailability(d.id);
                        const isCurrent = d.id === order.driver_id;
                        const disabledOption =
                          availabilityTableAvailable && avail !== 'available' && !isCurrent;
                        return (
                          <option key={d.id} value={d.id} disabled={disabledOption}>
                            {d.full_name} — {DRIVER_AVAILABILITY_LABELS[avail]}
                            {isCurrent ? ' (Aktif di pesanan ini)' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1.5 block text-xs font-bold text-[#26352C]">
                      Alasan Penggantian (Opsional)
                    </label>
                    <Input
                      type="text"
                      value={assignReason}
                      disabled={isOrderFinished}
                      onChange={(e) => setAssignReason(e.target.value)}
                      placeholder="Mis. Driver sebelumnya kendala kendaraan"
                      className="h-10 bg-white text-xs"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={redispatching || assigningDriver || saving || isOrderFinished}
                    onClick={() => void handleAutoRedispatch()}
                  >
                    <RefreshCw
                      className={cn('h-3.5 w-3.5', redispatching && 'animate-spin')}
                      aria-hidden="true"
                    />
                    <span>Cari Driver Otomatis</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={assigningDriver || saving || driverWaBusy || isOrderFinished}
                    onClick={() => void handleAssignDriver()}
                  >
                    <Truck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {assigningDriver
                        ? 'Menugaskan...'
                        : order.driver_id
                          ? 'Ganti Driver Manual'
                          : 'Tugaskan Manual'}
                    </span>
                  </Button>
                </div>
              </div>

              {!availabilityTableAvailable && (
                <p className="text-[11px] text-amber-900">
                  Catatan: tabel ketersediaan driver belum aktif. Jalankan migration{' '}
                  <code className="font-mono font-semibold">
                    008_driver_assignment_and_tracking.sql
                  </code>{' '}
                  di Supabase SQL Editor untuk mengaktifkan filter ketersediaan otomatis, anti-duplikasi penugasan aktif, dan notifikasi in-app driver.
                </p>
              )}

              {order.driver_id && (
                <div className="space-y-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5 text-xs">
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-0.5">
                      <p className="text-[#245C43]">
                        Driver aktif:{' '}
                        <strong>{resolveProfileLabel(order.driver_id, profilesById)}</strong>
                      </p>
                      <p className="text-[11px] text-[#4A5A50] tabular-nums">
                        {order.driver_assigned_at
                          ? `Ditugaskan: ${new Date(order.driver_assigned_at).toLocaleString('id-ID')}`
                          : 'Waktu penugasan menunggu migration 008.'}
                        {order.driver_accepted_at
                          ? ` · Diterima driver: ${new Date(order.driver_accepted_at).toLocaleString('id-ID')}`
                          : ''}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'inline-flex w-fit rounded-md px-2 py-0.5 text-[11px] font-bold',
                        getWhatsAppBadgeClass(effectiveDriverWaStatus)
                      )}
                    >
                      Info Driver WA: {WHATSAPP_STATUS_LABELS[effectiveDriverWaStatus]}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={effectiveDriverWaStatus === 'not_sent' ? 'default' : 'outline'}
                      disabled={driverWaBusy || !phoneValidation.valid}
                      onClick={() =>
                        void handleOpenDriverInfoWhatsApp(effectiveDriverWaStatus !== 'not_sent')
                      }
                    >
                      <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {effectiveDriverWaStatus === 'not_sent'
                          ? 'Kirim Informasi Driver via WhatsApp'
                          : 'Kirim Ulang Info Driver via WhatsApp'}
                      </span>
                    </Button>

                    {readyDriverWaUrl && (
                      <Button asChild type="button" size="sm" variant="secondary">
                        <a href={readyDriverWaUrl} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Buka WhatsApp</span>
                        </a>
                      </Button>
                    )}

                    {effectiveDriverWaStatus !== 'sent_confirmed' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={driverWaBusy}
                        onClick={() => void handleMarkDriverWaSent()}
                      >
                        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Konfirmasi Pesan Terkirim</span>
                      </Button>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-[#4A5A50]">
                    Membuka WhatsApp tidak otomatis menandai pesan terkirim — Admin tetap harus menekan <strong className="text-[#26352C]">Kirim</strong> secara manual di WhatsApp lalu menandai konfirmasi terkirim.
                    {(order.driver_wa_send_count ?? 0) > 0
                      ? ` (Dibuka ${order.driver_wa_send_count}×${order.driver_wa_opened_at ? `, terakhir ${new Date(order.driver_wa_opened_at).toLocaleString('id-ID')}` : ''})`
                      : ''}
                    {driverWaColumnMissing && ' — Jalankan migration 008 untuk penyimpanan permanen.'}
                  </p>
                </div>
              )}

              {assignmentsTableAvailable && (
                <details className="rounded-lg border border-[#DCE5DC] bg-white px-3 py-2 text-xs">
                  <summary className="flex cursor-pointer items-center justify-between text-[11px] font-bold text-[#26352C]">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                      Riwayat Penugasan Driver ({assignments.length})
                    </span>
                    <span className="text-[10px] font-semibold text-[#4A5A50]">Buka / Tutup</span>
                  </summary>
                  <div className="mt-2 border-t border-[#DCE5DC] pt-2">
                    {assignments.length === 0 ? (
                      <p className="text-[11px] text-[#4A5A50]">
                        Belum ada riwayat penugasan driver yang tercatat.
                      </p>
                    ) : (
                      <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                        {assignments.map((row) => (
                          <li
                            key={row.id}
                            className="rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/60 px-2.5 py-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="font-semibold text-[#26352C]">
                                {resolveProfileLabel(row.driver_id, profilesById)}{' '}
                                <span className={row.is_active ? 'text-[#245C43]' : 'text-[#4A5A50]'}>
                                  ({row.is_active ? 'Aktif' : 'Diganti / Selesai'})
                                </span>
                              </span>
                              <span className="text-[10px] text-[#4A5A50] tabular-nums">
                                {new Date(row.assigned_at).toLocaleString('id-ID')}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[10px] text-[#3E4F45]">
                              Oleh: {resolveProfileLabel(row.assigned_by, profilesById)}
                              {row.unassigned_at
                                ? ` · Dilepas: ${new Date(row.unassigned_at).toLocaleString('id-ID')}`
                                : ''}
                              {row.change_reason ? ` · Alasan: ${row.change_reason}` : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </details>
              )}
            </div>
          </OrderAccordionSection>
        </div>
      )}
    </Card>
  );
}

type OrderFilterTab =
  | 'all'
  | 'new_orders'
  | 'offered'
  | 'accepted'
  | 'no_driver'
  | 'issues'
  | 'exceptions'
  | 'area_approval'
  | 'dp_pending'
  | 'waiting_driver'
  | 'active'
  | 'completed'
  | 'cancelled';

export function OrdersManagementPanel({
  ordersResult,
  communicationLogsResult,
  driverAvailabilityResult,
  orderAssignmentsResult,
  orderActivityLogsResult,
  drivers,
  allProfiles = [],
  onUpdated,
}: OrdersManagementPanelProps) {
  const [feedback, setFeedback] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<OrderFilterTab>('all');
  const [serviceFilter, setServiceFilter] = useState<'all' | OrderType>('all');

  // Migration 011 & 014: Admin exception notifications, DP logs, address verification logs & service areas
  const [adminNotifs, setAdminNotifs] = useState<AdminNotificationsQueryResult | null>(null);
  const [dpLogsResult, setDpLogsResult] = useState<DpVerificationLogsQueryResult | null>(null);
  const [addrLogsResult, setAddrLogsResult] =
    useState<AddressVerificationLogsQueryResult | null>(null);
  const [serviceAreas, setServiceAreas] = useState<ServiceAreaRow[]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewMime, setPreviewMime] = useState<string | null>(null);

  const commLogTableAvailable = communicationLogsResult?.tableAvailable ?? false;
  const assignmentsTableAvailable = orderAssignmentsResult?.tableAvailable ?? false;
  const activityLogsTableAvailable = orderActivityLogsResult?.tableAvailable ?? false;
  const availabilityTableAvailable = driverAvailabilityResult?.tableAvailable ?? false;

  const loadExtraOpsData = useCallback(async () => {
    try {
      const orderIds = (ordersResult?.orders ?? []).map((o) => o.id);
      const [notifRes, dpRes, addrRes, areasRes] = await Promise.all([
        fetchAdminNotifications(),
        fetchOrderDpVerificationLogs(orderIds),
        fetchOrderAddressVerificationLogs(orderIds),
        fetchServiceAreas(),
      ]);
      setAdminNotifs(notifRes);
      setDpLogsResult(dpRes);
      setAddrLogsResult(addrRes);
      setServiceAreas(areasRes.areas);
    } catch {
      // Optional when migration 011 / 014 has not yet been applied
    }
  }, [ordersResult?.orders]);

  useEffect(() => {
    void loadExtraOpsData();
  }, [loadExtraOpsData]);

  useEffect(() => {
    if (!supabase) return;
    const channel = supabase
      .channel('admin-ops-alerts')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'admin_notifications' },
        () => {
          void loadExtraOpsData();
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'order_dp_verification_logs' },
        () => {
          void loadExtraOpsData();
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'order_address_verification_logs' },
        () => {
          void loadExtraOpsData();
        }
      )
      .subscribe();
    return () => {
      void supabase?.removeChannel(channel);
    };
  }, [loadExtraOpsData]);

  const handleOpenDpPreview = async (order: OrderWithDetails) => {
    if (!order.dp_proof_storage_path) return;
    setError(null);
    try {
      const url = await getDpProofSignedUrl(order.dp_proof_storage_path);
      setPreviewTitle(`Bukti DP ${order.order_code} (${order.customer_name})`);
      setPreviewMime(order.dp_proof_mime_type ?? null);
      setPreviewUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuka bukti pembayaran DP.');
    }
  };

  const handleOpenJastipPreview = async (
    storagePath: string,
    title: string,
    mime: string | null | undefined,
  ) => {
    setError(null);
    try {
      const url = await getJastipAssetSignedUrl(storagePath);
      setPreviewTitle(title);
      setPreviewMime(mime ?? null);
      setPreviewUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuka lampiran Jastip.');
    }
  };

  const handleMarkNotifRead = async (id: string) => {
    try {
      await markAdminNotificationRead(id);
      await loadExtraOpsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menandai notifikasi.');
    }
  };

  const handleMarkAllNotifsRead = async () => {
    try {
      await markAllAdminNotificationsRead();
      await loadExtraOpsData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menandai semua notifikasi.');
    }
  };

  const availabilityByDriverId = useMemo(() => {
    const map: Record<string, DriverAvailabilityStatus> = {};
    for (const [id, row] of Object.entries(
      driverAvailabilityResult?.availabilityByDriverId ?? {}
    )) {
      map[id] = row.availability_status;
    }
    return map;
  }, [driverAvailabilityResult?.availabilityByDriverId]);

  const profilesById = useMemo(() => {
    const map = new Map<string, ProfileRow>();
    for (const p of allProfiles) map.set(p.id, p);
    for (const d of drivers) map.set(d.id, d);
    return map;
  }, [allProfiles, drivers]);

  const allOrders = ordersResult?.orders ?? [];
  const serviceScopedOrders = useMemo(() => {
    if (serviceFilter === 'all') return allOrders;
    return allOrders.filter((o) => (o.order_type ?? 'regular') === serviceFilter);
  }, [allOrders, serviceFilter]);

  const isNewSearchingOrder = (o: OrderWithDetails) =>
    o.status === 'waiting_driver' && o.dispatch_status === 'searching';
  const isOfferedOrder = (o: OrderWithDetails) =>
    o.status === 'awaiting_driver_acceptance';
  const isDriverAcceptedOrder = (o: OrderWithDetails) =>
    !['completed', 'cancelled', 'issue_reported', 'awaiting_driver_acceptance', 'waiting_driver', 'awaiting_area_approval', 'awaiting_admin_confirmation'].includes(o.status) &&
    Boolean(o.driver_id);
  const isNoDriverOrder = (o: OrderWithDetails) =>
    o.status === 'waiting_driver' && o.dispatch_status !== 'searching';
  const isProblemOrder = (o: OrderWithDetails) =>
    o.status === 'issue_reported' ||
    o.status === 'awaiting_area_approval' ||
    o.status === 'awaiting_admin_confirmation';

  const counts = useMemo(
    () => ({
      all: serviceScopedOrders.length,
      new_orders: serviceScopedOrders.filter(isNewSearchingOrder).length,
      offered: serviceScopedOrders.filter(isOfferedOrder).length,
      accepted: serviceScopedOrders.filter(isDriverAcceptedOrder).length,
      no_driver: serviceScopedOrders.filter(isNoDriverOrder).length,
      issues: serviceScopedOrders.filter(isProblemOrder).length,
      exceptions: serviceScopedOrders.filter((o) => isExceptionOrder(o)).length,
      area_approval: serviceScopedOrders.filter(
        (o) => o.status === 'awaiting_area_approval'
      ).length,
      dp_pending: serviceScopedOrders.filter(
        (o) => o.dp_status === 'pending_verification'
      ).length,
      waiting_driver: serviceScopedOrders.filter(
        (o) => o.status === 'waiting_driver'
      ).length,
      active: serviceScopedOrders.filter(
        (o) => !['completed', 'cancelled'].includes(o.status)
      ).length,
      completed: serviceScopedOrders.filter((o) => o.status === 'completed').length,
      cancelled: serviceScopedOrders.filter((o) => o.status === 'cancelled').length,
    }),
    [serviceScopedOrders]
  );

  const filteredOrders = useMemo(() => {
    switch (filterTab) {
      case 'new_orders':
        return serviceScopedOrders.filter(isNewSearchingOrder);
      case 'offered':
        return serviceScopedOrders.filter(isOfferedOrder);
      case 'accepted':
        return serviceScopedOrders.filter(isDriverAcceptedOrder);
      case 'no_driver':
        return serviceScopedOrders.filter(isNoDriverOrder);
      case 'issues':
        return serviceScopedOrders.filter(isProblemOrder);
      case 'exceptions':
        return serviceScopedOrders.filter((o) => isExceptionOrder(o));
      case 'area_approval':
        return serviceScopedOrders.filter(
          (o) => o.status === 'awaiting_area_approval'
        );
      case 'dp_pending':
        return serviceScopedOrders.filter(
          (o) => o.dp_status === 'pending_verification'
        );
      case 'waiting_driver':
        return serviceScopedOrders.filter((o) => o.status === 'waiting_driver');
      case 'active':
        return serviceScopedOrders.filter(
          (o) => !['completed', 'cancelled'].includes(o.status)
        );
      case 'completed':
        return serviceScopedOrders.filter((o) => o.status === 'completed');
      case 'cancelled':
        return serviceScopedOrders.filter((o) => o.status === 'cancelled');
      default:
        return serviceScopedOrders;
    }
  }, [serviceScopedOrders, filterTab]);

  if (!ordersResult || !ordersResult.tableAvailable) {
    return (
      <Card className="p-6">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#8F5B00]" aria-hidden="true" />
          <div className="space-y-1.5 text-sm">
            <h2 className="font-display font-bold text-[#26352C]">
              Tabel Pesanan &amp; Ongkir Belum Tersedia
            </h2>
            <p className="text-xs leading-relaxed text-[#3E4F45]">
              Jalankan migration{' '}
              <code className="font-mono text-[#26352C]">
                005_fix_profiles_grants_and_rls.sql
              </code>{' '}
              sampai{' '}
              <code className="font-mono text-[#26352C]">
                012_jastip_custom_and_service_areas.sql
              </code>{' '}
              di Supabase SQL Editor untuk mengaktifkan pesanan reguler, Jastip Custom Tempat, area layanan, penugasan driver terdekat, dan DP 70%.
            </p>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {/* Operational Exception Alerts Panel */}
      {adminNotifs && adminNotifs.tableAvailable && adminNotifs.notifications.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/45 p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-amber-800" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold text-[#26352C]">
                Pemberitahuan Operasional &amp; Kendala
              </h2>
              {adminNotifs.unreadCount > 0 && (
                <span className="rounded-md bg-red-600 px-2 py-0.5 text-[10px] font-bold text-white tabular-nums">
                  {adminNotifs.unreadCount} belum dibaca
                </span>
              )}
            </div>
            {adminNotifs.unreadCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleMarkAllNotifsRead()}
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tandai Semua Dibaca</span>
              </Button>
            )}
          </div>
          <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1 text-xs">
            {adminNotifs.notifications.slice(0, 10).map((n) => (
              <li
                key={n.id}
                className={cn(
                  'flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between',
                  n.is_read
                    ? 'border-[#DCE5DC] bg-white/90 text-[#4A5A50]'
                    : 'border-amber-300 bg-white text-[#26352C]'
                )}
              >
                <div className="min-w-0">
                  <p className="font-bold">
                    {n.title}{' '}
                    <span className="font-medium text-[10px] text-[#4A5A50]">
                      ({ADMIN_NOTIF_CATEGORY_LABELS[n.category] ?? n.category})
                    </span>
                  </p>
                  <p className="text-[11px]">{n.body}</p>
                </div>
                {!n.is_read && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleMarkNotifRead(n.id)}
                    className="shrink-0"
                  >
                    Tandai Dibaca
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Service Type Filter */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { key: 'all', label: `Semua Layanan (${allOrders.length})` },
            {
              key: 'regular',
              label: `Pesanan Reguler (${allOrders.filter((o) => (o.order_type ?? 'regular') === 'regular').length})`,
            },
            {
              key: 'custom_jastip',
              label: `Jastip Custom (${allOrders.filter((o) => o.order_type === 'custom_jastip').length})`,
            },
          ] as Array<{ key: 'all' | OrderType; label: string }>
        ).map((svc) => (
          <button
            key={svc.key}
            type="button"
            onClick={() => setServiceFilter(svc.key)}
            className={cn(
              'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums',
              serviceFilter === svc.key
                ? 'bg-[#26352C] text-white'
                : 'border border-[#DCE5DC] bg-[#F8F5EC] text-[#26352C] hover:bg-[#E8F0E8]'
            )}
          >
            {svc.label}
          </button>
        ))}
      </div>

      {/* 5-State Realtime Auto-Dispatch Monitoring Strip */}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        {(
          [
            {
              key: 'new_orders',
              label: 'Pesanan Baru',
              count: counts.new_orders,
              hint: 'Mulai pencarian otomatis',
              activeCls: 'border-[#245C43] bg-[#E8F0E8]',
            },
            {
              key: 'offered',
              label: 'Sedang Ditawarkan',
              count: counts.offered,
              hint: 'Menunggu respons driver',
              activeCls: 'border-sky-400 bg-sky-50',
            },
            {
              key: 'accepted',
              label: 'Driver Sudah Menerima',
              count: counts.accepted,
              hint: 'Dalam proses pemenuhan',
              activeCls: 'border-[#5B8C68] bg-[#E8F0E8]/70',
            },
            {
              key: 'no_driver',
              label: 'Tidak Ada Driver',
              count: counts.no_driver,
              hint: 'Antrean pengecualian',
              activeCls: 'border-amber-400 bg-amber-50',
            },
            {
              key: 'issues',
              label: 'Pesanan Bermasalah',
              count: counts.issues,
              hint: 'Kendala / luar area / legacy',
              activeCls: 'border-red-300 bg-red-50',
            },
          ] as Array<{
            key: OrderFilterTab;
            label: string;
            count: number;
            hint: string;
            activeCls: string;
          }>
        ).map((card) => (
          <button
            key={card.key}
            type="button"
            onClick={() =>
              setFilterTab((prev) => (prev === card.key ? 'all' : card.key))
            }
            className={cn(
              'rounded-xl border p-3 text-left transition-colors cursor-pointer',
              filterTab === card.key
                ? card.activeCls
                : 'border-[#DCE5DC] bg-white hover:bg-[#F8F5EC]'
            )}
          >
            <p className="text-[11px] font-bold text-[#3E4F45]">{card.label}</p>
            <p className="mt-0.5 font-display text-2xl font-extrabold text-[#26352C] tabular-nums">
              {card.count}
            </p>
            <p className="text-[10px] font-medium text-[#4A5A50]">{card.hint}</p>
          </button>
        ))}
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {(
          [
            { key: 'all', label: `Semua (${counts.all})` },
            { key: 'exceptions', label: `Perlu Penanganan (${counts.exceptions})` },
            { key: 'offered', label: `Ditawarkan (${counts.offered})` },
            { key: 'accepted', label: `Diterima Driver (${counts.accepted})` },
            { key: 'no_driver', label: `Tidak Ada Driver (${counts.no_driver})` },
            { key: 'issues', label: `Bermasalah (${counts.issues})` },
            { key: 'area_approval', label: `Persetujuan Area (${counts.area_approval})` },
            { key: 'dp_pending', label: `Verifikasi DP (${counts.dp_pending})` },
            { key: 'active', label: `Aktif (${counts.active})` },
            { key: 'completed', label: `Selesai (${counts.completed})` },
            { key: 'cancelled', label: `Dibatalkan (${counts.cancelled})` },
          ] as Array<{ key: OrderFilterTab; label: string }>
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilterTab(tab.key)}
            className={cn(
              'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums',
              filterTab === tab.key
                ? 'bg-[#245C43] text-white'
                : 'border border-[#DCE5DC] bg-white text-[#26352C] hover:bg-[#E8F0E8]'
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {ordersResult.errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{ordersResult.errorMessage}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {warning && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{warning}</span>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {communicationLogsResult && !communicationLogsResult.tableAvailable && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Riwayat komunikasi WhatsApp belum tersimpan permanen di Supabase. Jalankan migration{' '}
            <code className="font-mono font-semibold">
              supabase/migrations/007_order_whatsapp_confirmation.sql
            </code>{' '}
            di Supabase SQL Editor.
          </span>
        </div>
      )}

      {filteredOrders.length === 0 ? (
        <Card className="p-8 text-center">
          <p className="text-sm font-semibold text-[#26352C]">
            Tidak ada pesanan pada filter ini
          </p>
          <p className="mt-1 text-xs text-[#4A5A50]">
            Pesanan baru otomatis masuk ke pencarian driver tanpa perlu konfirmasi manual Admin. Halaman ini menampilkan pesanan yang perlu dipantau, verifikasi DP 70%, dan kendala operasional.
          </p>
        </Card>
      ) : (
        filteredOrders.map((order) => (
          <OrderEditorCard
            key={order.id}
            order={order}
            commLogs={communicationLogsResult?.logsByOrderId[order.id] ?? []}
            commLogTableAvailable={commLogTableAvailable}
            assignments={orderAssignmentsResult?.assignmentsByOrderId[order.id] ?? []}
            assignmentsTableAvailable={assignmentsTableAvailable}
            activityLogs={orderActivityLogsResult?.logsByOrderId[order.id] ?? []}
            activityLogsTableAvailable={activityLogsTableAvailable}
            dpLogs={dpLogsResult?.logsByOrderId[order.id] ?? []}
            dpLogsTableAvailable={dpLogsResult?.tableAvailable ?? false}
            addrVerifLogs={addrLogsResult?.logsByOrderId[order.id] ?? []}
            addrVerifLogsTableAvailable={addrLogsResult?.tableAvailable ?? false}
            serviceAreas={serviceAreas}
            availabilityByDriverId={availabilityByDriverId}
            availabilityTableAvailable={availabilityTableAvailable}
            drivers={drivers}
            profilesById={profilesById}
            onUpdated={async () => {
              await onUpdated();
              await loadExtraOpsData();
            }}
            onOpenDpPreview={(o) => void handleOpenDpPreview(o)}
            onOpenJastipPreview={(path, title, mime) =>
              void handleOpenJastipPreview(path, title, mime)
            }
            onFeedback={(msg) => {
              setError(null);
              setWarning(null);
              setFeedback(msg);
            }}
            onWarning={(msg) => {
              setError(null);
              setFeedback(null);
              setWarning(msg);
            }}
            onError={(msg) => {
              setFeedback(null);
              setWarning(null);
              setError(msg);
            }}
          />
        ))
      )}

      {/* Signed-URL DP Proof Preview Modal */}
      {previewUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={previewTitle}
        >
          <div className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between gap-2 border-b border-[#DCE5DC] pb-2">
              <h3 className="text-sm font-bold text-[#26352C]">{previewTitle}</h3>
              <button
                type="button"
                onClick={() => setPreviewUrl(null)}
                className="rounded-lg p-1 text-[#4A5A50] hover:bg-[#F8F5EC] hover:text-[#26352C] cursor-pointer"
                aria-label="Tutup pratinjau bukti DP"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {previewMime === 'application/pdf' ? (
              <div className="space-y-3 text-center text-xs">
                <p className="text-[#4A5A50]">
                  Bukti DP berupa dokumen PDF (tautan berlaku 5 menit).
                </p>
                <Button asChild size="sm">
                  <a href={previewUrl} target="_blank" rel="noopener noreferrer">
                    Buka Dokumen PDF
                  </a>
                </Button>
              </div>
            ) : (
              <img
                src={previewUrl}
                alt={previewTitle}
                className="mx-auto max-h-[65vh] w-auto rounded-xl border border-[#DCE5DC] object-contain"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
