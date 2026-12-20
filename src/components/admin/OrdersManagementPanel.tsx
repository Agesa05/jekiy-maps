import { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCheck,
  CheckCircle2,
  Clock,
  ExternalLink,
  History,
  Info,
  MapPin,
  MessageCircle,
  Package,
  RefreshCw,
  ShieldCheck,
  Store,
  Truck,
  UserCheck,
} from 'lucide-react';
import {
  DRIVER_AVAILABILITY_LABELS,
  ORDER_ACTIVITY_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUS_SELECT_OPTIONS,
  WHATSAPP_STATUS_LABELS,
  isOrderConfirmedStatus,
} from '@/src/lib/orderStatus';
import {
  buildCustomerConfirmationWhatsAppUrl,
  buildDriverAssignedWhatsAppUrl,
  calculateShippingBreakdown,
  formatDistanceKm,
  validateIndonesianWhatsAppNumber,
} from '@/src/lib/shipping';
import {
  assignDriverToOrderAsAdmin,
  confirmOrderShippingAsAdmin,
  recordOrderActivityLog,
  recordOrderCommunicationLog,
  updateDriverWaNotificationStatusAsAdmin,
  updateOrderAsAdmin,
  updateOrderWhatsAppStatusAsAdmin,
  type CommunicationLogsQueryResult,
  type DriverAvailabilityQueryResult,
  type OrderActivityLogsQueryResult,
  type OrderAssignmentsQueryResult,
  type OrdersQueryResult,
} from '@/src/services/shippingService';
import type {
  DriverAvailabilityStatus,
  OrderActivityLogRow,
  OrderAssignmentRow,
  OrderCommunicationEventType,
  OrderCommunicationLogRow,
  OrderLifecycleStatus,
  OrderWithDetails,
  PaymentStatus,
  ProfileRow,
  RoutingStatus,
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
  paid: 'Sudah Dibayar',
  refunded: 'Dikembalikan',
};

const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = {
  pending: 'Belum Settle',
  settled: 'Sudah Settle',
};

