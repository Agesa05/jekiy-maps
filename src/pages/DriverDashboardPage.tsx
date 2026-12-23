import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  Bell,
  Bike,
  CheckCheck,
  CheckCircle2,
  Clock,
  Crosshair,
  ExternalLink,
  Eye,
  FileText,
  Info,
  Loader2,
  Lock,
  MapPin,
  Package,
  Phone,
  RefreshCw,
  ShieldCheck,
  Store,
  ThumbsDown,
  ThumbsUp,
  Upload,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  DP_STATUS_LABELS,
  ISSUE_CATEGORY_LABELS,
  PRODUCT_AVAILABILITY_LABELS,
  calculateDpBreakdown,
  canDriverPurchaseProducts,
  getAuthoritativeProductSubtotal,
} from '@/src/lib/dp';
import {
  DRIVER_AVAILABILITY_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  getStatusBadgeClass,
} from '@/src/lib/orderStatus';
import {
  buildExternalNavigationUrl,
  buildOsmViewUrl,
  validateJastipAssetFile,
} from '@/src/lib/serviceArea';
import {
  ADDRESS_VERIFICATION_STATUS_LABELS,
  getRegularPurchaseLockReason,
  isRegularAddressVerified,
  isRegularOrderM14Managed,
  isRegularShippingReady,
} from '@/src/lib/regularAddressVerification';
import { formatDistanceKm } from '@/src/lib/shipping';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  driverSubmitJastipQuote,
  driverUploadJastipReceiptAndAttach,
  getJastipAssetSignedUrl,
  type DriverJastipQuoteItemInput,
} from '@/src/services/jastipService';
import {
  driverAdvanceOrderStep,
  driverConfirmProductsAvailability,
  driverReportOrderIssue,
  driverReportRegularAddressException,
  expireStaleDriverOffer,
  fetchAssignedOrdersForDriver,
  fetchDriverAvailability,
  fetchDriverNotifications,
  markAllDriverNotificationsRead,
  markDriverNotificationRead,
  respondToDriverOffer,
  toggleOrderStopPickedUp,
  updateDriverAvailability,
  updateDriverLocationAndAvailability,
  verifyRegularOrderAddressViaBackend,
  type DriverGpsEvidenceInput,
  type DriverNotificationsQueryResult,
  type OrdersQueryResult,
} from '@/src/services/shippingService';
import type {
  DriverAvailabilityRow,
  DriverAvailabilityStatus,
  IssueCategory,
  JastipItemAvailabilityStatus,
  OrderType,
  OrderWithDetails,
  SettlementStatus,
} from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

const SETTLEMENT_LABELS: Record<SettlementStatus, string> = {
  pending: 'Menunggu Settlement',
  settled: 'Sudah Dibayarkan',
};

const AVAILABILITY_OPTIONS: DriverAvailabilityStatus[] = [
  'available',
  'busy',
  'offline',
];

const DRIVER_ISSUE_CATEGORIES: Array<{
  value: Exclude<IssueCategory, 'no_driver' | 'driver_rejected_timeout'>;
  label: string;
}> = [
  { value: 'product_unavailable', label: 'Produk tidak tersedia / stok habis' },
  { value: 'dp_payment_issue', label: 'Kendala pembayaran DP' },
  { value: 'address_issue', label: 'Alamat / lokasi pembeli bermasalah' },
  { value: 'other', label: 'Kendala operasional lainnya' },
];

const JASTIP_ITEM_AVAILABILITY_LABELS: Record<JastipItemAvailabilityStatus, string> = {
  pending: 'Belum dicek',
  available: 'Tersedia',
  partial: 'Sebagian',
  unavailable: 'Tidak tersedia',
};

interface QuoteItemDraft {
  availability_status: Exclude<JastipItemAvailabilityStatus, 'pending'>;
  found_quantity: string;
  actual_unit_price: string;
  driver_item_note: string;
}

function formatRupiah(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  return `Rp${Math.round(Number(amount)).toLocaleString('id-ID')}`;
}

