import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Copy,
  Crosshair,
  Loader2,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  Route as RouteIcon,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import { usePublicUmkm } from '@/src/hooks/usePublicUmkm';
import { calculateDpBreakdown, DP_THRESHOLD_AMOUNT } from '@/src/lib/dp';
import { ORDER_STATUS_LABELS } from '@/src/lib/orderStatus';
import {
  buildAdminWhatsAppUrl,
  calculateShippingBreakdown,
  DEFAULT_SHIPPING_TARIFF,
  formatDistanceKm,
  type ShippingTariff,
} from '@/src/lib/shipping';
import { formatRupiah } from '@/src/lib/utils';
import { evaluateServiceAreaForPoint } from '@/src/lib/serviceArea';
import { fetchServiceAreas } from '@/src/services/jastipService';
import type { OrderWithDetails, ServiceAreaRow } from '@/src/types';
import {
  reverseGeocode,
  searchPlacesInKotagajah,
} from '@/src/services/geocodingService';
import {
  calculateOsmRoadRoute,
  type RouteCalculationResult,
} from '@/src/services/routingService';
import {
  createOrderDraftInSupabase,
  dispatchOrderToNearestDriver,
  fetchShippingSettings,
  type AutoDispatchResult,
} from '@/src/services/shippingService';
import {
  ShippingRouteMap,
  type RouteMapStop,
} from '@/src/components/shipping/ShippingRouteMap';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

interface SelectedCartLine {
  umkmId: string;
  menuId: string;
  name: string;
  price: number;
  quantity: number;
}

