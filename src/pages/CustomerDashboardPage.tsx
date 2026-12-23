import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bike,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Eye,
  FileText,
  Loader2,
  MapPin,
  Package,
  QrCode,
  RefreshCw,
  ShoppingBag,
  Store,
  Upload,
  User,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  DP_EVENT_LABELS,
  DP_PAYMENT_METHOD_LABELS,
  DP_STATUS_LABELS,
  ISSUE_CATEGORY_LABELS,
  PRODUCT_AVAILABILITY_LABELS,
  calculateDpBreakdown,
  getAuthoritativeProductSubtotal,
  validateDpProofFile,
} from '@/src/lib/dp';
import {
  ORDER_ACTIVITY_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  getOrderStepIndex,
  getStatusBadgeClass,
  getTrackingStepsForOrder,
} from '@/src/lib/orderStatus';
import {
  ADDRESS_VERIFICATION_STATUS_LABELS,
  isRegularAddressVerified,
  isRegularOrderM14Managed,
} from '@/src/lib/regularAddressVerification';
import { buildExternalNavigationUrl, buildOsmViewUrl } from '@/src/lib/serviceArea';
import { formatDistanceKm } from '@/src/lib/shipping';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  fetchCommissionSettings,
  getQrisImageSignedUrl,
} from '@/src/services/commissionService';
import {
  buyerApproveJastipPrice,
  getJastipAssetSignedUrl,
} from '@/src/services/jastipService';
import {
  buyerApproveRegularOrderPricing,
  expireStaleDriverOffer,
  fetchCustomerOrders,
  fetchOrderActivityLogs,
  fetchOrderDpVerificationLogs,
  getDpProofSignedUrl,
  uploadOrderDpProofAndSubmit,
  type DpVerificationLogsQueryResult,
  type OrderActivityLogsQueryResult,
  type OrdersQueryResult,
} from '@/src/services/shippingService';
import type {
  CommissionSettingsRow,
  DpPaymentMethod,
  JastipItemAvailabilityStatus,
  OrderWithDetails,
} from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

const JASTIP_ITEM_AVAILABILITY_LABELS: Record<JastipItemAvailabilityStatus, string> = {
  pending: 'Menunggu cek driver',
  available: 'Tersedia',
  partial: 'Sebagian tersedia',
  unavailable: 'Tidak tersedia',
};

function formatRupiah(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  return `Rp${Math.round(Number(amount)).toLocaleString('id-ID')}`;
}