function formatShortTime(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return new Date(iso).toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getSecondsRemaining(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null;
  const diff = Math.ceil((new Date(iso).getTime() - nowMs) / 1000);
  return Math.max(0, diff);
}

export function DriverDashboardPage() {
  const { profile, user } = useAuth();

  const [ordersResult, setOrdersResult] = useState<OrdersQueryResult | null>(null);
  const [notifResult, setNotifResult] = useState<DriverNotificationsQueryResult | null>(
    null
  );
  const [myAvailabilityRow, setMyAvailabilityRow] = useState<DriverAvailabilityRow | null>(null);
  const [availability, setAvailability] = useState<DriverAvailabilityStatus>('available');
  const [availabilityTableAvailable, setAvailabilityTableAvailable] = useState(true);
  const [savingAvailability, setSavingAvailability] = useState(false);
  const [updatingGps, setUpdatingGps] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Live countdown ticker for incoming offers
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Offer rejection input state
  const [rejectingOrderId, setRejectingOrderId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Unavailable products note state
  const [unavailableOrderId, setUnavailableOrderId] = useState<string | null>(null);
  const [unavailableReason, setUnavailableReason] = useState('');

  // General issue report modal/panel state
  const [issueOrderId, setIssueOrderId] = useState<string | null>(null);
  const [issueCategory, setIssueCategory] = useState<
    Exclude<IssueCategory, 'no_driver' | 'driver_rejected_timeout'>
  >('product_unavailable');
  const [issueDescription, setIssueDescription] = useState('');

  // Service filter tab for driver tasks
  const [serviceFilter, setServiceFilter] = useState<'all' | OrderType>('all');

  // Jastip actual quote form state
  const [quoteOrderId, setQuoteOrderId] = useState<string | null>(null);
  const [quoteDrafts, setQuoteDrafts] = useState<Record<string, QuoteItemDraft>>({});
  const [quoteNote, setQuoteNote] = useState('');
  const [submittingQuote, setSubmittingQuote] = useState(false);

  // Jastip receipt upload & attachment preview modal
  const [uploadingReceiptOrderId, setUploadingReceiptOrderId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewMime, setPreviewMime] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Migration 014: Regular-order address & service-area verification form state
  const [verifyingAddrOrderId, setVerifyingAddrOrderId] = useState<string | null>(null);
  const [addrNote, setAddrNote] = useState('');
  const [addrLatInput, setAddrLatInput] = useState('');
  const [addrLngInput, setAddrLngInput] = useState('');
  const [verifyingAddrBusy, setVerifyingAddrBusy] = useState(false);

  // Track expired offers already sent to expire_stale_driver_offer so we don't spam RPC every second
  const expiringOfferKeysRef = useRef<Set<string>>(new Set());

  const loadDriverData = useCallback(async (options?: { silent?: boolean }) => {
    const isSilent = Boolean(options?.silent);
    if (!user?.id) {
      setOrdersResult(null);
      setNotifResult(null);
      setLoading(false);
      return;
    }
    if (!isSilent) {
      setLoading(true);
      setError(null);
    }
    try {
      const [ordersRes, notifRes, availRes] = await Promise.all([
        fetchAssignedOrdersForDriver(user.id),
        fetchDriverNotifications(user.id),
        fetchDriverAvailability(),
      ]);
      setOrdersResult(ordersRes);
      setNotifResult(notifRes);
      setAvailabilityTableAvailable(availRes.tableAvailable);
      const myAvail = availRes.availabilityByDriverId[user.id] ?? null;
      setMyAvailabilityRow(myAvail);
      if (myAvail) {
        setAvailability(myAvail.availability_status);
      }
    } catch (err) {
      if (!isSilent) {
        setError(
          err instanceof Error
            ? err.message
            : 'Gagal memuat daftar tugas pengantaran.'
        );
      }
    } finally {
      if (!isSilent) {
        setLoading(false);
      }
    }
  }, [user?.id]);

  useEffect(() => {
    void loadDriverData();
  }, [loadDriverData]);

  // Countdown tick when any incoming offer exists
  useEffect(() => {
    const hasOffer = (ordersResult?.orders ?? []).some(
      (o) => o.status === 'awaiting_driver_acceptance' && o.dispatch_offer_expires_at
    );
    if (!hasOffer) return;

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ordersResult?.orders]);

  // Auto-expire offers whose timer hit 0 (guarded per order+expiry timestamp)
  useEffect(() => {
    const activeKeys = new Set<string>();
    const expiredOffers: Array<{ orderId: string; key: string }> = [];

    for (const o of ordersResult?.orders ?? []) {
      if (o.status !== 'awaiting_driver_acceptance' || !o.dispatch_offer_expires_at) {
        continue;
      }
      const key = `${o.id}:${o.dispatch_offer_expires_at}`;
      activeKeys.add(key);
      if (
        new Date(o.dispatch_offer_expires_at).getTime() <= nowMs &&
        !expiringOfferKeysRef.current.has(key)
      ) {
        expiringOfferKeysRef.current.add(key);
        expiredOffers.push({ orderId: o.id, key });
      }
    }

    // Prune keys that are no longer active
    for (const existingKey of Array.from(expiringOfferKeysRef.current)) {
      if (!activeKeys.has(existingKey)) {
        expiringOfferKeysRef.current.delete(existingKey);
      }
    }

    if (expiredOffers.length === 0) return;

    void (async () => {
      const results = await Promise.all(
        expiredOffers.map((item) => expireStaleDriverOffer(item.orderId))
      );
      if (results.some(Boolean)) {
        await loadDriverData({ silent: true });
      } else {
        // Allow retry after a cooldown if RPC failed transiently
        window.setTimeout(() => {
          for (const item of expiredOffers) {
            expiringOfferKeysRef.current.delete(item.key);
          }
        }, 10000);
      }
    })();
  }, [nowMs, ordersResult?.orders, loadDriverData]);

  // Real-time updates for assigned/offered orders, assignment changes, and notifications
  useEffect(() => {
    if (!supabase || !user?.id) return;
    let debounceTimer: number | undefined;
    const scheduleRefresh = () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void loadDriverData({ silent: true });
      }, 200);
    };

    const channel = supabase
      .channel(`driver-live-${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'orders',
          filter: `driver_id=eq.${user.id}`,
        },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'order_assignments',
          filter: `driver_id=eq.${user.id}`,
        },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'driver_notifications',
          filter: `driver_id=eq.${user.id}`,
        },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'custom_jastip_items',
        },
        scheduleRefresh
      )
      .subscribe();

    return () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      void supabase?.removeChannel(channel);
    };
  }, [user?.id, loadDriverData]);

  const handleUpdateGps = async () => {
    if (updatingGps || !user?.id) return;
    setError(null);
    setFeedback(null);

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError('Browser Anda tidak mendukung deteksi lokasi GPS.');
      return;
    }

    setUpdatingGps(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lng = Number(pos.coords.longitude.toFixed(6));
          const res = await updateDriverLocationAndAvailability(availability, lat, lng);
          if (!res.migration011Available) {
            setError(
              'Fitur lokasi GPS driver belum aktif di database. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
            );
            return;
          }
          if (res.row) setMyAvailabilityRow(res.row);
          setFeedback(
            `Lokasi GPS Anda diperbarui (${lat}, ${lng}). Sistem otomatis memprioritaskan Anda untuk pesanan UMKM terdekat.`
          );
        } catch (err) {
          setError(
            err instanceof Error ? err.message : 'Gagal memperbarui lokasi GPS.'
          );
        } finally {
          setUpdatingGps(false);
        }
      },
      () => {
        setUpdatingGps(false);
        setError('Izin lokasi perangkat tidak diberikan. Aktifkan izin lokasi di browser Anda.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleAvailabilityChange = async (nextStatus: DriverAvailabilityStatus) => {
    if (!user?.id || savingAvailability) return;
    setSavingAvailability(true);
    setError(null);
    setFeedback(null);
    try {
      const rpcRes = await updateDriverLocationAndAvailability(nextStatus);
      if (rpcRes.migration011Available && rpcRes.row) {
        setMyAvailabilityRow(rpcRes.row);
        setAvailability(rpcRes.row.availability_status);
        setFeedback(
          `Status ketersediaan Anda diperbarui menjadi "${DRIVER_AVAILABILITY_LABELS[nextStatus]}".`
        );
        return;
      }

      const fallbackRes = await updateDriverAvailability(user.id, nextStatus);
      if (!fallbackRes.tableAvailable) {
        setAvailabilityTableAvailable(false);
        setError(
          'Tabel status ketersediaan driver belum tersedia. Jalankan migration 008_driver_assignment_and_tracking.sql di Supabase SQL Editor.'
        );
        return;
      }
      setAvailability(nextStatus);
      setFeedback(
        `Status ketersediaan Anda diperbarui menjadi "${DRIVER_AVAILABILITY_LABELS[nextStatus]}".`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memperbarui status ketersediaan.'
      );
    } finally {
      setSavingAvailability(false);
    }
  };

  const handleRespondOffer = async (
    order: OrderWithDetails,
    decision: 'accept' | 'reject'
  ) => {
    setBusyId(order.id);
    setError(null);
    setFeedback(null);
    try {
      await respondToDriverOffer(
        order.id,
        decision,
        decision === 'reject' ? rejectReason : undefined
      );
      setRejectingOrderId(null);
      setRejectReason('');
      setFeedback(
        decision === 'accept'
          ? `Tugas ${order.order_code} berhasil diterima! Silakan menuju lokasi UMKM.`
          : `Penawaran ${order.order_code} ditolak. Sistem otomatis mencari driver terdekat berikutnya.`
      );
      await loadDriverData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal merespons penawaran tugas.');
      await loadDriverData();
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkNotificationRead = async (notifId: string) => {
    setBusyId(notifId);
    setError(null);
    try {
      await markDriverNotificationRead(notifId);
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal menandai notifikasi dibaca.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkAllRead = async () => {
    if (!user?.id) return;
    setBusyId('all-notif');
    setError(null);
    try {
      await markAllDriverNotificationsRead(user.id);
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal menandai semua notifikasi dibaca.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleStop = async (stopId: string, nextValue: boolean) => {
    setBusyId(stopId);
    setError(null);
    setFeedback(null);
    try {
      await toggleOrderStopPickedUp(stopId, nextValue);
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memperbarui status penjemputan UMKM.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleAdvanceStep = async (
    order: OrderWithDetails,
    nextStatus:
      | 'heading_to_umkm'
      | 'checking_availability'
      | 'purchasing'
      | 'picked_up'
      | 'delivering'
      | 'completed',
    label: string
  ) => {
    setBusyId(order.id);
    setError(null);
    setFeedback(null);
    try {
      await driverAdvanceOrderStep(order.id, nextStatus);
      setFeedback(`Pesanan ${order.order_code}: "${label}" berhasil diperbarui.`);
      await loadDriverData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui tahap pesanan.');
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmAvailability = async (
    order: OrderWithDetails,
    available: boolean
  ) => {
    setBusyId(order.id);
    setError(null);
    setFeedback(null);
    try {
      const updated = await driverConfirmProductsAvailability(
        order.id,
        available,
        available ? undefined : unavailableReason
      );
      setUnavailableOrderId(null);
      setUnavailableReason('');
      if (!available) {
        setFeedback(`Produk tidak tersedia pada ${order.order_code} telah dilaporkan ke Admin.`);
      } else if (isRegularOrderM14Managed(updated)) {
        if (updated.status === 'awaiting_price_confirmation') {
          setFeedback(
            `Produk ${order.order_code} tersedia & alamat terverifikasi! Menunggu pembeli menyetujui harga produk dan ongkir final.`
          );
        } else if (updated.status === 'awaiting_area_approval') {
          setFeedback(
            `Produk ${order.order_code} tersedia, namun alamat/area layanan masih menunggu tinjauan Admin.`
          );
        } else if (!isRegularAddressVerified(updated)) {
          setFeedback(
            `Produk ${order.order_code} tersedia. Lanjutkan verifikasi alamat tujuan terlebih dahulu sebelum meminta persetujuan pembeli/DP.`
          );
        } else if (!isRegularShippingReady(updated)) {
          setFeedback(
            `Produk ${order.order_code} tersedia, namun ongkir final belum terhitung (routing gagal). Admin akan memeriksa jarak rute.`
          );
        } else {
          setFeedback(`Ketersediaan produk ${order.order_code} berhasil disimpan.`);
        }
      } else {
        setFeedback(
          order.dp_required
            ? `Produk ${order.order_code} tersedia. Menunggu pembeli membayar DP 70% dan verifikasi Admin sebelum membeli.`
            : `Produk ${order.order_code} tersedia (tanpa DP). Silakan lanjutkan pembelian.`
        );
      }
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memperbarui ketersediaan produk.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenAddressVerification = (order: OrderWithDetails) => {
    setVerifyingAddrOrderId(order.id);
    setAddrNote(order.address_verification_note ?? '');
    const initialLat = order.address_verified_latitude ?? null;
    const initialLng = order.address_verified_longitude ?? null;
    setAddrLatInput(initialLat !== null ? String(initialLat) : '');
    setAddrLngInput(initialLng !== null ? String(initialLng) : '');
    setError(null);
    setFeedback(null);
  };

  const captureDriverGpsEvidence = async (): Promise<DriverGpsEvidenceInput> => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      return {
        driverGpsLatitude: null,
        driverGpsLongitude: null,
        driverGpsAccuracyMeters: null,
        driverGpsTimestampMs: null,
      };
    }

    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            driverGpsLatitude: pos.coords.latitude,
            driverGpsLongitude: pos.coords.longitude,
            driverGpsAccuracyMeters: Number.isFinite(pos.coords.accuracy)
              ? pos.coords.accuracy
              : null,
            driverGpsTimestampMs: Number.isFinite(pos.timestamp)
              ? pos.timestamp
              : Date.now(),
          });
        },
        () => {
          // Do not fabricate coordinates if GPS is denied/unavailable;
          // backend will escalate to needs_confirmation for Admin / buyer review.
          resolve({
            driverGpsLatitude: null,
            driverGpsLongitude: null,
            driverGpsAccuracyMeters: null,
            driverGpsTimestampMs: null,
          });
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
      );
    });
  };

  const handleVerifyRegularAddress = async (
    order: OrderWithDetails,
    outcome: 'in_area' | 'out_of_area' | 'address_not_found'
  ) => {
    if (
      (outcome === 'out_of_area' || outcome === 'address_not_found') &&
      !addrNote.trim()
    ) {
      setError(
        'Catatan wajib diisi saat melaporkan alamat di luar area atau alamat tidak ditemukan.'
      );
      return;
    }

    const latRaw = addrLatInput.trim();
    const lngRaw = addrLngInput.trim();
    let reportedLat: number | null = null;
    let reportedLng: number | null = null;

    if (latRaw !== '' || lngRaw !== '') {
      const parsedLat = Number(latRaw);
      const parsedLng = Number(lngRaw);
      if (
        !Number.isFinite(parsedLat) ||
        !Number.isFinite(parsedLng) ||
        parsedLat < -90 ||
        parsedLat > 90 ||
        parsedLng < -180 ||
        parsedLng > 180
      ) {
        setError('Koordinat lintang/bujur tidak valid. Pastikan format desimal benar.');
        return;
      }
      reportedLat = parsedLat;
      reportedLng = parsedLng;
    }

    if (outcome === 'in_area' && (reportedLat === null || reportedLng === null)) {
      setError(
        'Isi koordinat hasil pemeriksaan aktual terlebih dahulu (tidak boleh menggunakan pin awal pembeli secara otomatis).'
      );
      return;
    }

    setVerifyingAddrBusy(true);
    setError(null);
    setFeedback(null);

    try {
      const gpsEvidence = await captureDriverGpsEvidence();

      let updated: OrderWithDetails;
      let backendMessage: string | undefined;

      if (outcome === 'in_area') {
        const res = await verifyRegularOrderAddressViaBackend({
          orderId: order.id,
          note: addrNote.trim() || undefined,
          reportedLatitude: reportedLat,
          reportedLongitude: reportedLng,
          ...gpsEvidence,
        });
        updated = res.order;
        backendMessage = res.verification.message;
      } else {
        updated = await driverReportRegularAddressException({
          orderId: order.id,
          outcome,
          note: addrNote.trim(),
          reportedLatitude: reportedLat,
          reportedLongitude: reportedLng,
          ...gpsEvidence,
        });
      }

      setVerifyingAddrOrderId(null);
      setAddrNote('');

      if (updated.address_verification_status === 'needs_confirmation') {
        setFeedback(
          backendMessage ||
            `Verifikasi ${order.order_code} tidak dapat dipastikan otomatis (misalnya GPS perangkat tidak aktif/jauh atau koordinat berbeda dari pin pembeli). Pesanan diteruskan ke konfirmasi pembeli / Admin.`
        );
      } else if (updated.address_verification_status === 'out_of_area') {
        setFeedback(
          outcome === 'in_area'
            ? `Backend menolak klaim "Dalam Area" pada ${order.order_code} karena koordinat berada di luar area layanan aktif. Pesanan otomatis diteruskan ke Admin.`
            : `Pesanan ${order.order_code} dilaporkan di luar area layanan. Pembelian dihentikan & diteruskan ke Admin.`
        );
      } else if (updated.address_verification_status === 'address_not_found') {
        setFeedback(
          `Alamat ${order.order_code} dilaporkan tidak ditemukan. Pembelian dihentikan & diteruskan ke Admin.`
        );
      } else if (updated.routing_status !== 'calculated') {
        setFeedback(
          `Alamat ${order.order_code} terverifikasi dalam area, namun perhitungan jarak rute OSRM backend gagal/belum valid. Ongkir dikosongkan dan Admin telah diberitahu.`
        );
      } else if (updated.status === 'awaiting_price_confirmation') {
        setFeedback(
          `Alamat & ongkir backend ${order.order_code} (${formatDistanceKm(Number(updated.route_distance_km))}) terverifikasi! Menunggu persetujuan pembeli sebelum DP/pembelian.`
        );
      } else {
        setFeedback(
          `Alamat ${order.order_code} terverifikasi backend dalam area (jarak ${formatDistanceKm(Number(updated.route_distance_km))}). Lanjutkan cek ketersediaan produk di UMKM.`
        );
      }
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan hasil verifikasi alamat tujuan.'
      );
    } finally {
      setVerifyingAddrBusy(false);
    }
  };

  const handleReportIssue = async (order: OrderWithDetails) => {
    setBusyId(order.id);
    setError(null);
    setFeedback(null);
    try {
      await driverReportOrderIssue(order.id, issueCategory, issueDescription);
      setIssueOrderId(null);
      setIssueDescription('');
      setFeedback(`Kendala pada pesanan ${order.order_code} berhasil dilaporkan ke Admin.`);
      await loadDriverData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal melaporkan kendala pesanan.');
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenQuoteForm = (order: OrderWithDetails) => {
    const drafts: Record<string, QuoteItemDraft> = {};
    for (const item of order.custom_jastip_items ?? []) {
      const initialAvail: Exclude<JastipItemAvailabilityStatus, 'pending'> =
        item.availability_status === 'pending' ? 'available' : item.availability_status;
      drafts[item.id] = {
        availability_status: initialAvail,
        found_quantity: String(
          item.availability_status === 'unavailable'
            ? 0
            : item.found_quantity > 0
              ? item.found_quantity
              : item.quantity
        ),
        actual_unit_price:
          item.actual_unit_price !== null && item.actual_unit_price !== undefined
            ? String(item.actual_unit_price)
            : '',
        driver_item_note: item.driver_item_note ?? '',
      };
    }
    setQuoteDrafts(drafts);
    setQuoteNote('');
    setQuoteOrderId(order.id);
    setError(null);
    setFeedback(null);
  };

  const handleSubmitJastipQuote = async (order: OrderWithDetails) => {
    const items = order.custom_jastip_items ?? [];
    if (items.length === 0) {
      setError('Tidak ada daftar barang titipan pada pesanan ini.');
      return;
    }

    const payload: DriverJastipQuoteItemInput[] = [];
    let previewSubtotal = 0;

    for (const item of items) {
      const draft = quoteDrafts[item.id];
      if (!draft) {
        setError(`Data pemeriksaan untuk "${item.item_name}" belum lengkap.`);
        return;
      }
      const status = draft.availability_status;
      const foundQty =
        status === 'unavailable' ? 0 : Math.floor(Number(draft.found_quantity));
      if (status !== 'unavailable' && (!Number.isFinite(foundQty) || foundQty < 1)) {
        setError(`Jumlah ditemukan untuk "${item.item_name}" minimal 1.`);
        return;
      }
      const unitPrice =
        status === 'unavailable' ? null : Math.round(Number(draft.actual_unit_price));
      if (
        status !== 'unavailable' &&
        (draft.actual_unit_price.trim() === '' ||
          unitPrice === null ||
          !Number.isFinite(unitPrice) ||
          unitPrice < 0)
      ) {
        setError(`Isi harga satuan aktual yang valid untuk "${item.item_name}".`);
        return;
      }
      if (status !== 'unavailable' && unitPrice !== null) {
        previewSubtotal += foundQty * unitPrice;
      }
      payload.push({
        id: item.id,
        availability_status: status,
        found_quantity: foundQty,
        actual_unit_price: unitPrice,
        driver_item_note: draft.driver_item_note.trim() || null,
      });
    }

    setSubmittingQuote(true);
    setError(null);
    setFeedback(null);
    try {
      await driverSubmitJastipQuote(order.id, payload, quoteNote);
      setQuoteOrderId(null);
      setQuoteNote('');
      const dpPreview = calculateDpBreakdown(previewSubtotal, order.total_shipping_fee);
      setFeedback(
        previewSubtotal === 0
          ? `Laporan barang tidak tersedia untuk ${order.order_code} telah dikirim.`
          : `Harga aktual ${order.order_code} (${formatRupiah(previewSubtotal)}) dikirim! Menunggu persetujuan pembeli${dpPreview.dpRequired ? ` (DP 70%: ${formatRupiah(dpPreview.dpAmount)})` : ' (tanpa DP)'}.`
      );
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal mengirim konfirmasi harga aktual.'
      );
    } finally {
      setSubmittingQuote(false);
    }
  };

  const handleUploadReceipt = async (order: OrderWithDetails, file: File | null) => {
    if (!file || !user?.id) return;
    const fErr = validateJastipAssetFile(file);
    if (fErr) {
      setError(fErr);
      return;
    }
    setUploadingReceiptOrderId(order.id);
    setError(null);
    setFeedback(null);
    try {
      await driverUploadJastipReceiptAndAttach(order.id, user.id, file);
      setFeedback(`Bukti belanja untuk ${order.order_code} berhasil diunggah.`);
      await loadDriverData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunggah bukti belanja.');
    } finally {
      setUploadingReceiptOrderId(null);
    }
  };

  const handlePreviewJastipAsset = async (
    storagePath: string,
    title: string,
    mime: string | null | undefined,
  ) => {
    setLoadingPreview(true);
    setError(null);
    try {
      const url = await getJastipAssetSignedUrl(storagePath);
      setPreviewTitle(title);
      setPreviewMime(mime ?? null);
      setPreviewUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuka lampiran.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const orders = ordersResult?.orders ?? [];
  const incomingOffers = orders.filter((o) => o.status === 'awaiting_driver_acceptance');
  const activeAndPastOrdersAll = orders.filter(
    (o) => o.status !== 'awaiting_driver_acceptance'
  );
  const activeAndPastOrders = activeAndPastOrdersAll.filter((o) => {
    if (serviceFilter === 'all') return true;
    return (o.order_type ?? 'regular') === serviceFilter;
  });
  const notifications = notifResult?.notifications ?? [];
  const unreadCount = notifResult?.unreadCount ?? 0;
  const totalCompletedEarnings = orders
    .filter((o) => o.status === 'completed' && o.driver_share !== null)
    .reduce((sum, o) => sum + Number(o.driver_share ?? 0), 0);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#245C43] text-white">
            <Bike className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <p className="text-xs font-semibold text-[#5B8C68]">
              Portal Mitra Driver · Area Layanan JEKIY
            </p>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
              Dashboard Driver JEKIY
            </h1>
            <p className="mt-1 text-sm text-[#788278]">
              Halo, <strong className="text-[#26352C]">{profile?.full_name ?? user?.email}</strong>. Terima penawaran tugas otomatis, cek ketersediaan produk UMKM, dan selesaikan pengantaran.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <Link to="/driver/setoran">
              <Wallet className="h-4 w-4" aria-hidden="true" />
              <span>Setoran Komisi</span>
            </Link>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadDriverData()}
            disabled={loading}
          >
            <RefreshCw
              className={cn('h-4 w-4', loading && 'animate-spin')}
              aria-hidden="true"
            />
            <span>Muat Ulang</span>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <Link to="/jelajah">
              <MapPin className="h-4 w-4" aria-hidden="true" />
              <span>Peta UMKM</span>
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to="/profil">
              <User className="h-4 w-4" aria-hidden="true" />
              <span>Profil</span>
            </Link>
          </Button>
        </div>
      </div>

      {/* Availability & Live GPS Control */}
      <Card className="mt-6 flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-xs font-bold text-[#26352C]">
            Status Ketersediaan &amp; Lokasi GPS
          </p>
          <p className="text-[11px] text-[#788278]">
            {availabilityTableAvailable
              ? myAvailabilityRow?.last_latitude != null
                ? `GPS aktif diperbarui ${formatShortTime(myAvailabilityRow.location_updated_at) ?? 'baru saja'}. Sistem memilih driver terdekat yang berstatus Tersedia.`
                : 'Bagikan lokasi GPS agar sistem memprioritaskan Anda untuk pesanan UMKM terdekat.'
              : 'Jalankan migration 008 & 011 agar status ketersediaan dan GPS aktif di Supabase.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void handleUpdateGps()}
            disabled={updatingGps}
          >
            {updatingGps ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Crosshair className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
            )}
            <span>Perbarui GPS</span>
          </Button>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pilih status ketersediaan">
            {AVAILABILITY_OPTIONS.map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={savingAvailability}
                onClick={() => void handleAvailabilityChange(opt)}
                className={cn(
                  'rounded-lg px-3 py-2 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60',
                  availability === opt
                    ? opt === 'available'
                      ? 'bg-[#245C43] text-white'
                      : opt === 'busy'
                        ? 'bg-[#8F5B00] text-white'
                        : 'bg-[#26352C] text-white'
                    : 'border border-[#DCE5DC] bg-white text-[#26352C] hover:bg-[#E8F0E8]'
                )}
              >
                {DRIVER_AVAILABILITY_LABELS[opt]}
              </button>
            ))}
          </div>
        </div>
      </Card>

      {/* Quick Summary */}
      <div className="mt-4 grid gap-4 sm:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs font-medium text-[#788278]">Penawaran Masuk</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-sky-800 tabular-nums">
            {loading ? '—' : incomingOffers.length}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-[#788278]">Notifikasi Baru</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#8F5B00] tabular-nums">
            {loading ? '—' : unreadCount}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-[#788278]">Pesanan Selesai</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#26352C] tabular-nums">
            {loading ? '—' : orders.filter((o) => o.status === 'completed').length}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-[#788278]">Pendapatan Selesai (90%)</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#245C43] tabular-nums">
            {loading ? '—' : formatRupiah(totalCompletedEarnings)}
          </p>
        </Card>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="mt-5 flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Incoming Automatic Dispatch Offers */}
      {incomingOffers.length > 0 && (
        <section className="mt-6 space-y-3">
          <h2 className="font-display text-base font-extrabold text-[#26352C]">
            Penawaran Tugas Masuk ({incomingOffers.length})
          </h2>
          {incomingOffers.map((offer) => {
            const secondsLeft = getSecondsRemaining(offer.dispatch_offer_expires_at, nowMs);
            const offerType = offer.order_type ?? 'regular';
            const isOfferJastip = offerType === 'custom_jastip';
            const offerPickupNav = isOfferJastip
              ? buildExternalNavigationUrl(offer.pickup_latitude, offer.pickup_longitude)
              : null;
            return (
              <Card
                key={offer.id}
                className="border-2 border-sky-500/70 bg-sky-50/40 p-5 space-y-4"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#245C43]">
                        {offer.order_code}
                      </span>
                      <span
                        className={cn(
                          'rounded-md px-2 py-0.5 text-[11px] font-bold',
                          isOfferJastip
                            ? 'bg-[#245C43] text-white'
                            : 'bg-[#E8F0E8] text-[#245C43]'
                        )}
                      >
                        {ORDER_TYPE_LABELS[offerType]}
                      </span>
                      <span className="rounded-md bg-sky-100 px-2 py-0.5 text-[11px] font-bold text-sky-900">
                        Menunggu Keputusan Anda
                      </span>
                      {secondsLeft !== null && (
                        <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-900 tabular-nums">
                          {secondsLeft > 0
                            ? `Sisa waktu: ${secondsLeft} dtk`
                            : 'Waktu habis · mengalihkan...'}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-1 font-display text-base font-bold text-[#26352C]">
                      {isOfferJastip
                        ? `${offer.pickup_place_name || 'Titik Jastip Custom'} → ${offer.customer_name}`
                        : `${offer.total_umkm} UMKM → ${offer.customer_name}`}
                    </h3>
                    <p className="mt-0.5 text-xs text-[#788278]">
                      Tujuan antar: {offer.delivery_address}
                    </p>
                    <p className="mt-1 text-xs text-[#26352C]">
                      Jarak rute:{' '}
                      <strong>
                        {offer.route_distance_km !== null
                          ? formatDistanceKm(Number(offer.route_distance_km))
                          : '—'}
                      </strong>{' '}
                      ·{' '}
                      {isOfferJastip ? (
                        <span>Harga barang aktual dikonfirmasi Anda di lokasi</span>
                      ) : (
                        <>
                          Nilai produk:{' '}
                          <strong>{formatRupiah(offer.product_subtotal)}</strong>
                          {offer.dp_required
                            ? ' (Wajib DP 70% setelah produk tersedia)'
                            : ' (Tanpa DP)'}
                        </>
                      )}
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#DCE5DC] bg-white px-4 py-2 text-left sm:text-right shrink-0">
                    <p className="text-[11px] font-medium text-[#5B8C68]">
                      Estimasi Hak Driver ({Number(offer.snapshot_driver_share_percent)}%)
                    </p>
                    <p className="font-display text-lg font-extrabold text-[#245C43] tabular-nums">
                      {formatRupiah(offer.driver_share)}
                    </p>
                  </div>
                </div>

                {isOfferJastip ? (
                  <div className="space-y-2 rounded-xl border border-[#DCE5DC] bg-white p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-[#26352C]">
                        Lokasi Belanja: {offer.pickup_place_name || 'Pilihan Peta'}
                      </p>
                      {offerPickupNav && (
                        <a
                          href={offerPickupNav}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#245C43] hover:underline"
                        >
                          <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          <span>Lihat Rute Maps</span>
                        </a>
                      )}
                    </div>
                    {offer.pickup_address && (
                      <p className="text-[#788278]">{offer.pickup_address}</p>
                    )}
                    {offer.pickup_location_notes && (
                      <p className="text-[11px] text-[#5B8C68]">
                        Patokan: {offer.pickup_location_notes}
                      </p>
                    )}
                    {(offer.custom_jastip_items ?? []).length > 0 && (
                      <ul className="border-t border-[#DCE5DC]/70 pt-2 space-y-1 text-[#26352C]">
                        {(offer.custom_jastip_items ?? []).map((item) => (
                          <li key={item.id}>
                            {item.item_order}. <strong>{item.item_name}</strong> ×{item.quantity}
                            {item.item_notes ? ` — ${item.item_notes}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <ul className="space-y-1 rounded-xl border border-[#DCE5DC] bg-white p-3 text-xs">
                    {offer.order_stops.map((stop) => (
                      <li key={stop.id}>
                        <strong>
                          {stop.pickup_order}. {stop.umkm_name_snapshot}
                        </strong>{' '}
                        — <span className="text-[#788278]">{stop.location_address_snapshot}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {rejectingOrderId === offer.id ? (
                  <div className="space-y-2 rounded-xl border border-red-200 bg-white p-3">
                    <Input
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Alasan menolak (opsional, misal: ban bocor / terlalu jauh)"
                      className="h-9 text-xs"
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyId === offer.id}
                        onClick={() => void handleRespondOffer(offer, 'reject')}
                        className="border-red-300 bg-red-600 text-white hover:bg-red-700 hover:text-white"
                      >
                        Konfirmasi Tolak Tugas
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setRejectingOrderId(null);
                          setRejectReason('');
                        }}
                      >
                        Batal
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyId === offer.id || secondsLeft === 0}
                      onClick={() => void handleRespondOffer(offer, 'accept')}
                    >
                      <ThumbsUp className="h-4 w-4" aria-hidden="true" />
                      <span>{secondsLeft === 0 ? 'Waktu Habis' : 'Terima Tugas'}</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyId === offer.id || secondsLeft === 0}
                      onClick={() => setRejectingOrderId(offer.id)}
                    >
                      <ThumbsDown className="h-4 w-4" aria-hidden="true" />
                      <span>Tolak Tugas</span>
                    </Button>
                  </div>
                )}
              </Card>
            );
          })}
        </section>
      )}

      {/* In-App Notifications */}
      {notifResult && notifResult.tableAvailable && notifications.length > 0 && (
        <Card className="mt-5 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE5DC] pb-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
              <h2 className="font-display text-sm font-bold text-[#26352C]">
                Notifikasi Tugas
              </h2>
              {unreadCount > 0 && (
                <span className="rounded-md bg-[#8F5B00] px-2 py-0.5 text-[10px] font-bold text-white tabular-nums">
                  {unreadCount} belum dibaca
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busyId === 'all-notif'}
                onClick={() => void handleMarkAllRead()}
              >
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tandai Semua Dibaca</span>
              </Button>
            )}
          </div>

          <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
            {notifications.map((n) => (
              <li
                key={n.id}
                className={cn(
                  'flex flex-col gap-2 rounded-xl border p-3 text-xs sm:flex-row sm:items-center sm:justify-between',
                  n.is_read
                    ? 'border-[#DCE5DC] bg-white text-[#788278]'
                    : 'border-[#5B8C68] bg-[#E8F0E8]/60 text-[#26352C]'
                )}
              >
                <div className="min-w-0">
                  <p className="font-bold">{n.title}</p>
                  <p className="mt-0.5 leading-relaxed">{n.body}</p>
                  <p className="mt-1 text-[10px] text-[#788278] tabular-nums">
                    {new Date(n.created_at).toLocaleString('id-ID')}
                  </p>
                </div>
                {!n.is_read && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={busyId === n.id}
                    onClick={() => void handleMarkNotificationRead(n.id)}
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

      {/* Accepted & Past Orders */}
      <div className="mt-6 space-y-4">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter jenis layanan">
          {(
            [
              { key: 'all', label: `Semua (${activeAndPastOrdersAll.length})` },
              {
                key: 'regular',
                label: `Pesanan Reguler (${activeAndPastOrdersAll.filter((o) => (o.order_type ?? 'regular') === 'regular').length})`,
              },
              {
                key: 'custom_jastip',
                label: `Jastip Custom (${activeAndPastOrdersAll.filter((o) => o.order_type === 'custom_jastip').length})`,
              },
            ] as Array<{ key: 'all' | OrderType; label: string }>
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setServiceFilter(tab.key)}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer tabular-nums',
                serviceFilter === tab.key
                  ? 'bg-[#245C43] text-white'
                  : 'border border-[#DCE5DC] bg-white text-[#26352C] hover:bg-[#E8F0E8]'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="h-48 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
        ) : ordersResult && !ordersResult.tableAvailable ? (
          <Card className="p-6">
            <div className="flex items-start gap-3">
              <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#8F5B00]" aria-hidden="true" />
              <div className="space-y-1">
                <h2 className="font-display text-base font-bold text-[#26352C]">
                  Modul Penugasan Driver Belum Aktif di Database
                </h2>
                <p className="text-xs leading-relaxed text-[#788278]">
                  Tabel pesanan belum dibuat di Supabase. Setelah Admin menjalankan migration{' '}
                  <code className="font-mono text-[#26352C]">006</code>–
                  <code className="font-mono text-[#26352C]">012</code>, tugas pengantaran otomatis beserta Jastip Custom &amp; DP 70% akan tampil di sini.
                </p>
              </div>
            </div>
          </Card>
        ) : ordersResult?.errorMessage ? (
          <Card className="p-6 text-xs text-red-700">{ordersResult.errorMessage}</Card>
        ) : activeAndPastOrders.length === 0 && incomingOffers.length === 0 ? (
          <Card className="p-8 text-center">
            <h2 className="font-display text-base font-bold text-[#26352C]">
              Belum Ada Pengantaran Aktif
            </h2>
            <p className="mt-1.5 text-xs text-[#788278]">
              Pastikan status Anda <strong className="text-[#245C43]">Tersedia</strong> dan GPS sudah diperbarui agar sistem otomatis menawarkan pesanan terdekat.
            </p>
          </Card>
        ) : activeAndPastOrders.length === 0 ? (
          <Card className="p-6 text-center text-xs text-[#788278]">
            Tidak ada tugas pada filter layanan ini.
          </Card>
        ) : (
          activeAndPastOrders.map((order) => {
            const orderType = order.order_type ?? 'regular';
            const isJastip = orderType === 'custom_jastip';
            const isFinished =
              order.status === 'completed' || order.status === 'cancelled';
            const isIssue = order.status === 'issue_reported';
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
            const dpCalc = calculateDpBreakdown(
              authoritativeSubtotal,
              order.total_shipping_fee
            );
            const dpRequired = order.dp_required ?? dpCalc.dpRequired;
            const dpStatus =
              order.dp_status ?? (dpRequired ? 'waiting_availability' : 'not_required');
            const isM14Regular = isRegularOrderM14Managed(order);
            const canPurchase = canDriverPurchaseProducts({
              order_type: orderType,
              buyer_price_approved_at: order.buyer_price_approved_at,
              dp_required: dpRequired,
              dp_status: dpStatus,
              address_verification_status: order.address_verification_status,
              service_area_status: order.service_area_status,
              service_area_review_status: order.service_area_review_status,
              routing_status: order.routing_status,
              routing_provider: order.routing_provider,
              route_distance_km: order.route_distance_km,
              total_shipping_fee: order.total_shipping_fee,
            });
            const purchaseLockReason = getRegularPurchaseLockReason({
              order_type: orderType,
              buyer_price_approved_at: order.buyer_price_approved_at,
              dp_required: dpRequired,
              dp_status: dpStatus,
              address_verification_status: order.address_verification_status,
              service_area_status: order.service_area_status,
              service_area_review_status: order.service_area_review_status,
              routing_status: order.routing_status,
              routing_provider: order.routing_provider,
              route_distance_km: order.route_distance_km,
              total_shipping_fee: order.total_shipping_fee,
            });
            const canVerifyRegularAddr =
              isM14Regular &&
              !isFinished &&
              !isIssue &&
              !order.buyer_price_approved_at &&
              [
                'driver_assigned',
                'heading_to_umkm',
                'checking_availability',
                'picking_up',
              ].includes(order.status) &&
              order.address_verification_status !== 'admin_approved' &&
              order.address_verification_status !== 'admin_rejected';
            const deliveryNavUrl = buildExternalNavigationUrl(
              order.address_verified_latitude ?? order.delivery_latitude,
              order.address_verified_longitude ?? order.delivery_longitude
            );
            const finalPaymentDue =
              order.final_payment_due ??
              (dpCalc.finalPaymentDue !== null
                ? dpCalc.finalPaymentDue + (isJastip && jastipFeeValue !== null ? jastipFeeValue : 0)
                : null);
            const availabilityStatus = order.products_availability_status ?? 'unchecked';
            const pickupNavUrl = isJastip
              ? buildExternalNavigationUrl(order.pickup_latitude, order.pickup_longitude)
              : null;
            const pickupOsmUrl = isJastip
              ? buildOsmViewUrl(order.pickup_latitude, order.pickup_longitude)
              : null;
            const jastipItems = order.custom_jastip_items ?? [];
            const isQuoteLocked =
              dpStatus === 'pending_verification' || dpStatus === 'verified';
            const canEditJastipQuote =
              isJastip &&
              !isFinished &&
              !isIssue &&
              !isQuoteLocked &&
              ['checking_availability', 'awaiting_price_confirmation', 'awaiting_dp_payment'].includes(
                order.status
              );
            const quotePreviewTotal = jastipItems.reduce((sum, item) => {
              const d = quoteDrafts[item.id];
              if (!d || d.availability_status === 'unavailable') return sum;
              const qty = Math.max(0, Math.floor(Number(d.found_quantity) || 0));
              const price = Math.max(0, Math.round(Number(d.actual_unit_price) || 0));
              return sum + qty * price;
            }, 0);
            const quotePreviewDp = calculateDpBreakdown(
              quotePreviewTotal,
              order.total_shipping_fee
            );

            return (
              <Card key={order.id} className="p-5 sm:p-6 space-y-4">
                {/* Order Header */}
                <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#245C43]">
                        {order.order_code}
                      </span>
                      <span
                        className={cn(
                          'rounded-md px-2 py-0.5 text-[11px] font-bold',
                          isJastip
                            ? 'bg-[#245C43] text-white'
                            : 'bg-[#E8F0E8] text-[#245C43]'
                        )}
                      >
                        {ORDER_TYPE_LABELS[orderType]}
                      </span>
                      <span
                        className={cn(
                          'rounded-md px-2 py-0.5 text-[11px] font-bold',
                          getStatusBadgeClass(order.status)
                        )}
                      >
                        {ORDER_STATUS_LABELS[order.status] ?? order.status}
                      </span>
                      {dpRequired && (
                        <span className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          {DP_STATUS_LABELS[dpStatus]}
                        </span>
                      )}
                      {isM14Regular && order.address_verification_status && (
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                            isRegularAddressVerified(order)
                              ? 'bg-[#E8F0E8] text-[#245C43]'
                              : order.address_verification_status === 'out_of_area' ||
                                  order.address_verification_status === 'address_not_found' ||
                                  order.address_verification_status === 'admin_rejected'
                                ? 'bg-red-50 text-red-700'
                                : 'bg-amber-50 text-amber-800'
                          )}
                        >
                          {ADDRESS_VERIFICATION_STATUS_LABELS[order.address_verification_status]}
                        </span>
                      )}
                      <span
                        className={cn(
                          'font-medium text-[11px]',
                          order.settlement_status === 'settled'
                            ? 'text-[#245C43]'
                            : 'text-[#8F5B00]'
                        )}
                      >
                        · {SETTLEMENT_LABELS[order.settlement_status]}
                      </span>
                    </div>
                    <h2 className="mt-1 font-display text-base font-bold text-[#26352C]">
                      Pembeli: {order.customer_name}
                    </h2>
                    {order.customer_phone && (
                      <p className="mt-1 flex items-center gap-1.5 text-xs text-[#245C43]">
                        <Phone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <a
                          href={`tel:${order.customer_phone.replace(/[^0-9+]/g, '')}`}
                          className="font-semibold hover:underline tabular-nums"
                        >
                          {order.customer_phone}
                        </a>
                      </p>
                    )}
                    <p className="mt-1 flex items-start gap-1.5 text-xs text-[#788278]">
                      <MapPin
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#8F5B00]"
                        aria-hidden="true"
                      />
                      <span>Tujuan antar: {order.delivery_address}</span>
                    </p>
                  </div>

                  <div className="rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/60 px-4 py-2.5 text-left sm:text-right shrink-0">
                    <p className="text-[11px] font-medium text-[#5B8C68]">
                      Hak Driver ({Number(order.snapshot_driver_share_percent)}%)
                    </p>
                    <p className="font-display text-lg font-extrabold text-[#245C43] tabular-nums">
                      {formatRupiah(order.driver_share)}
                    </p>
                  </div>
                </div>

                {/* Pickup stops / custom location, items & summary */}
                <div className="grid gap-5 lg:grid-cols-12">
                  <div className="space-y-4 lg:col-span-7">
                    {isJastip ? (
                      <>
                        <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5 text-xs space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                              <MapPin className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                              <span>Lokasi Pembelian (Jastip Custom)</span>
                            </p>
                            {order.service_area_name_snapshot && (
                              <span className="rounded bg-[#E8F0E8] px-1.5 py-0.5 text-[10px] font-semibold text-[#245C43]">
                                {order.service_area_name_snapshot}
                              </span>
                            )}
                          </div>
                          <p className="font-bold text-[#26352C]">
                            {order.pickup_place_name || 'Titik Pilihan Pembeli'}
                          </p>
                          {order.pickup_address && (
                            <p className="text-[#788278]">{order.pickup_address}</p>
                          )}
                          {order.pickup_location_notes && (
                            <p className="text-[11px] text-[#5B8C68]">
                              Patokan: {order.pickup_location_notes}
                            </p>
                          )}
                          {order.pickup_latitude != null && order.pickup_longitude != null && (
                            <p className="font-mono text-[10px] text-[#788278] tabular-nums">
                              Koordinat: {Number(order.pickup_latitude).toFixed(6)},{' '}
                              {Number(order.pickup_longitude).toFixed(6)}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-2 pt-1">
                            {pickupNavUrl && (
                              <Button asChild size="sm" variant="secondary">
                                <a href={pickupNavUrl} target="_blank" rel="noopener noreferrer">
                                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Navigasi Google Maps</span>
                                </a>
                              </Button>
                            )}
                            {pickupOsmUrl && (
                              <Button asChild size="sm" variant="outline">
                                <a href={pickupOsmUrl} target="_blank" rel="noopener noreferrer">
                                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>OpenStreetMap</span>
                                </a>
                              </Button>
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-xs space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                              <Package className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                              <span>Daftar Barang Titipan ({jastipItems.length} item)</span>
                            </p>
                            {isQuoteLocked && (
                              <span className="text-[10px] font-semibold text-amber-800">
                                Harga terkunci (DP sedang diverifikasi / valid)
                              </span>
                            )}
                          </div>
                          <ul className="divide-y divide-[#DCE5DC]/70">
                            {jastipItems.map((item) => (
                              <li
                                key={item.id}
                                className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:justify-between"
                              >
                                <div className="space-y-0.5 min-w-0">
                                  <p className="font-semibold text-[#26352C]">
                                    {item.item_order}. {item.item_name}{' '}
                                    <span className="font-bold text-[#245C43]">
                                      ×{item.quantity}
                                    </span>
                                  </p>
                                  {item.item_notes && (
                                    <p className="text-[11px] text-[#788278]">
                                      Catatan pembeli: {item.item_notes}
                                    </p>
                                  )}
                                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                    <span
                                      className={cn(
                                        'rounded px-1.5 py-0.5 font-semibold',
                                        item.availability_status === 'available'
                                          ? 'bg-[#E8F0E8] text-[#245C43]'
                                          : item.availability_status === 'partial'
                                            ? 'bg-amber-50 text-amber-800'
                                            : item.availability_status === 'unavailable'
                                              ? 'bg-red-50 text-red-700'
                                              : 'bg-[#F8F5EC] text-[#788278]'
                                      )}
                                    >
                                      {JASTIP_ITEM_AVAILABILITY_LABELS[item.availability_status]}
                                    </span>
                                    {item.availability_status !== 'pending' &&
                                      item.availability_status !== 'unavailable' && (
                                        <span className="tabular-nums text-[#26352C]">
                                          ×{item.found_quantity} @{' '}
                                          {formatRupiah(item.actual_unit_price)} ={' '}
                                          <strong>{formatRupiah(item.actual_line_total)}</strong>
                                        </span>
                                      )}
                                  </div>
                                  {item.driver_item_note && (
                                    <p className="text-[11px] text-[#5B8C68]">
                                      Catatan Anda: {item.driver_item_note}
                                    </p>
                                  )}
                                </div>
                                {item.reference_photo_path && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={loadingPreview}
                                    onClick={() =>
                                      void handlePreviewJastipAsset(
                                        item.reference_photo_path!,
                                        `Foto Referensi — ${item.item_name}`,
                                        item.reference_photo_mime
                                      )
                                    }
                                    className="shrink-0"
                                  >
                                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Foto Referensi</span>
                                  </Button>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </>
                    ) : (
                      <>
                        <div>
                          <p className="flex items-center gap-1.5 text-xs font-semibold text-[#26352C]">
                            <Store className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                            <span>
                              Urutan Penjemputan UMKM ({order.order_stops.length} titik)
                            </span>
                          </p>
                          <ol className="mt-2.5 space-y-2">
                            {order.order_stops.map((stop) => (
                              <li
                                key={stop.id}
                                className="flex items-start justify-between gap-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3 text-xs"
                              >
                                <div className="flex items-start gap-2.5 min-w-0">
                                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#245C43] text-xs font-bold text-white tabular-nums">
                                    {stop.pickup_order}
                                  </span>
                                  <div className="min-w-0">
                                    <p className="font-bold text-[#26352C]">
                                      {stop.umkm_name_snapshot}
                                    </p>
                                    <p className="mt-0.5 text-[#788278]">
                                      {stop.location_address_snapshot}
                                    </p>
                                  </div>
                                </div>

                                <label className="flex shrink-0 items-center gap-1.5 text-[11px] font-semibold text-[#26352C] cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={stop.picked_up}
                                    disabled={
                                      busyId === stop.id ||
                                      isFinished ||
                                      !canPurchase
                                    }
                                    onChange={(e) =>
                                      void handleToggleStop(stop.id, e.target.checked)
                                    }
                                    className="h-4 w-4 accent-[#245C43]"
                                  />
                                  <span>Diambil</span>
                                </label>
                              </li>
                            ))}
                          </ol>
                        </div>

                        <div className="rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-xs">
                          <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                            <Package className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                            <span>Daftar Produk &amp; Jumlah ({order.order_items.length} item)</span>
                          </p>
                          {order.order_items.length === 0 ? (
                            <p className="mt-1.5 text-[#788278]">
                              Tidak ada rincian menu tercatat pada pesanan ini.
                            </p>
                          ) : (
                            <ul className="mt-2 divide-y divide-[#DCE5DC]/70 tabular-nums">
                              {order.order_items.map((item) => (
                                <li
                                  key={item.id}
                                  className="flex items-center justify-between gap-2 py-1.5"
                                >
                                  <span className="font-medium text-[#26352C]">
                                    {item.item_name_snapshot}
                                  </span>
                                  <span className="font-bold text-[#245C43]">
                                    ×{item.quantity}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </>
                    )}
                  </div>

                  <div className="space-y-3 lg:col-span-5">
                    <div className="rounded-xl border border-[#DCE5DC] bg-white p-4 text-xs">
                      <p className="font-semibold text-[#26352C]">Ringkasan Tagihan &amp; DP</p>
                      <dl className="mt-2.5 space-y-1.5 tabular-nums">
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#788278]">
                            {isJastip ? 'Harga Barang Aktual' : 'Total Harga Produk'}
                          </dt>
                          <dd className="font-semibold text-[#26352C]">
                            {isJastip && !hasConfirmedActualPrice
                              ? 'Belum dikonfirmasi'
                              : formatRupiah(authoritativeSubtotal)}
                          </dd>
                        </div>
                        {isJastip && (
                          <div className="flex justify-between gap-3">
                            <dt className="text-[#788278]">Biaya Layanan Jastip</dt>
                            <dd className="font-semibold text-[#26352C]">
                              {jastipFeeValue !== null
                                ? formatRupiah(jastipFeeValue)
                                : 'Belum dikonfigurasi Admin'}
                            </dd>
                          </div>
                        )}
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#788278]">DP 70% Pembeli</dt>
                          <dd className="font-semibold text-[#26352C]">
                            {dpRequired
                              ? `${formatRupiah(order.dp_amount ?? dpCalc.dpAmount)} (${DP_STATUS_LABELS[dpStatus]})`
                              : isJastip && !hasConfirmedActualPrice
                                ? 'Menunggu harga aktual'
                                : 'Tidak wajib DP'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#788278]">Total Ongkir</dt>
                          <dd className="font-semibold text-[#26352C]">
                            {formatRupiah(order.total_shipping_fee)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3 border-t border-[#DCE5DC] pt-1.5">
                          <dt className="font-bold text-[#245C43]">
                            Tagih Saat Diterima
                          </dt>
                          <dd className="font-extrabold text-[#245C43]">
                            {isJastip && !hasConfirmedActualPrice
                              ? 'Setelah cek harga'
                              : formatRupiah(finalPaymentDue)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3 pt-1">
                          <dt className="text-[#788278]">Cek Ketersediaan</dt>
                          <dd className="font-semibold text-[#26352C]">
                            {PRODUCT_AVAILABILITY_LABELS[availabilityStatus]}
                          </dd>
                        </div>
                      </dl>
                      {order.notes && (
                        <p className="mt-3 rounded-lg bg-[#F8F5EC] p-2.5 text-[11px] text-[#788278]">
                          <strong className="text-[#26352C]">Catatan:</strong> {order.notes}
                        </p>
                      )}
                      {isJastip && order.purchase_receipt_storage_path && (
                        <div className="mt-3">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={loadingPreview}
                            onClick={() =>
                              void handlePreviewJastipAsset(
                                order.purchase_receipt_storage_path!,
                                `Struk Belanja ${order.order_code}`,
                                order.purchase_receipt_mime_type
                              )
                            }
                            className="w-full"
                          >
                            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Lihat Bukti Belanja Terunggah</span>
                          </Button>
                        </div>
                      )}
                      <p className="mt-3 flex items-start gap-1.5 text-[11px] text-[#788278]">
                        <ShieldCheck
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5B8C68]"
                          aria-hidden="true"
                        />
                        <span>
                          {isJastip
                            ? 'Pembelian terkunci sampai pembeli menyetujui harga aktual dan DP 70% (bila wajib) diverifikasi Admin.'
                            : isM14Regular
                              ? 'Pembelian terkunci sampai alamat & ongkir terverifikasi, pembeli menyetujui rincian, dan DP 70% (bila wajib) diverifikasi Admin.'
                              : 'Pembelian & pengantaran otomatis terkunci jika DP 70% belum diverifikasi Admin.'}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                {/* Migration 014: Dedicated Regular-Order Address Verification Box */}
                {canVerifyRegularAddr && (
                  <div className="rounded-xl border border-[#245C43]/30 bg-[#F6F9F5] p-4 text-xs space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 font-bold text-[#1D2C24]">
                          <MapPin className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                          <span>Verifikasi Alamat Tujuan &amp; Area Layanan</span>
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#4A5A50]">
                          Pin dari pembeli hanya sebagai petunjuk awal. Laporkan hasil pemeriksaan apakah alamat dapat dijangkau &amp; masih dalam area layanan JEKIY.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {deliveryNavUrl && (
                          <a
                            href={deliveryNavUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-[#DCE5DC] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#245C43] hover:bg-[#E8F0E8]"
                          >
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            <span>Cek Titik Tujuan</span>
                          </a>
                        )}
                        {verifyingAddrOrderId !== order.id && (
                          <Button
                            type="button"
                            size="sm"
                            variant={isRegularAddressVerified(order) ? 'outline' : 'default'}
                            onClick={() => handleOpenAddressVerification(order)}
                          >
                            {isRegularAddressVerified(order)
                              ? order.routing_status === 'calculated'
                                ? 'Ubah Hasil Verifikasi'
                                : 'Hitung Ulang Rute Backend'
                              : 'Verifikasi Alamat via Backend'}
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#4A5A50] tabular-nums">
                      <span>
                        Pin awal pembeli:{' '}
                        <strong className="text-[#1D2C24]">
                          {order.delivery_latitude !== null && order.delivery_longitude !== null
                            ? `${Number(order.delivery_latitude).toFixed(5)}, ${Number(order.delivery_longitude).toFixed(5)}`
                            : 'Tidak ada koordinat'}
                        </strong>
                      </span>
                      <span>
                        Rute OSRM Backend:{' '}
                        <strong className="text-[#1D2C24]">
                          {order.routing_status === 'calculated' && order.route_distance_km !== null
                            ? `${formatDistanceKm(Number(order.route_distance_km))} (ongkir ${formatRupiah(order.total_shipping_fee)})`
                            : order.routing_status === 'failed'
                              ? 'Gagal — Admin akan meninjau'
                              : 'Belum dihitung'}
                        </strong>
                      </span>
                    </div>

                    {order.address_verification_status === 'needs_confirmation' && (
                      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                        <strong className="font-bold">Perlu Konfirmasi Pembeli / Admin:</strong>{' '}
                        {order.address_verification_note ||
                          'Lokasi perangkat atau koordinat tidak dapat diverifikasi otomatis. Pastikan izin GPS perangkat aktif saat mengulang verifikasi.'}
                      </div>
                    )}

                    {verifyingAddrOrderId === order.id && (
                      <div className="space-y-3 border-t border-[#DCE5DC] pt-3">
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#1D2C24]">
                              Latitude Hasil Pemeriksaan (wajib untuk Dalam Area)
                            </label>
                            <Input
                              type="number"
                              step="any"
                              value={addrLatInput}
                              onChange={(e) => setAddrLatInput(e.target.value)}
                              placeholder="-6.20000"
                              className="h-9 bg-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#1D2C24]">
                              Longitude Hasil Pemeriksaan (wajib untuk Dalam Area)
                            </label>
                            <Input
                              type="number"
                              step="any"
                              value={addrLngInput}
                              onChange={(e) => setAddrLngInput(e.target.value)}
                              placeholder="106.81666"
                              className="h-9 bg-white text-xs"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-semibold text-[#1D2C24]">
                            Catatan Verifikasi Alamat (wajib jika di luar area / tidak ditemukan)
                          </label>
                          <Input
                            value={addrNote}
                            onChange={(e) => setAddrNote(e.target.value)}
                            placeholder="Contoh: Masuk gang sempit dekat masjid / di luar batas kecamatan..."
                            className="h-9 bg-white text-xs"
                          />
                        </div>

                        <p className="text-[11px] text-[#4A5A50]">
                          Saat menekan tombol <strong>Terjangkau &amp; Dalam Area</strong>, aplikasi menyertakan GPS perangkat Anda sebagai bukti pendukung di sekitar <strong>alamat tujuan pembeli</strong> (GPS di lokasi UMKM saja tidak cukup) dan memvalidasi seluruh titik jemput + rute resmi di backend.
                        </p>

                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={verifyingAddrBusy}
                            onClick={() => void handleVerifyRegularAddress(order, 'in_area')}
                          >
                            {verifyingAddrBusy ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>Terjangkau &amp; Dalam Area</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={verifyingAddrBusy}
                            onClick={() => void handleVerifyRegularAddress(order, 'out_of_area')}
                            className="border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                          >
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Di Luar Area Layanan</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={verifyingAddrBusy}
                            onClick={() =>
                              void handleVerifyRegularAddress(order, 'address_not_found')
                            }
                            className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                          >
                            <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Alamat Tidak Ditemukan</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={verifyingAddrBusy}
                            onClick={() => setVerifyingAddrOrderId(null)}
                          >
                            Batal
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Issue banner */}
                {isIssue && (
                  <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-bold">
                        Kendala Dilaporkan:{' '}
                        {order.issue_category
                          ? ISSUE_CATEGORY_LABELS[order.issue_category]
                          : 'Sedang ditangani'}
                      </p>
                      {order.issue_description && <p className="mt-0.5">{order.issue_description}</p>}
                      <p className="mt-1 text-[11px]">
                        Menunggu tindak lanjut / solusi dari Admin JEKIY.
                      </p>
                    </div>
                  </div>
                )}

                {/* Lock Banner: Buyer Price Approval (Jastip), M14 Regular Gate, or DP Verification */}
                {!isFinished && !isIssue && isJastip && !order.buyer_price_approved_at && hasConfirmedActualPrice && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-bold">
                        Menunggu Persetujuan Harga Aktual Pembeli
                      </p>
                      <p className="mt-0.5">
                        Total harga aktual {formatRupiah(authoritativeSubtotal)} sudah dikirim. Jangan membeli barang sebelum pembeli menyetujui harga tersebut.
                      </p>
                    </div>
                  </div>
                )}

                {!isFinished && !isIssue && isM14Regular && !canPurchase && purchaseLockReason && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-bold">Pembelian &amp; Pengantaran Terkunci Sementara</p>
                      <p className="mt-0.5">{purchaseLockReason}</p>
                    </div>
                  </div>
                )}

                {!isFinished && !isIssue && !isM14Regular && dpRequired && dpStatus !== 'verified' && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900">
                    <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <div>
                      <p className="font-bold">
                        Pembelian terkunci sementara ({DP_STATUS_LABELS[dpStatus]})
                      </p>
                      <p className="mt-0.5">
                        Jangan membeli atau mengambil barang sebelum Admin JEKIY memverifikasi DP 70% sebesar{' '}
                        <strong>{formatRupiah(order.dp_amount ?? dpCalc.dpAmount)}</strong>.
                      </p>
                    </div>
                  </div>
                )}

                {/* Contextual Driver Actions */}
                {!isFinished && !isIssue && (
                  <div className="border-t border-[#DCE5DC] pt-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-[#26352C]">
                        <Clock className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                        <span>Langkah Kerja Berikutnya</span>
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setIssueOrderId(issueOrderId === order.id ? null : order.id)
                        }
                      >
                        <AlertTriangle className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                        <span>Laporkan Kendala</span>
                      </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(order.status === 'driver_assigned' || order.status === 'confirmed') && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === order.id}
                          onClick={() =>
                            void handleAdvanceStep(
                              order,
                              'heading_to_umkm',
                              isJastip ? 'Menuju lokasi belanja' : 'Menuju lokasi UMKM'
                            )
                          }
                        >
                          {isJastip ? 'Menuju Lokasi Belanja' : 'Menuju Lokasi UMKM'}
                        </Button>
                      )}

                      {(order.status === 'heading_to_umkm' || order.status === 'picking_up') && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === order.id}
                          onClick={() =>
                            void handleAdvanceStep(
                              order,
                              'checking_availability',
                              isJastip ? 'Cek barang di lokasi' : 'Cek ketersediaan produk'
                            )
                          }
                        >
                          {isJastip
                            ? 'Sampai di Lokasi · Cek Barang'
                            : 'Sampai di UMKM · Cek Ketersediaan Produk'}
                        </Button>
                      )}

                      {order.status === 'checking_availability' && !isJastip && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyId === order.id}
                            onClick={() => void handleConfirmAvailability(order, true)}
                          >
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            <span>Produk Tersedia</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === order.id}
                            onClick={() => setUnavailableOrderId(order.id)}
                            className="border-red-200 bg-red-50 text-red-700 hover:bg-red-100 hover:text-red-800"
                          >
                            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                            <span>Produk Tidak Tersedia</span>
                          </Button>
                        </>
                      )}

                      {canEditJastipQuote && quoteOrderId !== order.id && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => handleOpenQuoteForm(order)}
                        >
                          <Package className="h-4 w-4" aria-hidden="true" />
                          <span>
                            {hasConfirmedActualPrice
                              ? 'Perbarui Cek Barang & Harga'
                              : 'Cek Barang & Kirim Harga Aktual'}
                          </span>
                        </Button>
                      )}

                      {order.status === 'dp_verified' && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === order.id || !canPurchase}
                          onClick={() =>
                            void handleAdvanceStep(order, 'purchasing', 'Proses pembelian')
                          }
                        >
                          {isJastip ? 'Mulai Membeli Barang' : 'Mulai Membeli Produk'}
                        </Button>
                      )}

                      {order.status === 'purchasing' && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === order.id || !canPurchase}
                          onClick={() =>
                            void handleAdvanceStep(
                              order,
                              'picked_up',
                              isJastip ? 'Barang diperoleh' : 'Produk diperoleh'
                            )
                          }
                        >
                          {isJastip ? 'Barang Sudah Diperoleh' : 'Produk Sudah Diperoleh'}
                        </Button>
                      )}

                      {order.status === 'picked_up' && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === order.id || !canPurchase}
                          onClick={() =>
                            void handleAdvanceStep(order, 'delivering', 'Pesanan diantar')
                          }
                        >
                          Antar Pesanan ke Pembeli
                        </Button>
                      )}

                      {order.status === 'delivering' && (
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === order.id || !canPurchase}
                          onClick={() =>
                            void handleAdvanceStep(
                              order,
                              'completed',
                              `Selesai (tagih ${formatRupiah(finalPaymentDue)})`
                            )
                          }
                        >
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          <span>
                            Selesaikan Pesanan (Terima {formatRupiah(finalPaymentDue)})
                          </span>
                        </Button>
                      )}

                      {/* Optional Receipt Upload for Custom Jastip once purchasing allowed */}
                      {isJastip &&
                        canPurchase &&
                        ['purchasing', 'picked_up', 'delivering'].includes(order.status) && (
                          <label className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DCE5DC] bg-white px-3 text-xs font-semibold text-[#245C43] hover:bg-[#E8F0E8] cursor-pointer">
                            {uploadingReceiptOrderId === order.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {uploadingReceiptOrderId === order.id
                                ? 'Mengunggah...'
                                : order.purchase_receipt_storage_path
                                  ? 'Ganti Bukti Belanja'
                                  : 'Unggah Bukti Belanja'}
                            </span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp,application/pdf"
                              className="sr-only"
                              disabled={uploadingReceiptOrderId === order.id}
                              onChange={(e) => {
                                const file = e.target.files?.[0] ?? null;
                                e.target.value = '';
                                void handleUploadReceipt(order, file);
                              }}
                            />
                          </label>
                        )}
                    </div>

                    {/* Interactive Jastip Quote Form */}
                    {canEditJastipQuote && quoteOrderId === order.id && (
                      <div className="rounded-xl border border-[#245C43]/40 bg-[#F8F5EC]/70 p-4 space-y-3 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-bold text-[#26352C]">
                            Formulir Cek Barang &amp; Harga Aktual — {order.order_code}
                          </p>
                          <button
                            type="button"
                            onClick={() => setQuoteOrderId(null)}
                            className="rounded-lg p-1 text-[#788278] hover:bg-white cursor-pointer"
                            aria-label="Tutup formulir harga aktual"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>

                        <div className="space-y-3">
                          {jastipItems.map((item) => {
                            const draft = quoteDrafts[item.id] ?? {
                              availability_status: 'available',
                              found_quantity: String(item.quantity),
                              actual_unit_price: '',
                              driver_item_note: '',
                            };
                            const isUnavail = draft.availability_status === 'unavailable';
                            const updateDraft = (patch: Partial<QuoteItemDraft>) => {
                              setQuoteDrafts((prev) => ({
                                ...prev,
                                [item.id]: { ...draft, ...patch },
                              }));
                            };
                            return (
                              <div
                                key={item.id}
                                className="rounded-lg border border-[#DCE5DC] bg-white p-3 space-y-2"
                              >
                                <p className="font-semibold text-[#26352C]">
                                  {item.item_order}. {item.item_name}{' '}
                                  <span className="font-normal text-[#788278]">
                                    (Diminta: ×{item.quantity})
                                  </span>
                                </p>
                                <div className="grid gap-2 sm:grid-cols-3">
                                  <div>
                                    <label className="mb-1 block text-[10px] font-semibold text-[#788278]">
                                      Ketersediaan
                                    </label>
                                    <select
                                      value={draft.availability_status}
                                      onChange={(e) => {
                                        const next = e.target.value as Exclude<
                                          JastipItemAvailabilityStatus,
                                          'pending'
                                        >;
                                        updateDraft({
                                          availability_status: next,
                                          found_quantity:
                                            next === 'unavailable'
                                              ? '0'
                                              : draft.found_quantity === '0'
                                                ? String(item.quantity)
                                                : draft.found_quantity,
                                        });
                                      }}
                                      className="h-9 w-full rounded-lg border border-[#DCE5DC] bg-white px-2 text-xs text-[#26352C]"
                                    >
                                      <option value="available">Tersedia Penuh</option>
                                      <option value="partial">Sebagian Tersedia</option>
                                      <option value="unavailable">Tidak Tersedia</option>
                                    </select>
                                  </div>
                                  <div>
                                    <label className="mb-1 block text-[10px] font-semibold text-[#788278]">
                                      Jumlah Ditemukan
                                    </label>
                                    <Input
                                      type="number"
                                      min={isUnavail ? 0 : 1}
                                      value={draft.found_quantity}
                                      disabled={isUnavail}
                                      onChange={(e) =>
                                        updateDraft({ found_quantity: e.target.value })
                                      }
                                      className="h-9 text-xs tabular-nums"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-1 block text-[10px] font-semibold text-[#788278]">
                                      Harga Satuan Aktual (Rp)
                                    </label>
                                    <Input
                                      type="number"
                                      min={0}
                                      step={500}
                                      placeholder="Mis. 15000"
                                      value={isUnavail ? '' : draft.actual_unit_price}
                                      disabled={isUnavail}
                                      onChange={(e) =>
                                        updateDraft({ actual_unit_price: e.target.value })
                                      }
                                      className="h-9 text-xs tabular-nums"
                                    />
                                  </div>
                                </div>
                                <Input
                                  value={draft.driver_item_note}
                                  onChange={(e) =>
                                    updateDraft({ driver_item_note: e.target.value })
                                  }
                                  placeholder="Catatan barang (opsional, misal: ukuran besar habis, adanya sedang)"
                                  className="h-9 text-xs"
                                />
                              </div>
                            );
                          })}
                        </div>

                        <Input
                          value={quoteNote}
                          onChange={(e) => setQuoteNote(e.target.value)}
                          placeholder="Catatan ringkas untuk pembeli (opsional)"
                          className="h-9 bg-white text-xs"
                        />

                        <div className="rounded-lg border border-[#5B8C68]/40 bg-[#E8F0E8] p-3 text-xs tabular-nums flex flex-wrap items-center justify-between gap-2">
                          <span>
                            Total Harga Barang Aktual:{' '}
                            <strong className="text-[#245C43]">
                              {formatRupiah(quotePreviewTotal)}
                            </strong>
                          </span>
                          <span>
                            Pratinjau DP 70%:{' '}
                            <strong className="text-[#245C43]">
                              {quotePreviewDp.dpRequired
                                ? formatRupiah(quotePreviewDp.dpAmount)
                                : 'Tidak wajib DP'}
                            </strong>
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={submittingQuote}
                            onClick={() => void handleSubmitJastipQuote(order)}
                          >
                            {submittingQuote ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>
                              {submittingQuote ? 'Mengirim...' : 'Kirim Harga Aktual ke Pembeli'}
                            </span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={submittingQuote}
                            onClick={() => setQuoteOrderId(null)}
                          >
                            Batal
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* Unavailable product reason inline form */}
                    {unavailableOrderId === order.id && (
                      <div className="rounded-xl border border-red-200 bg-red-50/60 p-3.5 space-y-2">
                        <p className="text-xs font-bold text-red-900">
                          Keterangan Produk Tidak Tersedia (wajib diisi):
                        </p>
                        <Input
                          value={unavailableReason}
                          onChange={(e) => setUnavailableReason(e.target.value)}
                          placeholder="Misal: Ayam bakar habis, sisa sate saja"
                          className="h-9 bg-white text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === order.id || !unavailableReason.trim()}
                            onClick={() => void handleConfirmAvailability(order, false)}
                            className="border-red-300 bg-red-600 text-white hover:bg-red-700 hover:text-white"
                          >
                            Kirim Laporan ke Admin
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setUnavailableOrderId(null);
                              setUnavailableReason('');
                            }}
                          >
                            Batal
                          </Button>
                        </div>
                      </div>
                    )}

                    {/* General issue report inline form */}
                    {issueOrderId === order.id && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2.5">
                        <p className="text-xs font-bold text-amber-900">
                          Laporkan Kendala Pesanan ke Admin
                        </p>
                        <select
                          value={issueCategory}
                          onChange={(e) =>
                            setIssueCategory(
                              e.target.value as Exclude<
                                IssueCategory,
                                'no_driver' | 'driver_rejected_timeout'
                              >
                            )
                          }
                          className="h-9 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C]"
                        >
                          {DRIVER_ISSUE_CATEGORIES.map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <Input
                          value={issueDescription}
                          onChange={(e) => setIssueDescription(e.target.value)}
                          placeholder="Jelaskan kendala dengan jelas (min. 5 karakter)..."
                          className="h-9 bg-white text-xs"
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={
                              busyId === order.id || issueDescription.trim().length < 5
                            }
                            onClick={() => void handleReportIssue(order)}
                            className="border-red-300 bg-red-600 text-white hover:bg-red-700 hover:text-white"
                          >
                            Kirim Laporan Kendala
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setIssueOrderId(null);
                              setIssueDescription('');
                            }}
                          >
                            Batal
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Stage timestamps */}
                <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-[#DCE5DC]/70 pt-2 text-[10px] text-[#788278] tabular-nums">
                  {order.driver_accepted_at && (
                    <span>Diterima: {formatShortTime(order.driver_accepted_at)}</span>
                  )}
                  {order.heading_to_umkm_at && (
                    <span>Menuju UMKM: {formatShortTime(order.heading_to_umkm_at)}</span>
                  )}
                  {order.checking_availability_at && (
                    <span>Cek Produk: {formatShortTime(order.checking_availability_at)}</span>
                  )}
                  {order.dp_verified_at && (
                    <span>DP Verif: {formatShortTime(order.dp_verified_at)}</span>
                  )}
                  {order.purchasing_at && (
                    <span>Pembelian: {formatShortTime(order.purchasing_at)}</span>
                  )}
                  {order.picked_up_at && (
                    <span>Diperoleh: {formatShortTime(order.picked_up_at)}</span>
                  )}
                  {order.delivering_at && (
                    <span>Diantar: {formatShortTime(order.delivering_at)}</span>
                  )}
                  {order.completed_at && (
                    <span>Selesai: {formatShortTime(order.completed_at)}</span>
                  )}
                </div>
              </Card>
            );
          })
        )}
      </div>

      {/* Signed-URL Attachment Preview Modal */}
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
                className="rounded-lg p-1 text-[#788278] hover:bg-[#F8F5EC] cursor-pointer"
                aria-label="Tutup pratinjau"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {previewMime === 'application/pdf' ? (
              <div className="space-y-3 text-center text-xs">
                <p className="text-[#788278]">
                  Lampiran berupa dokumen PDF (tautan berlaku 5 menit).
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