export function ShippingCalculatorPage() {
  const [searchParams] = useSearchParams();
  const { user, profile } = useAuth();
  const { items: publicUmkm, loading: loadingUmkm } = usePublicUmkm();

  const [tariff, setTariff] = useState<ShippingTariff>(DEFAULT_SHIPPING_TARIFF);
  const [tariffSource, setTariffSource] = useState<'supabase' | 'default'>('default');
  const [ordersTableAvailable, setOrdersTableAvailable] = useState(false);
  const [serviceAreas, setServiceAreas] = useState<ServiceAreaRow[]>([]);

  // Ordered UMKM pickup stops (by business.id)
  const [selectedUmkmIds, setSelectedUmkmIds] = useState<string[]>([]);
  const [pickToAddId, setPickToAddId] = useState('');

  // Required menu cart lines for regular orders (subtotal is strictly derived from items)
  const [cartLines, setCartLines] = useState<SelectedCartLine[]>([]);

  // Buyer delivery details
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryLat, setDeliveryLat] = useState<number | null>(null);
  const [deliveryLng, setDeliveryLng] = useState<number | null>(null);
  const [notes, setNotes] = useState('');

  // Map search & reverse geocoding states
  const [addressQuery, setAddressQuery] = useState('');
  const [searchingAddress, setSearchingAddress] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [locatingDevice, setLocatingDevice] = useState(false);
  const [reverseLoading, setReverseLoading] = useState(false);
  const reverseAbortRef = useRef<AbortController | null>(null);

  // Routing calculation state
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeResult, setRouteResult] = useState<RouteCalculationResult | null>(null);
  const routeAbortRef = useRef<AbortController | null>(null);

  // Save / auto-dispatch order state
  const [savingOrder, setSavingOrder] = useState(false);
  const [retryingDispatch, setRetryingDispatch] = useState(false);
  const [savedOrderCode, setSavedOrderCode] = useState<string | null>(null);
  const [savedOrder, setSavedOrder] = useState<OrderWithDetails | null>(null);
  const [dispatchOutcome, setDispatchOutcome] = useState<AutoDispatchResult | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const saveOrderLockRef = useRef(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [res, areasRes] = await Promise.all([
        fetchShippingSettings(),
        fetchServiceAreas(),
      ]);
      if (!active) return;
      setTariff(res.tariff);
      setTariffSource(res.source);
      setOrdersTableAvailable(res.tableAvailable);
      setServiceAreas(areasRes.areas);
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (profile?.full_name && !customerName) {
      setCustomerName(profile.full_name);
    }
    if (profile?.phone && !customerPhone) {
      setCustomerPhone(profile.phone);
    }
  }, [profile, customerName, customerPhone]);

  // Pre-select UMKM from ?umkm=<slug> query param
  useEffect(() => {
    if (publicUmkm.length === 0) return;
    const slugParam = searchParams.get('umkm');
    if (slugParam && selectedUmkmIds.length === 0) {
      const found = publicUmkm.find((u) => u.business.slug === slugParam);
      if (found) {
        setSelectedUmkmIds([found.business.id]);
      }
    }
    if (!pickToAddId) {
      const available = publicUmkm.find((u) => !selectedUmkmIds.includes(u.business.id));
      if (available) setPickToAddId(available.business.id);
    }
  }, [publicUmkm, searchParams, selectedUmkmIds, pickToAddId]);

  useEffect(() => {
    return () => {
      reverseAbortRef.current?.abort();
      routeAbortRef.current?.abort();
    };
  }, []);

  const selectedStops = useMemo(() => {
    return selectedUmkmIds
      .map((id) => publicUmkm.find((u) => u.business.id === id))
      .filter((entry): entry is (typeof publicUmkm)[number] => Boolean(entry));
  }, [selectedUmkmIds, publicUmkm]);

  const mapStops: RouteMapStop[] = useMemo(
    () =>
      selectedStops.map((entry, idx) => ({
        id: entry.business.id,
        label: entry.business.name,
        address: entry.location.address,
        latitude: entry.location.latitude,
        longitude: entry.location.longitude,
        orderNumber: idx + 1,
      })),
    [selectedStops]
  );

  // Compute product subtotal strictly from selected catalog menu items
  const cartSubtotal = useMemo(
    () =>
      cartLines.reduce(
        (sum, item) => sum + Math.round(item.price) * Math.floor(item.quantity),
        0
      ),
    [cartLines]
  );

  const effectiveProductSubtotal = cartSubtotal;

  const dpPreview = useMemo(
    () =>
      calculateDpBreakdown(
        effectiveProductSubtotal,
        routeResult?.status === 'calculated' && routeResult.totalDistanceKm !== null
          ? calculateShippingBreakdown({
              routeDistanceKm: routeResult.totalDistanceKm,
              totalUmkm: Math.max(1, selectedStops.length),
              productSubtotal: effectiveProductSubtotal,
              tariff,
            }).ok
            ? (
                calculateShippingBreakdown({
                  routeDistanceKm: routeResult.totalDistanceKm,
                  totalUmkm: Math.max(1, selectedStops.length),
                  productSubtotal: effectiveProductSubtotal,
                  tariff,
                }) as { ok: true; breakdown: { totalShippingFee: number } }
              ).breakdown.totalShippingFee
            : null
          : null
      ),
    [effectiveProductSubtotal, routeResult, selectedStops.length, tariff]
  );

  // Automatic OSRM OpenStreetMap road routing whenever stops or buyer pin change
  const runRoadRouting = useCallback(async () => {
    routeAbortRef.current?.abort();
    setSavedOrderCode(null);
    setSavedOrder(null);

    if (selectedStops.length === 0) {
      setRouteResult(null);
      setRouteLoading(false);
      return;
    }

    if (deliveryLat === null || deliveryLng === null) {
      setRouteResult({
        status: 'missing_coordinates',
        message:
          'Klik peta atau gunakan GPS untuk menentukan titik pengantaran pembeli agar ongkir dapat dihitung.',
      });
      setRouteLoading(false);
      return;
    }

    const controller = new AbortController();
    routeAbortRef.current = controller;
    setRouteLoading(true);

    try {
      const result = await calculateOsmRoadRoute(
        selectedStops.map((s) => ({
          latitude: s.location.latitude,
          longitude: s.location.longitude,
          label: s.business.name,
        })),
        {
          latitude: deliveryLat,
          longitude: deliveryLng,
          label: deliveryAddress.trim() || 'Alamat Pembeli',
        },
        controller.signal
      );
      if (controller.signal.aborted) return;
      setRouteResult(result);
    } catch {
      if (controller.signal.aborted) return;
      setRouteResult({
        status: 'failed',
        message:
          'Ongkir belum dapat dihitung karena layanan rute jalan terganggu. Silakan konfirmasi melalui Admin JEKIY.',
      });
    } finally {
      if (!controller.signal.aborted) {
        setRouteLoading(false);
      }
    }
  }, [selectedStops, deliveryLat, deliveryLng, deliveryAddress]);

  useEffect(() => {
    void runRoadRouting();
  }, [selectedStops, deliveryLat, deliveryLng]); // eslint-disable-line react-hooks/exhaustive-deps

  const shippingResult = useMemo(() => {
    if (!routeResult) {
      return calculateShippingBreakdown({
        routeDistanceKm: null,
        totalUmkm: Math.max(1, selectedStops.length),
        productSubtotal: effectiveProductSubtotal,
        tariff,
        unavailableReason: 'missing_coordinates',
      });
    }

    if (routeResult.status !== 'calculated') {
      return calculateShippingBreakdown({
        routeDistanceKm: null,
        totalUmkm: Math.max(1, selectedStops.length),
        productSubtotal: effectiveProductSubtotal,
        tariff,
        unavailableReason:
          routeResult.status === 'missing_coordinates'
            ? 'missing_coordinates'
            : 'routing_failed',
      });
    }

    return calculateShippingBreakdown({
      routeDistanceKm: routeResult.totalDistanceKm,
      totalUmkm: selectedStops.length,
      productSubtotal: effectiveProductSubtotal,
      tariff,
    });
  }, [routeResult, selectedStops.length, effectiveProductSubtotal, tariff]);

  const activeServiceAreas = useMemo(
    () => serviceAreas.filter((a) => a.is_active),
    [serviceAreas]
  );

  const deliveryAreaCheck = useMemo(
    () =>
      activeServiceAreas.length > 0 && deliveryLat !== null && deliveryLng !== null
        ? evaluateServiceAreaForPoint(deliveryLat, deliveryLng, activeServiceAreas)
        : null,
    [activeServiceAreas, deliveryLat, deliveryLng]
  );

  const handlePickBuyerPoint = useCallback(async (lat: number, lng: number) => {
    setDeliveryLat(lat);
    setDeliveryLng(lng);
    setAddressError(null);
    setActionError(null);

    reverseAbortRef.current?.abort();
    const controller = new AbortController();
    reverseAbortRef.current = controller;
    setReverseLoading(true);

    try {
      const res = await reverseGeocode(lat, lng, controller.signal);
      if (controller.signal.aborted) return;
      setDeliveryAddress(res.address);
    } catch {
      if (controller.signal.aborted) return;
      setAddressError(
        'Alamat otomatis belum ditemukan. Koordinat tetap tersimpan—silakan ketik alamat secara manual.'
      );
    } finally {
      if (!controller.signal.aborted) setReverseLoading(false);
    }
  }, []);

  const handleSearchBuyerAddress = async () => {
    setAddressError(null);
    if (addressQuery.trim().length < 3) {
      setAddressError('Masukkan minimal 3 karakter untuk mencari alamat.');
      return;
    }
    setSearchingAddress(true);
    try {
      const results = await searchPlacesInKotagajah(addressQuery.trim());
      if (results.length === 0) {
        setAddressError('Alamat tidak ditemukan. Silakan klik titik langsung di peta.');
        return;
      }
      const top = results[0];
      setDeliveryLat(Number(top.latitude.toFixed(6)));
      setDeliveryLng(Number(top.longitude.toFixed(6)));
      setDeliveryAddress(top.subtitle || top.displayName);
    } catch (err) {
      setAddressError(err instanceof Error ? err.message : 'Gagal mencari alamat.');
    } finally {
      setSearchingAddress(false);
    }
  };

  const handleUseDeviceGps = () => {
    setAddressError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setAddressError('Browser Anda tidak mendukung deteksi lokasi perangkat.');
      return;
    }
    setLocatingDevice(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocatingDevice(false);
        void handlePickBuyerPoint(
          Number(pos.coords.latitude.toFixed(6)),
          Number(pos.coords.longitude.toFixed(6))
        );
      },
      () => {
        setLocatingDevice(false);
        setAddressError(
          'Izin lokasi perangkat tidak tersedia. Silakan klik alamat Anda pada peta.'
        );
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleAddStop = () => {
    if (!pickToAddId || selectedUmkmIds.includes(pickToAddId)) return;
    const nextIds = [...selectedUmkmIds, pickToAddId];
    setSelectedUmkmIds(nextIds);
    const nextAvailable = publicUmkm.find((u) => !nextIds.includes(u.business.id));
    setPickToAddId(nextAvailable?.business.id ?? '');
  };

  const handleRemoveStop = (umkmId: string) => {
    setSelectedUmkmIds((prev) => prev.filter((id) => id !== umkmId));
    setCartLines((prev) => prev.filter((line) => line.umkmId !== umkmId));
  };

  const handleMoveStop = (index: number, direction: -1 | 1) => {
    setSelectedUmkmIds((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const adjustMenuQuantity = (
    umkmId: string,
    menuId: string,
    name: string,
    price: number,
    delta: number
  ) => {
    setCartLines((prev) => {
      const idx = prev.findIndex((i) => i.umkmId === umkmId && i.menuId === menuId);
      if (idx === -1) {
        if (delta <= 0) return prev;
        return [...prev, { umkmId, menuId, name, price, quantity: delta }];
      }
      const nextQty = prev[idx].quantity + delta;
      if (nextQty <= 0) {
        return prev.filter((_, i) => i !== idx);
      }
      const copy = [...prev];
      copy[idx] = { ...copy[idx], quantity: nextQty };
      return copy;
    });
  };

  const itemsSummaryText = useMemo(() => {
    if (cartLines.length === 0) return '';
    return cartLines.map((l) => `${l.name} x${l.quantity}`).join(', ');
  }, [cartLines]);

  const whatsAppUrl = useMemo(
    () =>
      buildAdminWhatsAppUrl({
        adminWhatsappNumber: tariff.adminWhatsappNumber,
        orderCode: savedOrderCode,
        customerName,
        deliveryAddress,
        stops: selectedStops.map((s) => ({
          name: s.business.name,
          address: s.location.address,
        })),
        itemsSummary: itemsSummaryText,
        productSubtotal: effectiveProductSubtotal,
        shippingResult,
        notes,
      }),
    [
      tariff.adminWhatsappNumber,
      savedOrderCode,
      customerName,
      deliveryAddress,
      selectedStops,
      itemsSummaryText,
      effectiveProductSubtotal,
      shippingResult,
      notes,
    ]
  );

  const handleCopySummary = async () => {
    setActionError(null);
    const summaryLines = [
      `JEKIY — Estimasi Pesanan & Ongkir${savedOrderCode ? ` (${savedOrderCode})` : ''}`,
      `Nama: ${customerName || '-'}`,
      `Alamat Pengantaran: ${deliveryAddress || '-'}`,
      `UMKM (${selectedStops.length}): ${selectedStops.map((s, i) => `${i + 1}. ${s.business.name}`).join(' → ')}`,
      `Total Produk: ${formatRupiah(effectiveProductSubtotal)}`,
      shippingResult.ok
        ? `Estimasi Jarak Rute: ${formatDistanceKm(shippingResult.breakdown.routeDistanceKm)} | Total Ongkir: ${formatRupiah(shippingResult.breakdown.totalShippingFee)} | Total Estimasi Bayar: ${formatRupiah(shippingResult.breakdown.totalEstimatedPayment)}`
        : 'Status Ongkir: Belum dapat dihitung otomatis — mohon konfirmasi Admin.',
    ].join('\n');

    try {
      await navigator.clipboard.writeText(summaryLines);
      setActionFeedback('Ringkasan estimasi disalin ke clipboard.');
    } catch {
      setActionError('Gagal menyalin ringkasan. Silakan salin manual.');
    }
  };

  const handleSaveOrderDraft = async () => {
    if (saveOrderLockRef.current) return;
    if (savedOrderCode) {
      setActionFeedback(
        `Draf pesanan ${savedOrderCode} sudah tersimpan. Tidak dibuat pesanan ganda.`
      );
      return;
    }

    setActionError(null);
    setActionFeedback(null);

    if (!user) {
      setActionError('Silakan masuk terlebih dahulu untuk menyimpan draf pesanan ke akun Anda.');
      return;
    }
    if (selectedStops.length === 0) {
      setActionError('Pilih minimal satu Mitra UMKM JEKIY.');
      return;
    }
    const resolvedCustomerName = customerName.trim() || user.email || 'Pelanggan JEKIY';
    if (resolvedCustomerName.length < 2) {
      setActionError('Nama penerima minimal 2 karakter.');
      return;
    }
    if (deliveryLat === null || deliveryLng === null) {
      setActionError(
        'Tentukan titik pengantaran pada peta (atau tekan GPS) agar area layanan dan ongkir dapat divalidasi.'
      );
      return;
    }
    if (deliveryAddress.trim().length < 5) {
      setActionError('Lengkapi alamat pengantaran (minimal 5 karakter).');
      return;
    }
    if (deliveryAreaCheck && !deliveryAreaCheck.inside) {
      setActionError(
        `Titik pengantaran berada di luar area layanan aktif${deliveryAreaCheck.nearestArea ? ` (${deliveryAreaCheck.nearestArea.name}, radius ${deliveryAreaCheck.nearestArea.radius_km} km)` : ''}. Silakan pilih lokasi di dalam area layanan atau hubungi Admin melalui WhatsApp.`
      );
      return;
    }
    if (routeLoading) {
      setActionError('Tunggu hingga perhitungan jarak rute dan ongkir selesai.');
      return;
    }
    if (!shippingResult.ok || routeResult?.status !== 'calculated') {
      setActionError(
        'Ongkir belum berhasil dihitung otomatis. Pastikan titik pengantaran valid agar rute jalan dapat dihitung, atau hubungi Admin melalui WhatsApp.'
      );
      return;
    }
    if (cartLines.length === 0) {
      setActionError(
        'Pilih minimal satu produk dari menu UMKM sebelum melakukan checkout pesanan reguler. Untuk barang tanpa katalog, gunakan fitur Titip Beli / Jastip Custom.'
      );
      return;
    }
    if (
      cartLines.some(
        (line) => !Number.isFinite(line.price) || line.price < 0 || line.quantity < 1
      )
    ) {
      setActionError('Terdapat item keranjang dengan harga atau jumlah tidak valid.');
      return;
    }
    if (effectiveProductSubtotal <= 0) {
      setActionError('Total harga produk dari keranjang wajib lebih dari Rp0.');
      return;
    }

    saveOrderLockRef.current = true;
    setSavingOrder(true);
    try {
      const created = await createOrderDraftInSupabase({
        customerId: user.id,
        customerName: customerName.trim() || user.email || 'Pelanggan JEKIY',
        customerPhone,
        deliveryAddress,
        deliveryLatitude: deliveryLat,
        deliveryLongitude: deliveryLng,
        notes,
        routingStatus: 'calculated',
        routingProvider: routeResult.provider,
        routeDistanceKm: routeResult.totalDistanceKm,
        routeDurationMinutes: routeResult.totalDurationMinutes,
        productSubtotal: effectiveProductSubtotal,
        stops: selectedStops.map((s, idx) => ({
          umkmId: s.business.id,
          pickupOrder: idx + 1,
          umkmNameSnapshot: s.business.name,
          locationAddressSnapshot: s.location.address,
          locationLatSnapshot: s.location.latitude,
          locationLngSnapshot: s.location.longitude,
        })),
        items: cartLines.map((line) => ({
          umkmId: line.umkmId,
          menuId: line.menuId,
          itemNameSnapshot: line.name,
          unitPriceSnapshot: line.price,
          quantity: line.quantity,
        })),
      });
      setSavedOrderCode(created.order_code);
      setSavedOrder(created);
      setDispatchOutcome(created.autoDispatchResult);
      const statusText = ORDER_STATUS_LABELS[created.status] ?? created.status;
      const outcome = created.autoDispatchResult;
      if (
        outcome.status === 'rpc_missing' ||
        outcome.status === 'rpc_error' ||
        outcome.status === 'skipped_legacy_status'
      ) {
        setActionError(
          `Pesanan ${created.order_code} tersimpan, namun auto-dispatch driver tidak berjalan: ${outcome.errorMessage ?? 'Terjadi kesalahan saat memanggil dispatch_order_to_nearest_driver.'}`
        );
      } else if (outcome.status === 'offered' || created.status === 'awaiting_driver_acceptance') {
        setActionFeedback(
          `Pesanan ${created.order_code} berhasil dibuat dan penawaran otomatis langsung dikirim ke driver terdekat (${statusText}) tanpa menunggu konfirmasi Admin.`
        );
      } else if (outcome.status === 'no_driver' || created.status === 'waiting_driver') {
        setActionFeedback(
          `Pesanan ${created.order_code} berhasil dibuat dan masuk antrean (${statusText}). Belum ada driver online yang tersedia saat ini — Admin JEKIY telah menerima notifikasi pengecualian.`
        );
      } else {
        setActionFeedback(
          `Pesanan ${created.order_code} berhasil dibuat! Status saat ini: ${statusText}. Pantau perkembangan & pembayaran DP di halaman Pelanggan.`
        );
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Gagal membuat pesanan.');
    } finally {
      setSavingOrder(false);
      saveOrderLockRef.current = false;
    }
  };

  const handleRetryAutoDispatch = async () => {
    if (!savedOrder || retryingDispatch) return;
    setRetryingDispatch(true);
    setActionError(null);
    setActionFeedback(null);
    try {
      const res = await dispatchOrderToNearestDriver(savedOrder.id);
      setSavedOrder(res.order);
      if (!res.migration011Available) {
        const msg =
          'Fungsi RPC dispatch_order_to_nearest_driver belum tersedia di database Supabase. Pastikan migration 011 dan 012 sudah dijalankan.';
        setDispatchOutcome({ status: 'rpc_missing', errorMessage: msg });
        setActionError(msg);
      } else if (res.order.status === 'awaiting_driver_acceptance') {
        setDispatchOutcome({
          status: 'offered',
          driverId: res.order.driver_id,
          attemptCount: res.order.dispatch_attempt_count ?? 0,
          expiresAt: res.order.dispatch_offer_expires_at ?? null,
        });
        setActionFeedback(
          `Penawaran otomatis berhasil dikirim ke driver terdekat untuk ${res.order.order_code}.`
        );
      } else if (res.order.status === 'awaiting_admin_confirmation') {
        const msg =
          'Database masih mengembalikan status awaiting_admin_confirmation. Periksa trigger compute_order_shipping_fields() pada migration 011 & 012.';
        setDispatchOutcome({ status: 'skipped_legacy_status', errorMessage: msg });
        setActionError(msg);
      } else {
        setDispatchOutcome({
          status: 'no_driver',
          driverId: res.order.driver_id,
          attemptCount: res.order.dispatch_attempt_count ?? 0,
          expiresAt: null,
        });
        setActionFeedback(
          `Pencarian ulang selesai untuk ${res.order.order_code}. Saat ini belum ada driver online tersedia — Admin telah diberitahu.`
        );
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal menjalankan ulang pencarian driver otomatis.';
      setDispatchOutcome({ status: 'rpc_error', errorMessage: msg });
      setActionError(msg);
    } finally {
      setRetryingDispatch(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/jelajah"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#245C43] hover:underline underline-offset-4"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Peta UMKM</span>
        </Link>
        {tariffSource === 'default' && (
          <span className="text-[11px] font-medium text-[#8F5B00]">
            Tarif default aktif (tabel pengaturan ongkir belum dimigrasi)
          </span>
        )}
      </div>

      <div className="mt-4">
        <p className="text-xs font-semibold text-[#5B8C68]">Kalkulator Ongkir &amp; Rute Pengantaran</p>
        <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
          Hitung Ongkir Per Kilometer
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-[#788278]">
          Pilih satu atau beberapa Mitra UMKM JEKIY, tentukan titik alamat pengantaran pada peta, lalu lihat estimasi jarak rute jalan dan rincian ongkir otomatis.
        </p>
      </div>

      {actionError && (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      )}

      {actionFeedback && (
        <div
          role="status"
          className="mt-5 flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionFeedback}</span>
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-12 lg:items-start">
        {/* Left column: stops, menus, route map, delivery address */}
        <div className="space-y-6 lg:col-span-7">
          {/* 1. UMKM Pickup Sequence */}
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold text-[#26352C]">
                1. Pilih UMKM &amp; Urutan Penjemputan
              </h2>
              <span className="text-xs text-[#788278] tabular-nums">
                {selectedStops.length} UMKM dipilih
              </span>
            </div>

            {loadingUmkm ? (
              <div className="h-12 animate-pulse rounded-xl bg-[#E8F0E8]" />
            ) : (
              <div className="flex flex-col gap-2 sm:flex-row">
                <select
                  value={pickToAddId}
                  onChange={(e) => setPickToAddId(e.target.value)}
                  aria-label="Pilih Mitra UMKM JEKIY"
                  className="h-10 flex-1 rounded-xl border border-[#DCE5DC] bg-white px-3 text-xs sm:text-sm text-[#26352C]"
                >
                  <option value="">-- Pilih Mitra UMKM JEKIY --</option>
                  {publicUmkm
                    .filter((u) => !selectedUmkmIds.includes(u.business.id))
                    .map((u) => (
                      <option key={u.business.id} value={u.business.id}>
                        {u.business.name} — {u.location.label}
                      </option>
                    ))}
                </select>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleAddStop}
                  disabled={!pickToAddId}
                  className="h-10"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Tambah UMKM</span>
                </Button>
              </div>
            )}

            {selectedStops.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[#DCE5DC] bg-[#F8F5EC]/60 p-4 text-xs text-[#788278]">
                Belum ada UMKM dipilih. Tambahkan satu atau beberapa UMKM untuk menghitung jarak rute jalan driver.
              </p>
            ) : (
              <div className="space-y-3">
                {selectedStops.map((entry, idx) => (
                  <div
                    key={entry.business.id}
                    className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/55 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5">
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#245C43] text-xs font-bold text-white tabular-nums">
                          {idx + 1}
                        </span>
                        <div>
                          <p className="text-sm font-bold text-[#26352C]">
                            {entry.business.name}
                          </p>
                          <p className="text-[11px] text-[#788278]">
                            {entry.location.address}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleMoveStop(idx, -1)}
                          disabled={idx === 0}
                          aria-label="Naikkan urutan penjemputan"
                          className="rounded-lg p-1 text-[#788278] hover:bg-white disabled:opacity-35 cursor-pointer"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveStop(idx, 1)}
                          disabled={idx === selectedStops.length - 1}
                          aria-label="Turunkan urutan penjemputan"
                          className="rounded-lg p-1 text-[#788278] hover:bg-white disabled:opacity-35 cursor-pointer"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveStop(entry.business.id)}
                          aria-label={`Hapus ${entry.business.name}`}
                          className="rounded-lg p-1 text-[#788278] hover:bg-red-50 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {entry.business.menu.length > 0 ? (
                      <div className="border-t border-[#DCE5DC]/80 pt-2 space-y-1.5">
                        {entry.business.menu.map((menu) => {
                          const qty =
                            cartLines.find(
                              (l) => l.umkmId === entry.business.id && l.menuId === menu.id
                            )?.quantity ?? 0;
                          return (
                            <div
                              key={menu.id}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-medium text-[#26352C]">{menu.name}</span>
                                <span className="ml-2 text-[#245C43] font-semibold tabular-nums">
                                  {formatRupiah(menu.price)}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    adjustMenuQuantity(
                                      entry.business.id,
                                      menu.id,
                                      menu.name,
                                      menu.price,
                                      -1
                                    )
                                  }
                                  disabled={qty === 0}
                                  aria-label={`Kurangi ${menu.name}`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#DCE5DC] bg-white disabled:opacity-35 cursor-pointer"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="w-5 text-center font-semibold tabular-nums">
                                  {qty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    adjustMenuQuantity(
                                      entry.business.id,
                                      menu.id,
                                      menu.name,
                                      menu.price,
                                      1
                                    )
                                  }
                                  aria-label={`Tambah ${menu.name}`}
                                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#DCE5DC] bg-white cursor-pointer"
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="border-t border-[#DCE5DC]/80 pt-2 text-[11px] text-[#4A5A50]">
                        UMKM ini belum memiliki daftar menu katalog. Untuk memesan barang di luar katalog, gunakan{' '}
                        <Link to="/jastip" className="font-semibold text-[#245C43] underline underline-offset-2">
                          Titip Beli / Jastip Custom
                        </Link>
                        .
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {selectedStops.length > 0 && cartLines.length === 0 && (
              <div
                role="status"
                className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-bold">Keranjang produk masih kosong</p>
                  <p className="text-[11px] leading-relaxed text-amber-900">
                    Pesanan reguler wajib memilih minimal satu produk dari menu UMKM di atas. Subtotal dihitung otomatis dari item dan kuantitas yang dipilih. Untuk belanja bebas di luar katalog, gunakan{' '}
                    <Link to="/jastip" className="font-bold text-[#245C43] underline underline-offset-2">
                      Titip Beli / Jastip Custom
                    </Link>
                    .
                  </p>
                </div>
              </div>
            )}
          </Card>

          {/* 2. Buyer Delivery Address & OSM Route Map */}
          <Card className="p-5 sm:p-6 space-y-4">
            <h2 className="font-display text-base font-bold text-[#26352C]">
              2. Alamat Pengantaran &amp; Rute Jalan
            </h2>

            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#788278]" />
                <Input
                  type="search"
                  value={addressQuery}
                  onChange={(e) => setAddressQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSearchBuyerAddress();
                    }
                  }}
                  placeholder="Cari jalan atau lokasi pengantaran..."
                  className="h-10 pl-9 text-xs sm:text-sm"
                />
              </div>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleSearchBuyerAddress()}
                  disabled={searchingAddress}
                  className="h-10"
                >
                  {searchingAddress ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Cari'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleUseDeviceGps}
                  disabled={locatingDevice}
                  className="h-10"
                >
                  {locatingDevice ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Crosshair className="h-3.5 w-3.5 text-[#245C43]" />
                  )}
                  <span className="hidden sm:inline">GPS</span>
                </Button>
              </div>
            </div>

            {addressError && (
              <p className="text-[11px] text-amber-800">{addressError}</p>
            )}

            <ShippingRouteMap
              stops={mapStops}
              buyerLat={deliveryLat}
              buyerLng={deliveryLng}
              routeGeometry={routeResult?.status === 'calculated' ? routeResult.geometryLatLng : []}
              onPickBuyerLocation={(lat, lng) => void handlePickBuyerPoint(lat, lng)}
            />

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="buyer-name" className="block text-[11px] font-semibold text-[#26352C]">
                  Nama Penerima
                </label>
                <Input
                  id="buyer-name"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Nama lengkap Anda"
                  className="h-10"
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="buyer-phone" className="block text-[11px] font-semibold text-[#26352C]">
                  Nomor WhatsApp / Telepon
                </label>
                <Input
                  id="buyer-phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="081234567890"
                  className="h-10"
                />
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="buyer-address" className="block text-[11px] font-semibold text-[#26352C]">
                  Alamat Lengkap Pengantaran
                </label>
                {reverseLoading && (
                  <span className="text-[11px] text-[#5B8C68]">Mencari alamat...</span>
                )}
              </div>
              <Input
                id="buyer-address"
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="Klik peta atau ketik patokan rumah / jalan lengkap"
                className="h-10"
              />
              {deliveryAreaCheck && (
                <p
                  className={
                    deliveryAreaCheck.inside
                      ? 'text-[11px] font-medium text-[#245C43]'
                      : 'text-[11px] font-medium text-amber-800'
                  }
                >
                  {deliveryAreaCheck.inside
                    ? `Dalam area layanan aktif: ${deliveryAreaCheck.area?.name}`
                    : `Di luar area layanan aktif${deliveryAreaCheck.nearestArea && deliveryAreaCheck.nearestDistanceKm !== null ? ` (~${deliveryAreaCheck.nearestDistanceKm.toFixed(2)} km dari pusat ${deliveryAreaCheck.nearestArea.name}, batas ${deliveryAreaCheck.nearestArea.radius_km} km)` : ''}.`}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <label htmlFor="buyer-notes" className="block text-[11px] font-semibold text-[#26352C]">
                Catatan Tambahan (Opsional)
              </label>
              <Input
                id="buyer-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Misal: rumah pagar hijau, sambal dipisah"
                className="h-10"
              />
            </div>
          </Card>
        </div>

        {/* Right column: Shipping & payment summary */}
        <aside className="lg:col-span-5 lg:sticky lg:top-20 space-y-4">
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-[#DCE5DC] pb-3">
              <div className="flex items-center gap-2">
                <RouteIcon className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-[#26352C]">
                  Rincian Estimasi Ongkir
                </h2>
              </div>
              {routeLoading && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[#245C43]">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Menghitung...
                </span>
              )}
            </div>

            <div className="space-y-1.5 text-xs">
              <p className="text-[#788278]">Alamat Pengantaran</p>
              <p className="font-medium text-[#26352C]">
                {deliveryAddress.trim() || 'Belum ditentukan (klik peta untuk memilih)'}
              </p>
            </div>

            {!shippingResult.ok ? (
              <div
                role="status"
                className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900"
              >
                <p className="font-semibold">Ongkir belum dapat dihitung otomatis</p>
                <p className="mt-1">{shippingResult.message}</p>
              </div>
            ) : (
              <>
                <dl className="divide-y divide-[#DCE5DC]/70 text-xs">
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#788278]">Estimasi jarak rute</dt>
                    <dd className="font-semibold text-[#26352C] tabular-nums">
                      {formatDistanceKm(shippingResult.breakdown.routeDistanceKm)}
                      {routeResult?.status === 'calculated'
                        ? ` (~${Math.max(1, Math.round(routeResult.totalDurationMinutes))} mnt)`
                        : ''}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#788278]">
                      Ongkir dasar ({formatDistanceKm(tariff.baseDistanceKm)} pertama)
                    </dt>
                    <dd className="font-semibold text-[#26352C] tabular-nums">
                      {formatRupiah(tariff.baseFee)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#788278]">
                      Biaya tambahan jarak ({shippingResult.breakdown.additionalKmBilled} km)
                    </dt>
                    <dd className="font-semibold text-[#26352C] tabular-nums">
                      {formatRupiah(
                        shippingResult.breakdown.additionalKmBilled * tariff.extraFeePerKm
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#788278]">
                      Tambahan kunjungan UMKM ({Math.max(0, shippingResult.breakdown.totalUmkm - 1)}×)
                    </dt>
                    <dd className="font-semibold text-[#26352C] tabular-nums">
                      {formatRupiah(shippingResult.breakdown.umkmExtraFee)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="font-semibold text-[#26352C]">Total ongkir</dt>
                    <dd className="font-bold text-[#245C43] tabular-nums">
                      {formatRupiah(shippingResult.breakdown.totalShippingFee)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between py-2.5">
                    <dt className="text-[#788278]">Total produk</dt>
                    <dd className="font-semibold text-[#26352C] tabular-nums">
                      {formatRupiah(shippingResult.breakdown.productSubtotal)}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between pt-3 text-sm">
                    <dt className="font-bold text-[#26352C]">Total estimasi pembayaran</dt>
                    <dd className="font-display text-lg font-extrabold text-[#245C43] tabular-nums">
                      {formatRupiah(shippingResult.breakdown.totalEstimatedPayment)}
                    </dd>
                  </div>
                </dl>

                {/* DP 70% Rule Preview */}
                {effectiveProductSubtotal > 0 && (
                  <div
                    className={
                      dpPreview.dpRequired
                        ? 'rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs space-y-1.5'
                        : 'rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/60 p-3.5 text-xs space-y-1'
                    }
                  >
                    <p
                      className={
                        dpPreview.dpRequired
                          ? 'font-bold text-amber-900'
                          : 'font-bold text-[#245C43]'
                      }
                    >
                      {dpPreview.dpRequired
                        ? `Wajib DP 70% (produk di atas ${formatRupiah(DP_THRESHOLD_AMOUNT)})`
                        : `Tanpa DP (produk ≤ ${formatRupiah(DP_THRESHOLD_AMOUNT)})`}
                    </p>
                    {dpPreview.dpRequired ? (
                      <>
                        <div className="flex justify-between text-amber-900 tabular-nums">
                          <span>DP 70% (dari harga produk)</span>
                          <strong>{formatRupiah(dpPreview.dpAmount)}</strong>
                        </div>
                        <div className="flex justify-between text-amber-800 tabular-nums">
                          <span>Sisa produk (30%)</span>
                          <span>{formatRupiah(dpPreview.remainingProductAmount)}</span>
                        </div>
                        <div className="flex justify-between text-amber-900 border-t border-amber-200/80 pt-1 tabular-nums">
                          <span>Pembayaran akhir saat diterima</span>
                          <strong>
                            {dpPreview.finalPaymentDue !== null
                              ? formatRupiah(dpPreview.finalPaymentDue)
                              : '—'}
                          </strong>
                        </div>
                        <p className="text-[11px] leading-relaxed text-amber-800 pt-1">
                          DP baru dibayar <strong>setelah driver memastikan produk tersedia</strong> di UMKM. Ongkir tidak dikenai DP.
                        </p>
                      </>
                    ) : (
                      <p className="text-[11px] leading-relaxed text-[#245C43]/90">
                        Tidak ada pembayaran DP. Anda cukup membayar total produk dan ongkir saat pesanan diterima.
                      </p>
                    )}
                  </div>
                )}

                {routeResult?.status === 'calculated' && routeResult.legs.length > 1 && (
                  <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-3 space-y-1.5 text-[11px]">
                    <p className="font-semibold text-[#26352C]">Rincian Segmen Rute:</p>
                    {routeResult.legs.map((leg, i) => (
                      <p key={i} className="text-[#788278] tabular-nums">
                        {i + 1}. {leg.fromLabel} → {leg.toLabel}:{' '}
                        <span className="font-semibold text-[#26352C]">
                          {formatDistanceKm(leg.distanceKm)}
                        </span>
                      </p>
                    ))}
                  </div>
                )}
              </>
            )}

            {/* Primary Automatic Order & Dispatch Action */}
            <div className="space-y-2.5 border-t border-[#DCE5DC] pt-4">
              {ordersTableAvailable && user ? (
                <div className="space-y-2">
                  <Button
                    type="button"
                    size="lg"
                    onClick={() => void handleSaveOrderDraft()}
                    disabled={
                      savingOrder ||
                      selectedStops.length === 0 ||
                      cartLines.length === 0 ||
                      effectiveProductSubtotal <= 0 ||
                      Boolean(savedOrderCode)
                    }
                    className="w-full"
                  >
                    {savingOrder ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Save className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {savingOrder
                        ? 'Membuat & Mencari Driver...'
                        : savedOrderCode
                          ? `Pesanan Dibuat (${savedOrderCode})`
                          : 'Pesan & Cari Driver Otomatis'}
                    </span>
                  </Button>

                  {!savedOrderCode && selectedStops.length > 0 && cartLines.length === 0 && (
                    <p className="text-[11px] font-medium text-amber-900">
                      Tambahkan minimal 1 produk dari menu UMKM untuk mengaktifkan tombol pesan.
                    </p>
                  )}

                  {savedOrder && (
                    <div
                      className={
                        dispatchOutcome &&
                        ['rpc_missing', 'rpc_error', 'skipped_legacy_status'].includes(
                          dispatchOutcome.status
                        )
                          ? 'rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs space-y-2'
                          : 'rounded-xl border border-[#5B8C68]/40 bg-[#E8F0E8]/70 p-3 text-xs space-y-2'
                      }
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-[#245C43]">
                          {savedOrder.order_code}
                        </span>
                        <span className="font-semibold text-[#26352C]">
                          {ORDER_STATUS_LABELS[savedOrder.status]}
                        </span>
                      </div>
                      {dispatchOutcome &&
                      ['rpc_missing', 'rpc_error', 'skipped_legacy_status'].includes(
                        dispatchOutcome.status
                      ) ? (
                        <div className="space-y-2 text-[11px] leading-relaxed text-amber-900">
                          <p className="flex items-start gap-1.5 font-semibold">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>Auto-dispatch gagal dijalankan otomatis</span>
                          </p>
                          <p>{dispatchOutcome.errorMessage}</p>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={retryingDispatch}
                            onClick={() => void handleRetryAutoDispatch()}
                            className="w-full border-amber-400 bg-white text-amber-900 hover:bg-amber-100"
                          >
                            {retryingDispatch ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>Coba Cari Driver Otomatis Lagi</span>
                          </Button>
                        </div>
                      ) : (
                        <p className="text-[11px] leading-relaxed text-[#26352C]">
                          {savedOrder.status === 'awaiting_driver_acceptance'
                            ? 'Penawaran telah dikirim otomatis ke driver terdekat yang online dan tersedia — tanpa menunggu konfirmasi Admin.'
                            : savedOrder.status === 'waiting_driver'
                              ? 'Belum ada driver tersedia saat ini. Pesanan masuk antrean dan Admin telah menerima notifikasi.'
                              : 'Status pesanan diperbarui secara otomatis.'}
                        </p>
                      )}
                      <Button asChild size="sm" className="w-full">
                        <Link to="/pelanggan">Pantau Pesanan &amp; Pembayaran DP</Link>
                      </Button>
                      <button
                        type="button"
                        onClick={() => {
                          setSavedOrderCode(null);
                          setSavedOrder(null);
                          setDispatchOutcome(null);
                          setActionFeedback(null);
                          setActionError(null);
                        }}
                        className="w-full text-center text-[11px] font-medium text-[#245C43] hover:underline cursor-pointer"
                      >
                        Buat pesanan baru lainnya
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-3 text-[11px] text-[#26352C]">
                  <p>
                    <Link to="/masuk" className="font-bold text-[#245C43] hover:underline">
                      Masuk ke akun
                    </Link>{' '}
                    agar pesanan otomatis masuk ke sistem pencarian driver terdekat dan dapat dipantau secara langsung.
                  </p>
                </div>
              )}

              {whatsAppUrl ? (
                <Button asChild size="sm" variant="outline" className="w-full">
                  <a href={whatsAppUrl} target="_blank" rel="noopener noreferrer">
                    <MessageCircle className="h-4 w-4" aria-hidden="true" />
                    <span>Hubungi / Kirim Ringkasan ke WhatsApp Admin</span>
                  </a>
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleCopySummary()}
                  className="w-full"
                >
                  <Copy className="h-4 w-4" aria-hidden="true" />
                  <span>Salin Ringkasan Estimasi</span>
                </Button>
              )}

              <p className="rounded-lg bg-[#F8F5EC] px-3 py-2 text-[11px] leading-relaxed text-[#788278]">
                Pesanan yang dibuat melalui tombol <strong className="text-[#26352C]">Pesan &amp; Cari Driver Otomatis</strong> langsung masuk ke antrean driver terdekat tanpa menunggu konfirmasi manual Admin.
              </p>
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}