const ROUTING_STATUS_LABELS: Record<RoutingStatus, string> = {
  calculated: 'Rute Dihitung',
  failed: 'Routing Gagal',
  missing_coordinates: 'Koordinat Kurang',
  pending_admin_review: 'Tinjauan Admin',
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
  availabilityByDriverId,
  availabilityTableAvailable,
  drivers,
  profilesById,
  onUpdated,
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
  availabilityByDriverId: Record<string, DriverAvailabilityStatus>;
  availabilityTableAvailable: boolean;
  drivers: ProfileRow[];
  profilesById: Map<string, ProfileRow>;
  onUpdated: () => Promise<void>;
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
  const [waBusy, setWaBusy] = useState(false);
  const [driverWaBusy, setDriverWaBusy] = useState(false);
  const [lastWaUrl, setLastWaUrl] = useState<string | null>(null);
  const [lastDriverWaUrl, setLastDriverWaUrl] = useState<string | null>(null);
  const [waColumnMissing, setWaColumnMissing] = useState(false);
  const [driverWaColumnMissing, setDriverWaColumnMissing] = useState(false);
  const [localWaWarning, setLocalWaWarning] = useState<string | null>(null);

  // Synchronous mutex to prevent duplicate requests from rapid double-clicks
  const actionLockRef = useRef(false);

  const isOrderConfirmed = isOrderConfirmedStatus(order);
  const isOrderFinished = order.status === 'completed' || order.status === 'cancelled';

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

  return (
    <Card className="p-5 sm:p-6">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#788278]">
            <span className="font-mono font-bold text-[#245C43]">
              {order.order_code}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                isOrderConfirmed
                  ? 'font-semibold text-[#245C43]'
                  : 'font-semibold text-[#8F5B00]'
              }
            >
              {ORDER_STATUS_LABELS[order.status]}
            </span>
            <span aria-hidden="true">·</span>
            <span
              className={
                order.shipping_confirmed
                  ? 'font-semibold text-[#245C43]'
                  : 'font-semibold text-[#8F5B00]'
              }
            >
              {order.shipping_confirmed ? 'Ongkir Final Terkonfirmasi' : 'Belum Dikonfirmasi'}
            </span>
          </div>
          <h3 className="mt-1 font-display text-base font-bold text-[#26352C]">
            {order.customer_name}
            <span className="ml-2 text-xs font-normal text-[#788278] tabular-nums">
              {order.customer_phone || 'No. WA belum diisi'}
            </span>
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
            {phoneValidation.valid ? (
              <span className="inline-flex items-center gap-1 font-medium text-[#245C43]">
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                WA Valid (+{phoneValidation.normalized})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-medium text-[#8F5B00]">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                {phoneValidation.message}
              </span>
            )}
          </div>
          <p className="mt-1.5 flex items-start gap-1.5 text-xs text-[#788278]">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5B8C68]" aria-hidden="true" />
            <span>{order.delivery_address}</span>
          </p>
        </div>

        <div className="text-left sm:text-right text-xs text-[#788278] shrink-0 space-y-1">
          <p className="tabular-nums">
            Dibuat: {new Date(order.created_at).toLocaleString('id-ID')}
          </p>
          <p className="font-semibold text-[#26352C]">
            {ROUTING_STATUS_LABELS[order.routing_status]}
          </p>
          {order.shipping_confirmed_at && (
            <p className="text-[11px] text-[#245C43] tabular-nums">
              Dikonfirmasi: {new Date(order.shipping_confirmed_at).toLocaleString('id-ID')}
              <br />
              Oleh: {resolveProfileLabel(order.shipping_confirmed_by, profilesById)}
            </p>
          )}
        </div>
      </div>

      {/* Warning banner when phone invalid or migration 007 missing */}
      {(localWaWarning || waColumnMissing) && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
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

      {/* Pickup Stops, Items & Calculation Breakdown */}
      <div className="mt-4 grid gap-5 lg:grid-cols-12">
        <div className="space-y-3 lg:col-span-6">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-semibold text-[#26352C]">
              <Store className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
              <span>Urutan Penjemputan ({order.total_umkm} UMKM)</span>
            </p>
            <ol className="mt-2 space-y-2">
              {order.order_stops.map((stop) => (
                <li
                  key={stop.id}
                  className="flex items-start gap-2.5 rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/60 p-2.5 text-xs"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#245C43] text-[11px] font-bold text-white tabular-nums">
                    {stop.pickup_order}
                  </span>
                  <div className="min-w-0">
                    <p className="font-semibold text-[#26352C]">
                      {stop.umkm_name_snapshot}
                    </p>
                    <p className="text-[#788278]">{stop.location_address_snapshot}</p>
                    <p className="mt-0.5 text-[11px] text-[#5B8C68]">
                      {stop.picked_up ? 'Sudah dijemput driver' : 'Belum dijemput'}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="rounded-xl border border-[#DCE5DC] bg-white p-3 text-xs">
            <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
              <Package className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
              <span>Daftar Produk ({order.order_items.length} item)</span>
            </p>
            {order.order_items.length === 0 ? (
              <p className="mt-1.5 text-[#788278]">
                Tidak ada rincian item menu — total produk mengikuti nilai subtotal tersimpan.
              </p>
            ) : (
              <ul className="mt-2 divide-y divide-[#DCE5DC]/70 tabular-nums">
                {order.order_items.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="text-[#26352C]">
                      {item.item_name_snapshot}{' '}
                      <span className="text-[#788278]">×{item.quantity}</span>
                    </span>
                    <span className="font-medium text-[#26352C]">
                      {formatRupiah(item.line_total)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-[#DCE5DC] bg-white p-3 text-xs text-[#788278]">
            <p className="font-semibold text-[#26352C]">Snapshot Tarif Saat Pesanan Dibuat</p>
            <p className="mt-1 tabular-nums">
              Dasar {formatRupiah(order.snapshot_base_fee)} ({formatDistanceKm(Number(order.snapshot_base_distance_km))}) · +{formatRupiah(order.snapshot_extra_fee_per_km)}/km · +{formatRupiah(order.snapshot_extra_umkm_fee)}/UMKM ekstra · Bagi hasil JEKIY {Number(order.snapshot_jekiy_share_percent)}% / Driver {Number(order.snapshot_driver_share_percent)}%
            </p>
          </div>
        </div>

        <div className="space-y-3 lg:col-span-6">
          <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-4 text-xs">
            <p className="font-semibold text-[#26352C]">Rincian Kalkulasi Ongkir</p>
            <dl className="mt-2.5 space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-3">
                <dt className="text-[#788278]">Jarak Rute Jalan</dt>
                <dd className="font-semibold text-[#26352C]">
                  {order.route_distance_km !== null
                    ? formatDistanceKm(Number(order.route_distance_km))
                    : 'Belum tersedia'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#788278]">Ongkir Dasar</dt>
                <dd>{formatRupiah(order.snapshot_base_fee)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#788278]">
                  Tambahan Jarak ({order.additional_km_billed ?? '—'} km)
                </dt>
                <dd>{formatRupiah(extraDistanceFee)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#788278]">Tambahan Kunjungan UMKM</dt>
                <dd>{formatRupiah(order.umkm_extra_fee)}</dd>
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
                <dt className="text-[#788278]">Total Produk</dt>
                <dd>{formatRupiah(order.product_subtotal)}</dd>
              </div>
              <div className="flex justify-between gap-3 font-bold text-[#26352C]">
                <dt>Total Pembayaran</dt>
                <dd>{formatRupiah(order.total_estimated_payment)}</dd>
              </div>
            </dl>
            {previewCalc.ok && (
              <p className="mt-2.5 rounded-lg border border-[#DCE5DC] bg-white px-2.5 py-1.5 text-[11px] text-[#5B8C68] tabular-nums">
                Pratinjau simpan: Ongkir {formatRupiah(previewCalc.breakdown.totalShippingFee)} · Total Bayar {formatRupiah(previewCalc.breakdown.totalEstimatedPayment)}
              </p>
            )}
          </div>

          {/* Separate WhatsApp Communication Status Box */}
          <div className="rounded-xl border border-[#DCE5DC] bg-white p-4 text-xs space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                <MessageCircle className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                <span>Status Komunikasi WhatsApp</span>
              </p>
              <span
                className={
                  effectiveWaStatus === 'sent_confirmed'
                    ? 'font-bold text-[#245C43]'
                    : effectiveWaStatus === 'whatsapp_opened'
                      ? 'font-bold text-[#8F5B00]'
                      : 'font-semibold text-[#788278]'
                }
              >
                {WHATSAPP_STATUS_LABELS[effectiveWaStatus]}
              </span>
            </div>

            <div className="space-y-1 text-[11px] text-[#788278] tabular-nums">
              <p>
                Jumlah pembukaan WhatsApp: <strong className="text-[#26352C]">{order.whatsapp_send_count ?? 0}×</strong>
              </p>
              {order.whatsapp_opened_at && (
                <p>Terakhir dibuka: {new Date(order.whatsapp_opened_at).toLocaleString('id-ID')}</p>
              )}
              {order.whatsapp_sent_confirmed_at && (
                <p className="text-[#245C43]">
                  Dikonfirmasi terkirim: {new Date(order.whatsapp_sent_confirmed_at).toLocaleString('id-ID')} oleh{' '}
                  {resolveProfileLabel(order.whatsapp_sent_confirmed_by, profilesById)}
                </p>
              )}
            </div>

            <p className="rounded-lg bg-[#F8F5EC] px-2.5 py-2 text-[11px] leading-relaxed text-[#788278]">
              Admin tetap harus menekan tombol <strong className="text-[#26352C]">Kirim</strong> secara manual di WhatsApp. Membuka tautan WhatsApp <strong className="text-[#26352C]">tidak dianggap terkirim</strong> sebelum dikonfirmasi Admin.
            </p>

            {isOrderConfirmed && (
              <div className="flex flex-wrap gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={waBusy || !phoneValidation.valid}
                  onClick={() => void handleResendWhatsApp()}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Kirim Ulang Konfirmasi WhatsApp</span>
                </Button>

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
              </div>
            )}

            {/* Activity History Timeline */}
            <div className="border-t border-[#DCE5DC] pt-2.5">
              <p className="text-[11px] font-semibold text-[#26352C]">
                Riwayat Aktivitas Komunikasi
              </p>
              {!commLogTableAvailable || waColumnMissing ? (
                <p className="mt-1 text-[11px] text-[#8F5B00]">
                  Riwayat komunikasi belum tersimpan permanen. Jalankan migration{' '}
                  <code className="font-mono font-semibold">007_order_whatsapp_confirmation.sql</code>{' '}
                  di Supabase SQL Editor.
                </p>
              ) : commLogs.length === 0 ? (
                <p className="mt-1 text-[11px] text-[#788278]">
                  Belum ada aktivitas komunikasi yang tercatat untuk pesanan ini.
                </p>
              ) : (
                <ul className="mt-1.5 max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                  {commLogs.map((log) => (
                    <li
                      key={log.id}
                      className="rounded-lg border border-[#DCE5DC]/80 bg-[#F8F5EC]/60 px-2.5 py-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-[#26352C]">
                          {COMM_EVENT_LABELS[log.event_type]}
                        </span>
                        <span className="text-[10px] text-[#788278] tabular-nums">
                          {new Date(log.created_at).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10px] text-[#788278]">
                        Oleh: {resolveProfileLabel(log.actor_id, profilesById)}
                        {log.recipient_phone ? ` · Tujuan: ${log.recipient_phone}` : ''}
                      </p>
                      {log.notes && (
                        <p className="mt-0.5 text-[10px] text-[#788278]">{log.notes}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Verification & Order Status Controls */}
      <div className="mt-5 grid gap-3 border-t border-[#DCE5DC] pt-4 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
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
          <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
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
          <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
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
          <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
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
          <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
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

      {/* Primary Verification & Confirmation Buttons */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-[#788278]">
          <ShieldCheck className="h-3.5 w-3.5 text-[#5B8C68]" aria-hidden="true" />
          Tombol hanya memperbarui pesanan ini (tidak membuat pesanan ganda).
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
            size="sm"
            disabled={saving || assigningDriver || waBusy}
            onClick={() => void handleConfirmShipping()}
          >
            <Truck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {saving
                ? 'Menyimpan Konfirmasi...'
                : isOrderConfirmed
                  ? 'Perbarui & Konfirmasi Ongkir Final'
                  : 'Konfirmasi Ongkir Final'}
            </span>
          </Button>
        </div>
      </div>

      {/* Driver Assignment Section — shown ONLY AFTER order is confirmed */}
      {isOrderConfirmed && (
        <div className="mt-5 space-y-4 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/50 p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="grid flex-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#26352C]">
                  <UserCheck className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                  <span>Penugasan Driver</span>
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
                <label className="mb-1.5 block text-xs font-semibold text-[#26352C]">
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

            <Button
              type="button"
              size="sm"
              disabled={assigningDriver || saving || driverWaBusy || isOrderFinished}
              onClick={() => void handleAssignDriver()}
              className="shrink-0"
            >
              <Truck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {assigningDriver
                  ? 'Menugaskan...'
                  : order.driver_id
                    ? 'Ganti / Perbarui Driver'
                    : 'Tugaskan Driver'}
              </span>
            </Button>
          </div>

          {!availabilityTableAvailable && (
            <p className="text-[11px] text-[#8F5B00]">
              Catatan: tabel ketersediaan driver belum aktif. Jalankan migration{' '}
              <code className="font-mono font-semibold">
                008_driver_assignment_and_tracking.sql
              </code>{' '}
              di Supabase SQL Editor untuk mengaktifkan filter ketersediaan otomatis, anti-duplikasi penugasan aktif, dan notifikasi in-app driver.
            </p>
          )}

          {order.driver_id && (
            <div className="space-y-3 rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-xs">
              <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <p className="text-[#245C43]">
                    Driver aktif:{' '}
                    <strong>{resolveProfileLabel(order.driver_id, profilesById)}</strong>
                  </p>
                  <p className="text-[11px] text-[#788278] tabular-nums">
                    {order.driver_assigned_at
                      ? `Ditugaskan: ${new Date(order.driver_assigned_at).toLocaleString('id-ID')}`
                      : 'Waktu penugasan menunggu migration 008.'}
                    {order.driver_accepted_at
                      ? ` · Diterima driver: ${new Date(order.driver_accepted_at).toLocaleString('id-ID')}`
                      : ''}
                  </p>
                </div>
                <span
                  className={
                    effectiveDriverWaStatus === 'sent_confirmed'
                      ? 'text-[11px] font-bold text-[#245C43]'
                      : effectiveDriverWaStatus === 'whatsapp_opened'
                        ? 'text-[11px] font-bold text-[#8F5B00]'
                        : 'text-[11px] font-semibold text-[#788278]'
                  }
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

              <p className="text-[11px] leading-relaxed text-[#788278]">
                Membuka WhatsApp tidak otomatis menandai pesan terkirim — Admin tetap harus menekan <strong className="text-[#26352C]">Kirim</strong> secara manual di WhatsApp lalu menandai konfirmasi terkirim.
                {(order.driver_wa_send_count ?? 0) > 0
                  ? ` (Dibuka ${order.driver_wa_send_count}×${order.driver_wa_opened_at ? `, terakhir ${new Date(order.driver_wa_opened_at).toLocaleString('id-ID')}` : ''})`
                  : ''}
                {driverWaColumnMissing && ' — Jalankan migration 008 untuk penyimpanan permanen.'}
              </p>
            </div>
          )}

          {/* Assignment Change History */}
          {assignmentsTableAvailable && (
            <div className="rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-xs">
              <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                <Clock className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                <span>Riwayat Penugasan Driver</span>
              </p>
              {assignments.length === 0 ? (
                <p className="mt-1.5 text-[11px] text-[#788278]">
                  Belum ada riwayat penugasan driver yang tercatat.
                </p>
              ) : (
                <ul className="mt-2 max-h-40 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                  {assignments.map((row) => (
                    <li
                      key={row.id}
                      className="rounded-lg border border-[#DCE5DC]/80 bg-[#F8F5EC]/60 px-2.5 py-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-[#26352C]">
                          {resolveProfileLabel(row.driver_id, profilesById)}{' '}
                          <span className={row.is_active ? 'text-[#245C43]' : 'text-[#788278]'}>
                            ({row.is_active ? 'Aktif' : 'Diganti / Selesai'})
                          </span>
                        </span>
                        <span className="text-[10px] text-[#788278] tabular-nums">
                          {new Date(row.assigned_at).toLocaleString('id-ID')}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[10px] text-[#788278]">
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
          )}
        </div>
      )}

      {/* Unified Order Activity Timeline */}
      <div className="mt-4 rounded-xl border border-[#DCE5DC] bg-white p-4 text-xs">
        <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
          <History className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
          <span>Riwayat Aktivitas Pesanan</span>
        </p>
        {!activityLogsTableAvailable ? (
          <p className="mt-1.5 text-[11px] text-[#8F5B00]">
            Riwayat aktivitas terpadu belum tersedia. Jalankan migration{' '}
            <code className="font-mono font-semibold">
              008_driver_assignment_and_tracking.sql
            </code>{' '}
            di Supabase SQL Editor.
          </p>
        ) : activityLogs.length === 0 ? (
          <p className="mt-1.5 text-[11px] text-[#788278]">
            Belum ada aktivitas pesanan yang tercatat.
          </p>
        ) : (
          <ul className="mt-2 max-h-48 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
            {activityLogs.map((log) => (
              <li
                key={log.id}
                className="rounded-lg border border-[#DCE5DC]/80 bg-[#F8F5EC]/60 px-2.5 py-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold text-[#26352C]">
                    {ORDER_ACTIVITY_LABELS[log.activity_type]}
                  </span>
                  <span className="text-[10px] text-[#788278] tabular-nums">
                    {new Date(log.created_at).toLocaleString('id-ID')}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-[#788278]">
                  Oleh: {resolveProfileLabel(log.actor_id, profilesById)}
                  {log.notes ? ` · ${log.notes}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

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

  const commLogTableAvailable = communicationLogsResult?.tableAvailable ?? false;
  const assignmentsTableAvailable = orderAssignmentsResult?.tableAvailable ?? false;
  const activityLogsTableAvailable = orderActivityLogsResult?.tableAvailable ?? false;
  const availabilityTableAvailable = driverAvailabilityResult?.tableAvailable ?? false;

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

  if (!ordersResult || !ordersResult.tableAvailable) {
    return (
      <Card className="p-6">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#8F5B00]" aria-hidden="true" />
          <div className="space-y-1.5 text-sm">
            <h2 className="font-display font-bold text-[#26352C]">
              Tabel Pesanan &amp; Ongkir Belum Tersedia
            </h2>
            <p className="text-xs leading-relaxed text-[#788278]">
              Jalankan migration{' '}
              <code className="font-mono text-[#26352C]">
                supabase/migrations/005_fix_profiles_grants_and_rls.sql
              </code>{' '}
              terlebih dahulu, lalu{' '}
              <code className="font-mono text-[#26352C]">
                supabase/migrations/006_shipping_and_orders.sql
              </code>{' '}
              dan{' '}
              <code className="font-mono text-[#26352C]">
                supabase/migrations/007_order_whatsapp_confirmation.sql
              </code>{' '}
              di Supabase SQL Editor untuk mengaktifkan penyimpanan pesanan, snapshot tarif, status komunikasi WhatsApp, dan penugasan driver.
            </p>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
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
            di Supabase SQL Editor. Konfirmasi ongkir final dan tautan WhatsApp tetap berjalan normal.
          </span>
        </div>
      )}

      {ordersResult.orders.length === 0 ? (
        <Card className="p-8 text-center">
          <p className="text-sm font-semibold text-[#26352C]">
            Belum ada pesanan yang tersimpan
          </p>
          <p className="mt-1 text-xs text-[#788278]">
            Draf pesanan yang dikirim pembeli dari halaman Hitung Ongkir &amp; Pesan akan tampil di sini untuk verifikasi jarak, konfirmasi ongkir final, pengiriman konfirmasi WhatsApp, dan penugasan driver.
          </p>
        </Card>
      ) : (
        ordersResult.orders.map((order) => (
          <OrderEditorCard
            key={order.id}
            order={order}
            commLogs={communicationLogsResult?.logsByOrderId[order.id] ?? []}
            commLogTableAvailable={commLogTableAvailable}
            assignments={orderAssignmentsResult?.assignmentsByOrderId[order.id] ?? []}
            assignmentsTableAvailable={assignmentsTableAvailable}
            activityLogs={orderActivityLogsResult?.logsByOrderId[order.id] ?? []}
            activityLogsTableAvailable={activityLogsTableAvailable}
            availabilityByDriverId={availabilityByDriverId}
            availabilityTableAvailable={availabilityTableAvailable}
            drivers={drivers}
            profilesById={profilesById}
            onUpdated={onUpdated}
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
    </div>
  );
}