export function CustomerDashboardPage() {
  const { profile, user } = useAuth();

  const [ordersResult, setOrdersResult] = useState<OrdersQueryResult | null>(null);
  const [activityResult, setActivityResult] = useState<OrderActivityLogsQueryResult | null>(
    null
  );
  const [dpLogsResult, setDpLogsResult] = useState<DpVerificationLogsQueryResult | null>(null);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [ordersError, setOrdersError] = useState<string | null>(null);

  // Payment settings reused from Admin-configured commission_settings (Bank Transfer + Static QRIS)
  const [paymentSettings, setPaymentSettings] = useState<CommissionSettingsRow | null>(null);
  const [qrisSignedUrl, setQrisSignedUrl] = useState<string | null>(null);

  // DP proof submission form state per active order
  const [activeDpOrderId, setActiveDpOrderId] = useState<string | null>(null);
  const [dpMethod, setDpMethod] = useState<DpPaymentMethod>('bank_transfer');
  const [dpFile, setDpFile] = useState<File | null>(null);
  const [dpNote, setDpNote] = useState('');
  const [submittingDp, setSubmittingDp] = useState(false);
  const [approvingPriceId, setApprovingPriceId] = useState<string | null>(null);
  const [dpError, setDpError] = useState<string | null>(null);
  const [dpFeedback, setDpFeedback] = useState<string | null>(null);

  // Proof / attachment preview modal
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewTitle, setPreviewTitle] = useState('');
  const [previewMime, setPreviewMime] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Track expired offers already escalated to avoid repeated RPC calls
  const expiringOfferKeysRef = useRef<Set<string>>(new Set());

  const loadPaymentInstructions = useCallback(async () => {
    try {
      const res = await fetchCommissionSettings();
      if (res.tableAvailable && res.settings) {
        setPaymentSettings(res.settings);
        if (res.settings.qris_enabled && res.settings.qris_image_storage_path) {
          try {
            const url = await getQrisImageSignedUrl(res.settings.qris_image_storage_path);
            setQrisSignedUrl(url);
          } catch {
            setQrisSignedUrl(null);
          }
        } else {
          setQrisSignedUrl(null);
        }
      }
    } catch {
      // Optional; display friendly note if not yet configured
    }
  }, []);

  const loadOrders = useCallback(async (options?: { silent?: boolean }) => {
    const isSilent = Boolean(options?.silent);
    if (!user?.id) {
      setOrdersResult(null);
      setActivityResult(null);
      setDpLogsResult(null);
      setLoadingOrders(false);
      return;
    }
    if (!isSilent) {
      setLoadingOrders(true);
      setOrdersError(null);
    }
    try {
      const res = await fetchCustomerOrders(user.id);
      setOrdersResult(res);

      // Cleanly trigger expiry check for any stale driver offer visible to buyer
      const now = Date.now();
      const stale = res.orders.filter(
        (o) =>
          o.status === 'awaiting_driver_acceptance' &&
          o.dispatch_offer_expires_at &&
          new Date(o.dispatch_offer_expires_at).getTime() <= now
      );
      if (stale.length > 0) {
        await Promise.all(stale.map((o) => expireStaleDriverOffer(o.id)));
        const refreshed = await fetchCustomerOrders(user.id);
        setOrdersResult(refreshed);
      }

      if (res.tableAvailable && res.orders.length > 0) {
        const ids = res.orders.map((o) => o.id);
        const [logsRes, dpRes] = await Promise.all([
          fetchOrderActivityLogs(ids),
          fetchOrderDpVerificationLogs(ids),
        ]);
        setActivityResult(logsRes);
        setDpLogsResult(dpRes);
      } else {
        setActivityResult(null);
        setDpLogsResult(null);
      }
    } catch (err) {
      if (!isSilent) {
        setOrdersError(
          err instanceof Error ? err.message : 'Gagal memuat status pesanan Anda.'
        );
      }
    } finally {
      if (!isSilent) {
        setLoadingOrders(false);
      }
    }
  }, [user?.id]);

  useEffect(() => {
    void loadOrders();
    void loadPaymentInstructions();
  }, [loadOrders, loadPaymentInstructions]);

  // Periodically check stale driver offers while buyer keeps tracking dashboard open
  useEffect(() => {
    const waitingOffers = (ordersResult?.orders ?? []).filter(
      (o) => o.status === 'awaiting_driver_acceptance' && o.dispatch_offer_expires_at
    );
    const activeKeys = new Set(
      waitingOffers.map((o) => `${o.id}:${o.dispatch_offer_expires_at}`)
    );
    for (const existingKey of Array.from(expiringOfferKeysRef.current)) {
      if (!activeKeys.has(existingKey)) {
        expiringOfferKeysRef.current.delete(existingKey);
      }
    }
    if (waitingOffers.length === 0) return;

    const checkExpired = async () => {
      const now = Date.now();
      const due = waitingOffers.filter((o) => {
        const key = `${o.id}:${o.dispatch_offer_expires_at}`;
        return (
          new Date(o.dispatch_offer_expires_at!).getTime() <= now &&
          !expiringOfferKeysRef.current.has(key)
        );
      });
      if (due.length === 0) return;

      for (const o of due) {
        expiringOfferKeysRef.current.add(`${o.id}:${o.dispatch_offer_expires_at}`);
      }
      const results = await Promise.all(due.map((o) => expireStaleDriverOffer(o.id)));
      if (results.some(Boolean)) {
        await loadOrders({ silent: true });
      } else {
        window.setTimeout(() => {
          for (const o of due) {
            expiringOfferKeysRef.current.delete(`${o.id}:${o.dispatch_offer_expires_at}`);
          }
        }, 10000);
      }
    };

    void checkExpired();
    const timer = window.setInterval(() => {
      void checkExpired();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [ordersResult?.orders, loadOrders]);

  // Live order, activity log, DP verification, and Jastip item updates via Supabase Realtime
  useEffect(() => {
    if (!supabase || !user?.id) return;
    let debounceTimer: number | undefined;
    const scheduleRefresh = () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void loadOrders({ silent: true });
      }, 200);
    };

    const channel = supabase
      .channel(`customer-orders-${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'orders',
          filter: `customer_id=eq.${user.id}`,
        },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'order_activity_logs',
        },
        scheduleRefresh
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'order_dp_verification_logs',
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
  }, [user?.id, loadOrders]);

  const handleOpenDpForm = (order: OrderWithDetails) => {
    setActiveDpOrderId(order.id);
    setDpFile(null);
    setDpNote('');
    setDpError(null);
    setDpFeedback(null);
    const hasBank = Boolean(
      paymentSettings?.bank_name && paymentSettings?.account_number
    );
    const hasQris = Boolean(paymentSettings?.qris_enabled && qrisSignedUrl);
    if (!hasBank && hasQris) {
      setDpMethod('qris');
    } else {
      setDpMethod('bank_transfer');
    }
  };

  const handleSubmitDpProof = async (order: OrderWithDetails) => {
    if (!user?.id) return;
    setDpError(null);
    setDpFeedback(null);

    if (!dpFile) {
      setDpError('Pilih file foto atau PDF bukti pembayaran DP terlebih dahulu.');
      return;
    }
    const validationErr = validateDpProofFile(dpFile);
    if (validationErr) {
      setDpError(validationErr);
      return;
    }

    setSubmittingDp(true);
    try {
      await uploadOrderDpProofAndSubmit({
        orderId: order.id,
        userId: user.id,
        file: dpFile,
        paymentMethod: dpMethod,
        buyerNote: dpNote,
      });
      setActiveDpOrderId(null);
      setDpFile(null);
      setDpNote('');
      setDpFeedback(
        `Bukti DP untuk pesanan ${order.order_code} berhasil dikirim. Status saat ini: DP Menunggu Verifikasi Admin.`
      );
      await loadOrders();
    } catch (err) {
      setDpError(err instanceof Error ? err.message : 'Gagal mengirim bukti DP.');
    } finally {
      setSubmittingDp(false);
    }
  };

  const handlePreviewOwnProof = async (order: OrderWithDetails) => {
    if (!order.dp_proof_storage_path) return;
    setLoadingPreview(true);
    setDpError(null);
    try {
      const url = await getDpProofSignedUrl(order.dp_proof_storage_path);
      setPreviewTitle(`Bukti DP ${order.order_code}`);
      setPreviewMime(order.dp_proof_mime_type ?? null);
      setPreviewUrl(url);
    } catch (err) {
      setDpError(err instanceof Error ? err.message : 'Gagal membuka bukti DP.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handlePreviewJastipAsset = async (
    storagePath: string,
    title: string,
    mime: string | null | undefined,
  ) => {
    setLoadingPreview(true);
    setDpError(null);
    try {
      const url = await getJastipAssetSignedUrl(storagePath);
      setPreviewTitle(title);
      setPreviewMime(mime ?? null);
      setPreviewUrl(url);
    } catch (err) {
      setDpError(err instanceof Error ? err.message : 'Gagal membuka lampiran Jastip.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleApproveJastipPrice = async (order: OrderWithDetails) => {
    setApprovingPriceId(order.id);
    setDpError(null);
    setDpFeedback(null);
    try {
      await buyerApproveJastipPrice(order.id);
      const actualSubtotal = Number(order.actual_product_subtotal ?? 0);
      const dpCheck = calculateDpBreakdown(actualSubtotal, order.total_shipping_fee);
      setDpFeedback(
        dpCheck.dpRequired
          ? `Harga aktual ${order.order_code} disetujui! Silakan bayar DP 70% sebesar ${formatRupiah(dpCheck.dpAmount)} agar driver dapat mulai membeli barang.`
          : `Harga aktual ${order.order_code} disetujui! Tanpa wajib DP, driver dapat langsung membeli barang Anda.`
      );
      await loadOrders();
    } catch (err) {
      setDpError(err instanceof Error ? err.message : 'Gagal menyetujui harga aktual.');
    } finally {
      setApprovingPriceId(null);
    }
  };

  const handleApproveRegularPricing = async (order: OrderWithDetails) => {
    setApprovingPriceId(order.id);
    setDpError(null);
    setDpFeedback(null);
    try {
      await buyerApproveRegularOrderPricing(order.id);
      const dpCheck = calculateDpBreakdown(
        Number(order.product_subtotal ?? 0),
        order.total_shipping_fee
      );
      setDpFeedback(
        dpCheck.dpRequired
          ? `Rincian harga & ongkir final ${order.order_code} disetujui! Silakan bayar DP 70% sebesar ${formatRupiah(dpCheck.dpAmount)} agar driver dapat mulai membeli produk.`
          : `Rincian harga & ongkir final ${order.order_code} disetujui! Tanpa wajib DP, driver dapat langsung membeli produk Anda.`
      );
      await loadOrders();
    } catch (err) {
      setDpError(
        err instanceof Error
          ? err.message
          : 'Gagal menyetujui rincian harga dan ongkir final.'
      );
    } finally {
      setApprovingPriceId(null);
    }
  };

  const orders = ordersResult?.orders ?? [];
  const hasBankConfig = Boolean(
    paymentSettings?.bank_name?.trim() && paymentSettings?.account_number?.trim()
  );
  const hasQrisConfig = Boolean(paymentSettings?.qris_enabled && qrisSignedUrl);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-[#5B8C68]">Halaman Pelanggan</p>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
          Halo, {profile?.full_name ?? user?.email}
        </h1>
        <p className="text-sm text-[#788278]">
          Pesan dari UMKM lokal, pantau penugasan driver otomatis, dan selesaikan pembayaran DP 70% bila diwajibkan.
        </p>
      </div>

      <div className="mt-7 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="flex flex-col justify-between p-5">
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E8F0E8] text-[#245C43]">
              <MapPin className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-bold text-[#26352C]">Jelajah Peta UMKM</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
              Lihat seluruh Mitra UMKM JEKIY terverifikasi lengkap dengan titik lokasi dan jam buka.
            </p>
          </div>
          <Button asChild size="sm" className="mt-5 w-fit">
            <Link to="/jelajah">
              <span>Buka Peta</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </Card>

        <Card className="flex flex-col justify-between p-5">
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F8F5EC] text-[#5B8C68]">
              <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-bold text-[#26352C]">Pesanan Reguler</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
              Pesan produk dari Mitra UMKM terdaftar dengan pencarian driver terdekat otomatis.
            </p>
          </div>
          <Button asChild size="sm" variant="secondary" className="mt-5 w-fit">
            <Link to="/pesan">
              <span>Buat Pesanan</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </Card>

        <Card className="flex flex-col justify-between p-5 border-[#5B8C68]/40 bg-[#F8F5EC]/50">
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#245C43] text-white">
              <Store className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-bold text-[#26352C]">Jastip Custom Tempat</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
              Pilih toko, warung, atau pasar bebas di peta. Driver cek barang &amp; harga aktual sebelum dibeli.
            </p>
          </div>
          <Button asChild size="sm" className="mt-5 w-fit">
            <Link to="/jastip">
              <span>Titip Beli</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </Card>

        <Card className="flex flex-col justify-between p-5">
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E8F0E8] text-[#245C43]">
              <User className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-bold text-[#26352C]">Profil Saya</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
              Perbarui nama lengkap, nomor telepon, dan foto profil akun JEKIY Anda.
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="mt-5 w-fit">
            <Link to="/profil">
              <span>Kelola Profil</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </Card>
      </div>

      {/* Live Order Tracking Section */}
      <section className="mt-10 space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-extrabold text-[#26352C]">
              Pelacakan Pesanan &amp; DP
            </h2>
            <p className="text-xs text-[#788278]">
              Status diperbarui otomatis saat driver menerima tugas, memeriksa produk, DP diverifikasi, hingga pesanan selesai.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadOrders()}
            disabled={loadingOrders}
          >
            <RefreshCw
              className={cn('h-4 w-4', loadingOrders && 'animate-spin')}
              aria-hidden="true"
            />
            <span>Segarkan Status</span>
          </Button>
        </div>

        {dpFeedback && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{dpFeedback}</span>
          </div>
        )}

        {(ordersError || dpError) && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{ordersError || dpError}</span>
          </div>
        )}

        {loadingOrders ? (
          <div className="h-40 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
        ) : ordersResult && !ordersResult.tableAvailable ? (
          <Card className="p-6 text-xs text-[#788278]">
            Riwayat pesanan belum aktif di database. Hubungi Admin JEKIY jika diperlukan.
          </Card>
        ) : ordersResult?.errorMessage ? (
          <Card className="p-6 text-xs text-red-700">{ordersResult.errorMessage}</Card>
        ) : orders.length === 0 ? (
          <Card className="p-8 text-center">
            <p className="text-sm font-semibold text-[#26352C]">
              Belum ada pesanan yang tersimpan
            </p>
            <p className="mt-1 text-xs text-[#788278]">
              Mulai hitung ongkir dan buat pesanan pertama Anda dari Mitra UMKM JEKIY.
            </p>
            <Button asChild size="sm" className="mt-4">
              <Link to="/pesan">Pesan &amp; Cari Driver</Link>
            </Button>
          </Card>
        ) : (
          orders.map((order) => {
            const orderType = order.order_type ?? 'regular';
            const isJastip = orderType === 'custom_jastip';
            const authoritativeSubtotal = getAuthoritativeProductSubtotal(order);
            const hasConfirmedActualPrice = isJastip
              ? order.actual_product_subtotal !== null && order.actual_product_subtotal !== undefined
              : true;
            const jastipFeeValue =
              order.jastip_fee_configured && order.jastip_service_fee !== null && order.jastip_service_fee !== undefined
                ? Number(order.jastip_service_fee)
                : null;
            const dpCalc = calculateDpBreakdown(
              authoritativeSubtotal,
              order.total_shipping_fee
            );
            const dpRequired = order.dp_required ?? dpCalc.dpRequired;
            const dpAmount = order.dp_amount ?? dpCalc.dpAmount;
            const remainingProduct =
              order.remaining_product_amount ?? dpCalc.remainingProductAmount;
            const finalPaymentDue =
              order.final_payment_due ??
              (dpCalc.finalPaymentDue !== null
                ? dpCalc.finalPaymentDue + (isJastip && jastipFeeValue !== null ? jastipFeeValue : 0)
                : null);
            const dpStatus =
              order.dp_status ?? (dpRequired ? 'waiting_availability' : 'not_required');
            const availabilityStatus = order.products_availability_status ?? 'unchecked';

            const trackingSteps = getTrackingStepsForOrder(dpRequired, orderType);
            const currentIdx = getOrderStepIndex(order.status, dpRequired, orderType);
            const isCancelled = order.status === 'cancelled';
            const isIssue = order.status === 'issue_reported';
            const logs = activityResult?.logsByOrderId[order.id] ?? [];
            const dpLogs = dpLogsResult?.logsByOrderId[order.id] ?? [];

            const canPayDp =
              dpRequired &&
              (isJastip || isRegularOrderM14Managed(order)
                ? Boolean(order.buyer_price_approved_at)
                : availabilityStatus === 'available') &&
              (dpStatus === 'awaiting_payment' || dpStatus === 'rejected');

            const isDriverAccepted = Boolean(order.driver_id && order.driver_accepted_at);
            const pickupNavUrl = isJastip
              ? buildExternalNavigationUrl(order.pickup_latitude, order.pickup_longitude)
              : null;
            const pickupOsmUrl = isJastip
              ? buildOsmViewUrl(order.pickup_latitude, order.pickup_longitude)
              : null;
            const jastipItems = order.custom_jastip_items ?? [];
            const serviceAreaStatus = order.service_area_status;
            const serviceAreaReviewStatus = order.service_area_review_status;

            return (
              <Card key={order.id} className="p-5 sm:p-6 space-y-4">
                {/* Header */}
                <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1.5">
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
                      {isJastip && serviceAreaStatus === 'inside' && (
                        <span className="rounded-md bg-[#E8F0E8] px-2 py-0.5 text-[11px] font-semibold text-[#245C43]">
                          Dalam Area{order.service_area_name_snapshot ? `: ${order.service_area_name_snapshot}` : ''}
                        </span>
                      )}
                      {isJastip && serviceAreaStatus === 'outside' && (
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                            serviceAreaReviewStatus === 'approved'
                              ? 'bg-[#E8F0E8] text-[#245C43]'
                              : serviceAreaReviewStatus === 'rejected'
                                ? 'bg-red-50 text-red-700'
                                : 'bg-amber-50 text-amber-800'
                          )}
                        >
                          {serviceAreaReviewStatus === 'approved'
                            ? 'Luar Area (Disetujui Admin)'
                            : serviceAreaReviewStatus === 'rejected'
                              ? 'Luar Area (Ditolak Admin)'
                              : 'Luar Area — Menunggu Persetujuan Admin'}
                        </span>
                      )}
                      {!isJastip &&
                        isRegularOrderM14Managed(order) &&
                        order.address_verification_status && (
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
                    </div>

                    {isJastip && (
                      <div className="space-y-0.5 text-xs">
                        <p className="font-semibold text-[#26352C]">
                          Titik Belanja: {order.pickup_place_name || 'Lokasi Pilihan di Peta'}
                        </p>
                        {order.pickup_address && (
                          <p className="text-[#788278]">{order.pickup_address}</p>
                        )}
                        {order.pickup_location_notes && (
                          <p className="text-[11px] text-[#5B8C68]">
                            Patokan: {order.pickup_location_notes}
                          </p>
                        )}
                        {(pickupNavUrl || pickupOsmUrl) && (
                          <div className="flex flex-wrap gap-3 pt-0.5 text-[11px]">
                            {pickupNavUrl && (
                              <a
                                href={pickupNavUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-[#245C43] hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                <span>Buka Rute Google Maps</span>
                              </a>
                            )}
                            {pickupOsmUrl && (
                              <a
                                href={pickupOsmUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-semibold text-[#5B8C68] hover:underline"
                              >
                                <MapPin className="h-3 w-3" aria-hidden="true" />
                                <span>Lihat di OpenStreetMap</span>
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <p className="flex items-start gap-1.5 text-xs text-[#788278]">
                      <MapPin
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5B8C68]"
                        aria-hidden="true"
                      />
                      <span>Tujuan antar: {order.delivery_address}</span>
                    </p>

                    <div className="flex flex-wrap items-center gap-3 text-xs">
                      {order.status === 'awaiting_area_approval' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800">
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Permintaan di luar area aktif sedang ditinjau Admin sebelum mencari driver</span>
                        </span>
                      ) : isDriverAccepted ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#245C43]">
                          <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Driver telah menerima pesanan Anda</span>
                        </span>
                      ) : order.status === 'awaiting_driver_acceptance' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-sky-800">
                          <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Menunggu driver menerima penawaran tugas</span>
                        </span>
                      ) : order.status === 'waiting_driver' ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-amber-800">
                          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {order.dispatch_status === 'waiting_driver'
                              ? 'Belum ada driver tersedia — pesanan masuk antrean dan Admin telah diberitahu'
                              : 'Sedang mencari driver terdekat yang tersedia'}
                          </span>
                        </span>
                      ) : null}

                      {availabilityStatus !== 'unchecked' && (
                        <span
                          className={cn(
                            'text-[11px] font-semibold',
                            availabilityStatus === 'available'
                              ? 'text-[#245C43]'
                              : availabilityStatus === 'partial'
                                ? 'text-amber-800'
                                : 'text-red-700'
                          )}
                        >
                          · {PRODUCT_AVAILABILITY_LABELS[availabilityStatus]}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="text-left sm:text-right text-xs shrink-0 tabular-nums">
                    <p className="text-[#788278]">
                      {new Date(order.created_at).toLocaleString('id-ID')}
                    </p>
                    <p className="mt-1 font-display text-base font-extrabold text-[#26352C]">
                      {isJastip && !hasConfirmedActualPrice
                        ? `Ongkir ${formatRupiah(order.total_shipping_fee)}`
                        : formatRupiah(order.total_estimated_payment)}
                    </p>
                    <p className="text-[11px] text-[#788278]">
                      {isJastip ? (
                        <>
                          Barang{' '}
                          {hasConfirmedActualPrice
                            ? formatRupiah(authoritativeSubtotal)
                            : 'Menunggu cek'}{' '}
                          · Ongkir {formatRupiah(order.total_shipping_fee)}
                        </>
                      ) : (
                        <>
                          Produk {formatRupiah(order.product_subtotal)} · Ongkir{' '}
                          {formatRupiah(order.total_shipping_fee)}
                        </>
                      )}
                    </p>
                    {isJastip && (
                      <p className="text-[11px] text-[#788278]">
                        Biaya Jastip:{' '}
                        {jastipFeeValue !== null
                          ? formatRupiah(jastipFeeValue)
                          : 'Belum dikonfigurasi Admin'}
                      </p>
                    )}
                    {order.route_distance_km !== null && (
                      <p className="text-[11px] text-[#5B8C68]">
                        Jarak rute {formatDistanceKm(Number(order.route_distance_km))}
                      </p>
                    )}
                  </div>
                </div>

                {/* Status Stepper / Issue / Cancelled Banner */}
                <div>
                  {isCancelled ? (
                    <div className="space-y-1 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                      <div className="flex items-center gap-2 font-semibold">
                        <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>Pesanan ini telah dibatalkan.</span>
                      </div>
                      {order.service_area_review_status === 'rejected' && order.service_area_review_note && (
                        <p className="pl-6 text-[11px]">
                          Alasan penolakan area: {order.service_area_review_note}
                        </p>
                      )}
                    </div>
                  ) : isIssue ? (
                    <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-800">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                      <div>
                        <p className="font-bold">
                          Kendala pada pesanan:{' '}
                          {order.issue_category
                            ? ISSUE_CATEGORY_LABELS[order.issue_category]
                            : 'Sedang ditangani Admin'}
                        </p>
                        {order.issue_description && (
                          <p className="mt-0.5">{order.issue_description}</p>
                        )}
                        <p className="mt-1 text-[11px]">
                          Tim Admin JEKIY telah diberitahu dan akan segera membantu solusi pesanan Anda.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <ol
                      className={cn(
                        'grid gap-2 sm:grid-cols-2',
                        trackingSteps.length === 9
                          ? 'lg:grid-cols-9'
                          : trackingSteps.length === 8
                            ? 'lg:grid-cols-8'
                            : 'lg:grid-cols-7'
                      )}
                    >
                      {trackingSteps.map((step, idx) => {
                        const isDone = currentIdx >= idx;
                        const isCurrent = currentIdx === idx;
                        return (
                          <li
                            key={step.key}
                            className={cn(
                              'flex items-start gap-2 rounded-xl border p-2.5 text-[11px] leading-snug lg:flex-col lg:items-center lg:text-center',
                              isCurrent
                                ? 'border-[#245C43] bg-[#E8F0E8] font-bold text-[#245C43]'
                                : isDone
                                  ? 'border-[#5B8C68]/50 bg-[#F8F5EC]/70 font-semibold text-[#26352C]'
                                  : 'border-[#DCE5DC] bg-white text-[#788278]'
                            )}
                          >
                            <span
                              className={cn(
                                'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold tabular-nums',
                                isDone
                                  ? 'bg-[#245C43] text-white'
                                  : 'bg-[#DCE5DC]/70 text-[#788278]'
                              )}
                            >
                              {isDone ? (
                                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                idx + 1
                              )}
                            </span>
                            <span>{step.label}</span>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </div>

                {/* Buyer Price Approval Callout for Custom Jastip */}
                {isJastip && order.status === 'awaiting_price_confirmation' && (
                  <div className="rounded-xl border-2 border-[#245C43]/50 bg-[#E8F0E8]/70 p-4 text-xs space-y-3">
                    <div className="space-y-1">
                      <p className="font-display text-sm font-bold text-[#245C43]">
                        Konfirmasi Harga Aktual dari Driver
                      </p>
                      <p className="text-[#26352C]">
                        Driver sudah memeriksa ketersediaan barang dan mengirimkan harga aktual. Periksa daftar barang di bawah sebelum menyetujui agar driver dapat mulai membeli.
                      </p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3 tabular-nums">
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#788278]">Total Harga Barang Aktual</p>
                        <p className="font-bold text-[#26352C]">
                          {formatRupiah(authoritativeSubtotal)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#788278]">DP 70% (Harga Barang Saja)</p>
                        <p className="font-bold text-[#245C43]">
                          {dpCalc.dpRequired ? formatRupiah(dpCalc.dpAmount) : 'Tidak wajib DP'}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#788278]">Ongkir + Biaya Jastip</p>
                        <p className="font-bold text-[#26352C]">
                          {formatRupiah(order.total_shipping_fee)} +{' '}
                          {jastipFeeValue !== null ? formatRupiah(jastipFeeValue) : 'Belum diatur'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={approvingPriceId === order.id}
                        onClick={() => void handleApproveJastipPrice(order)}
                      >
                        {approvingPriceId === order.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>Setujui Harga Aktual</span>
                      </Button>
                      <span className="text-[11px] text-[#788278]">
                        DP 70% hanya dihitung dari harga barang aktual (tidak termasuk ongkir &amp; biaya layanan Jastip).
                      </span>
                    </div>
                  </div>
                )}

                {/* Address Needs Confirmation Callout for Regular Orders (Migration 014) */}
                {!isJastip &&
                  isRegularOrderM14Managed(order) &&
                  order.address_verification_status === 'needs_confirmation' && (
                    <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1">
                      <p className="flex items-center gap-1.5 font-bold">
                        <Clock className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                        <span>Alamat Tujuan Perlu Konfirmasi Pembeli / Admin</span>
                      </p>
                      <p className="text-amber-900">
                        {order.address_verification_note ||
                          'Tim backend belum dapat memverifikasi titik lokasi alamat Anda secara otomatis. Mohon tunggu pemeriksaan Admin atau hubungi admin bila perlu memperjelas patokan alamat.'}
                      </p>
                    </div>
                  )}

                {/* Buyer Price & Final Shipping Approval Callout for Regular Orders (Migration 014) */}
                {!isJastip && order.status === 'awaiting_price_confirmation' && (
                  <div className="rounded-xl border-2 border-[#245C43]/50 bg-[#E8F0E8]/70 p-4 text-xs space-y-3">
                    <div className="space-y-1">
                      <p className="font-display text-sm font-bold text-[#245C43]">
                        Setujui Rincian Harga &amp; Ongkir Final
                      </p>
                      <p className="text-[#1D2C24]">
                        Alamat tujuan dan stok produk telah diperiksa. Mohon periksa rincian total produk, jarak rute, dan ongkir final sebelum driver melakukan pembelian.
                      </p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 tabular-nums">
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#4A5A50]">Total Produk</p>
                        <p className="font-bold text-[#1D2C24]">
                          {formatRupiah(order.product_subtotal)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#4A5A50]">
                          Ongkir Final{' '}
                          {order.route_distance_km !== null
                            ? `(${formatDistanceKm(Number(order.route_distance_km))})`
                            : ''}
                        </p>
                        <p className="font-bold text-[#1D2C24]">
                          {formatRupiah(order.total_shipping_fee)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#4A5A50]">Total Pembayaran</p>
                        <p className="font-extrabold text-[#245C43]">
                          {formatRupiah(order.total_estimated_payment)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#4A5A50]">DP 70% (Produk Saja)</p>
                        <p className="font-bold text-[#245C43]">
                          {dpCalc.dpRequired ? formatRupiah(dpCalc.dpAmount) : 'Tidak wajib DP'}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={approvingPriceId === order.id}
                        onClick={() => void handleApproveRegularPricing(order)}
                      >
                        {approvingPriceId === order.id ? (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        ) : (
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        )}
                        <span>Setujui Rincian Harga &amp; Ongkir Final</span>
                      </Button>
                      <span className="text-[11px] text-[#4A5A50]">
                        DP 70% hanya berlaku jika subtotal produk di atas Rp30.000 (tidak termasuk ongkir).
                      </span>
                    </div>
                  </div>
                )}

                {/* DP 70% & Final Payment Box */}
                <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/70 p-4 text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-bold text-[#26352C]">
                      <CreditCard className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                      <span>
                        {dpRequired
                          ? 'Rincian Pembayaran DP 70% & Pelunasan'
                          : isJastip && !hasConfirmedActualPrice
                            ? 'Rincian Biaya (DP 70% Dihitung Setelah Harga Aktual)'
                            : 'Rincian Pembayaran (Tanpa DP)'}
                      </span>
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      {order.purchase_receipt_storage_path && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void handlePreviewJastipAsset(
                              order.purchase_receipt_storage_path!,
                              `Struk Pembelian ${order.order_code}`,
                              order.purchase_receipt_mime_type
                            )
                          }
                          disabled={loadingPreview}
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Lihat Bukti Belanja</span>
                        </Button>
                      )}
                      {dpRequired && (
                        <span className="font-semibold text-[#245C43]">
                          {DP_STATUS_LABELS[dpStatus]}
                        </span>
                      )}
                    </div>
                  </div>

                  <div
                    className={cn(
                      'grid gap-2 sm:grid-cols-2 tabular-nums',
                      isJastip ? 'lg:grid-cols-5' : 'lg:grid-cols-4'
                    )}
                  >
                    <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                      <p className="text-[10px] text-[#788278]">
                        {isJastip ? 'Harga Barang Aktual' : 'Total Harga Produk'}
                      </p>
                      <p className="font-bold text-[#26352C]">
                        {isJastip && !hasConfirmedActualPrice
                          ? 'Menunggu cek driver'
                          : formatRupiah(authoritativeSubtotal)}
                      </p>
                    </div>
                    {isJastip && (
                      <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                        <p className="text-[10px] text-[#788278]">Biaya Layanan Jastip</p>
                        <p className="font-bold text-[#26352C]">
                          {jastipFeeValue !== null
                            ? formatRupiah(jastipFeeValue)
                            : 'Belum dikonfigurasi Admin'}
                        </p>
                      </div>
                    )}
                    <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                      <p className="text-[10px] text-[#788278]">
                        {dpRequired ? 'DP 70% (Barang Saja)' : 'DP'}
                      </p>
                      <p className="font-bold text-[#245C43]">
                        {dpRequired
                          ? formatRupiah(dpAmount)
                          : isJastip && !hasConfirmedActualPrice
                            ? 'Setelah cek harga'
                            : 'Tidak wajib'}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#DCE5DC] bg-white p-2.5">
                      <p className="text-[10px] text-[#788278]">
                        Sisa Barang + Ongkir
                      </p>
                      <p className="font-bold text-[#26352C]">
                        {formatRupiah(remainingProduct)} + {formatRupiah(order.total_shipping_fee)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#5B8C68]/40 bg-[#E8F0E8]/70 p-2.5">
                      <p className="text-[10px] text-[#245C43]">Pembayaran Akhir Saat Terima</p>
                      <p className="font-extrabold text-[#245C43]">
                        {isJastip && !hasConfirmedActualPrice
                          ? 'Setelah cek harga'
                          : formatRupiah(finalPaymentDue)}
                      </p>
                    </div>
                  </div>

                  {dpRequired && dpStatus === 'waiting_availability' && (
                    <p className="text-[11px] text-[#788278]">
                      Menunggu driver tiba dan memastikan produk tersedia di UMKM. Tombol pembayaran DP akan terbuka otomatis setelah produk tersedia.
                    </p>
                  )}

                  {dpRequired && dpStatus === 'pending_verification' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                      <span>
                        Bukti DP ({order.dp_payment_method ? DP_PAYMENT_METHOD_LABELS[order.dp_payment_method] : '—'}) telah diunggah dan sedang <strong>menunggu verifikasi Admin</strong>.
                      </span>
                      {order.dp_proof_storage_path && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void handlePreviewOwnProof(order)}
                          disabled={loadingPreview}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Lihat Bukti</span>
                        </Button>
                      )}
                    </div>
                  )}

                  {dpRequired && dpStatus === 'verified' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#5B8C68]/40 bg-[#E8F0E8] p-3 text-[#245C43]">
                      <span className="font-semibold">
                        DP 70% sebesar {formatRupiah(dpAmount)} sudah terverifikasi Admin. Driver dapat membeli dan mengantarkan pesanan Anda.
                      </span>
                      {order.dp_proof_storage_path && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void handlePreviewOwnProof(order)}
                          disabled={loadingPreview}
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Lihat Bukti</span>
                        </Button>
                      )}
                    </div>
                  )}

                  {dpRequired && dpStatus === 'rejected' && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800 space-y-1">
                      <p className="font-bold">Bukti DP ditolak oleh Admin</p>
                      <p>
                        Alasan: {order.dp_rejection_reason || 'Mohon unggah ulang bukti transfer yang jelas.'}
                      </p>
                    </div>
                  )}

                  {canPayDp && activeDpOrderId !== order.id && (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleOpenDpForm(order)}
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {dpStatus === 'rejected'
                          ? 'Unggah Ulang Bukti DP 70%'
                          : `Bayar & Unggah Bukti DP (${formatRupiah(dpAmount)})`}
                      </span>
                    </Button>
                  )}

                  {/* Inline DP Upload Form */}
                  {canPayDp && activeDpOrderId === order.id && (
                    <div className="rounded-xl border border-[#245C43]/30 bg-white p-4 space-y-4">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-bold text-[#26352C]">
                          Pembayaran DP 70% — {formatRupiah(dpAmount)}
                        </p>
                        <button
                          type="button"
                          onClick={() => setActiveDpOrderId(null)}
                          className="rounded-lg p-1 text-[#788278] hover:bg-[#F8F5EC] cursor-pointer"
                          aria-label="Tutup form pembayaran DP"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={dpMethod === 'bank_transfer' ? 'default' : 'outline'}
                          onClick={() => setDpMethod('bank_transfer')}
                        >
                          <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Transfer Bank</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={dpMethod === 'qris' ? 'default' : 'outline'}
                          onClick={() => setDpMethod('qris')}
                        >
                          <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>QRIS</span>
                        </Button>
                      </div>

                      {dpMethod === 'bank_transfer' ? (
                        hasBankConfig && paymentSettings ? (
                          <div className="rounded-lg border border-[#DCE5DC] bg-[#F8F5EC] p-3 text-xs space-y-1">
                            <p className="font-semibold text-[#26352C]">
                              Instruksi Transfer Bank Resmi JEKIY:
                            </p>
                            <p>
                              Bank: <strong>{paymentSettings.bank_name}</strong>
                            </p>
                            <p className="tabular-nums">
                              No. Rekening: <strong className="font-mono">{paymentSettings.account_number}</strong>
                            </p>
                            <p>
                              Atas Nama: <strong>{paymentSettings.account_holder}</strong>
                            </p>
                            <p className="pt-1 text-[#245C43] font-bold tabular-nums">
                              Nominal DP tepat: {formatRupiah(dpAmount)}
                            </p>
                          </div>
                        ) : (
                          <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-900">
                            Rekening tujuan transfer belum diatur oleh Admin JEKIY. Silakan hubungi Admin melalui WhatsApp.
                          </p>
                        )
                      ) : hasQrisConfig && qrisSignedUrl ? (
                        <div className="rounded-lg border border-[#DCE5DC] bg-[#F8F5EC] p-3 text-xs space-y-2">
                          <p className="font-semibold text-[#26352C]">
                            Pindai QRIS Resmi {paymentSettings?.qris_merchant_name || 'JEKIY'}:
                          </p>
                          <img
                            src={qrisSignedUrl}
                            alt="QRIS Pembayaran DP JEKIY"
                            className="mx-auto max-h-64 rounded-lg border border-[#DCE5DC] bg-white p-2 object-contain"
                          />
                          <p className="text-center text-[#245C43] font-bold tabular-nums">
                            Nominal DP tepat: {formatRupiah(dpAmount)}
                          </p>
                          {paymentSettings?.qris_instructions && (
                            <p className="text-[11px] text-[#788278]">
                              {paymentSettings.qris_instructions}
                            </p>
                          )}
                        </div>
                      ) : (
                        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-[11px] text-amber-900">
                          QRIS belum diaktifkan oleh Admin JEKIY. Silakan gunakan metode Transfer Bank.
                        </p>
                      )}

                      <div className="space-y-2">
                        <label
                          htmlFor={`dp-proof-${order.id}`}
                          className="block text-[11px] font-semibold text-[#26352C]"
                        >
                          Unggah Bukti Pembayaran (JPG, PNG, WebP, atau PDF — maks. 5 MB)
                        </label>
                        <input
                          id={`dp-proof-${order.id}`}
                          type="file"
                          accept="image/jpeg,image/png,image/webp,application/pdf"
                          onChange={(e) => setDpFile(e.target.files?.[0] ?? null)}
                          className="block w-full text-xs text-[#26352C] file:mr-3 file:rounded-lg file:border-0 file:bg-[#E8F0E8] file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-[#245C43] hover:file:bg-[#DCE5DC]"
                        />
                        <Input
                          value={dpNote}
                          onChange={(e) => setDpNote(e.target.value)}
                          placeholder="Catatan opsional (misal: transfer dari bank atas nama Budi)"
                          className="h-9 text-xs"
                        />
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => void handleSubmitDpProof(order)}
                          disabled={submittingDp || !dpFile}
                        >
                          {submittingDp ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>
                            {submittingDp ? 'Mengunggah...' : 'Kirim Bukti DP untuk Diverifikasi'}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setActiveDpOrderId(null)}
                          disabled={submittingDp}
                        >
                          Batal
                        </Button>
                      </div>
                      <p className="text-[11px] text-[#788278]">
                        Setelah bukti diunggah, status menjadi <strong>DP Menunggu Verifikasi</strong> sampai Admin memvalidasi dana masuk.
                      </p>
                    </div>
                  )}
                </div>

                {/* Stops & Items */}
                {isJastip ? (
                  <div className="rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-xs space-y-2.5">
                    <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                      <Package className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                      <span>Daftar Barang Titipan ({jastipItems.length})</span>
                    </p>
                    {jastipItems.length === 0 ? (
                      <p className="text-[#788278]">Tidak ada daftar barang tercatat.</p>
                    ) : (
                      <ul className="divide-y divide-[#DCE5DC]/70">
                        {jastipItems.map((item) => (
                          <li
                            key={item.id}
                            className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-start sm:justify-between"
                          >
                            <div className="space-y-0.5 min-w-0">
                              <p className="font-semibold text-[#26352C]">
                                {item.item_order}. {item.item_name}{' '}
                                <span className="font-normal text-[#788278]">
                                  (minta ×{item.quantity})
                                </span>
                              </p>
                              {item.item_notes && (
                                <p className="text-[11px] text-[#788278]">
                                  Catatan Anda: {item.item_notes}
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
                                    <span className="text-[#26352C] tabular-nums">
                                      Ditemukan ×{item.found_quantity} @{' '}
                                      {formatRupiah(item.actual_unit_price)}
                                    </span>
                                  )}
                              </div>
                              {item.driver_item_note && (
                                <p className="text-[11px] text-[#5B8C68]">
                                  Catatan driver: {item.driver_item_note}
                                </p>
                              )}
                            </div>

                            <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-end tabular-nums">
                              <span className="font-bold text-[#26352C]">
                                {item.availability_status === 'pending'
                                  ? '—'
                                  : item.availability_status === 'unavailable'
                                    ? 'Rp0'
                                    : formatRupiah(item.actual_line_total)}
                              </span>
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
                                >
                                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Foto Referensi</span>
                                </Button>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3 text-xs">
                      <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                        <Store className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                        <span>Mitra UMKM ({order.order_stops.length})</span>
                      </p>
                      <ul className="mt-1.5 space-y-1 text-[#788278]">
                        {order.order_stops.map((stop) => (
                          <li key={stop.id}>
                            {stop.pickup_order}.{' '}
                            <strong className="text-[#26352C]">{stop.umkm_name_snapshot}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="rounded-xl border border-[#DCE5DC] bg-white p-3 text-xs">
                      <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                        <Package className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                        <span>Item Produk ({order.order_items.length})</span>
                      </p>
                      {order.order_items.length === 0 ? (
                        <p className="mt-1.5 text-[#788278]">Sesuai pesanan produk tercatat.</p>
                      ) : (
                        <ul className="mt-1.5 space-y-1 text-[#788278] tabular-nums">
                          {order.order_items.map((item) => (
                            <li key={item.id} className="flex justify-between gap-2">
                              <span className="text-[#26352C]">
                                {item.item_name_snapshot} ×{item.quantity}
                              </span>
                              <span>{formatRupiah(item.line_total)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                )}

                {/* DP Verification Log */}
                {dpLogsResult?.tableAvailable && dpLogs.length > 0 && (
                  <div className="border-t border-[#DCE5DC] pt-3 text-xs">
                    <p className="font-semibold text-[#26352C]">Riwayat Verifikasi DP</p>
                    <ul className="mt-1.5 space-y-1 text-[11px] text-[#788278]">
                      {dpLogs.slice(0, 5).map((log) => (
                        <li
                          key={log.id}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            <strong className="text-[#26352C]">
                              {DP_EVENT_LABELS[log.event_type]}
                            </strong>
                            {log.notes ? ` — ${log.notes}` : ''}
                          </span>
                          <span className="tabular-nums text-[10px]">
                            {new Date(log.created_at).toLocaleString('id-ID')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Activity Log Preview */}
                {activityResult?.tableAvailable && logs.length > 0 && (
                  <div className="border-t border-[#DCE5DC] pt-3 text-xs">
                    <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                      <Clock className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                      <span>Riwayat Aktivitas</span>
                    </p>
                    <ul className="mt-2 space-y-1 text-[11px] text-[#788278]">
                      {logs.slice(0, 6).map((log) => (
                        <li
                          key={log.id}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            <strong className="text-[#26352C]">
                              {ORDER_ACTIVITY_LABELS[log.activity_type] ?? log.activity_type}
                            </strong>
                            {log.notes ? ` — ${log.notes}` : ''}
                          </span>
                          <span className="tabular-nums text-[10px]">
                            {new Date(log.created_at).toLocaleString('id-ID')}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </Card>
            );
          })
        )}
      </section>

      {/* Signed-URL Proof Preview Modal */}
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
                  File bukti berupa PDF. Klik tautan di bawah untuk membuka (tautan berlaku 5 menit).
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
