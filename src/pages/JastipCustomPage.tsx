import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Loader2,
  MapPin,
  Plus,
  Route as RouteIcon,
  ShoppingBag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import { usePublicUmkm } from '@/src/hooks/usePublicUmkm';
import { DP_THRESHOLD_AMOUNT } from '@/src/lib/dp';
import { ORDER_STATUS_LABELS } from '@/src/lib/orderStatus';
import {
  evaluateServiceAreaForPoint,
  validateJastipAssetFile,
} from '@/src/lib/serviceArea';
import {
  calculateShippingBreakdown,
  DEFAULT_SHIPPING_TARIFF,
  formatDistanceKm,
  type ShippingTariff,
} from '@/src/lib/shipping';
import { formatRupiah } from '@/src/lib/utils';
import { PICKER_KOTAGAJAH_CENTER, reverseGeocode } from '@/src/services/geocodingService';
import {
  createCustomJastipOrderInSupabase,
  DEFAULT_JASTIP_SETTINGS,
  fetchJastipSettings,
  fetchServiceAreas,
} from '@/src/services/jastipService';
import {
  calculateOsmRoadRoute,
  type RouteCalculationResult,
} from '@/src/services/routingService';
import { fetchShippingSettings } from '@/src/services/shippingService';
import type {
  JastipSettingsRow,
  OrderWithDetails,
  ServiceAreaRow,
  UmkmWithLocation,
} from '@/src/types';
import {
  LocationPickerMap,
  type PickedCoordinatesPayload,
} from '@/src/components/map/LocationPickerMap';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

interface DraftJastipItem {
  localId: string;
  itemName: string;
  quantity: string;
  itemNotes: string;
  referenceFile: File | null;
}

function makeDraftItem(): DraftJastipItem {
  return {
    localId: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    itemName: '',
    quantity: '1',
    itemNotes: '',
    referenceFile: null,
  };
}

export function JastipCustomPage() {
  const { user, profile } = useAuth();
  const {
    items: registeredUmkm,
    loading: umkmLoading,
    error: umkmError,
    reload: reloadUmkm,
  } = usePublicUmkm();

  const [serviceAreas, setServiceAreas] = useState<ServiceAreaRow[]>([]);
  const [areasTableAvailable, setAreasTableAvailable] = useState(true);
  const [jastipSettings, setJastipSettings] = useState<JastipSettingsRow>(DEFAULT_JASTIP_SETTINGS);
  const [tariff, setTariff] = useState<ShippingTariff>(DEFAULT_SHIPPING_TARIFF);

  // Pickup location state (any place on map, or click a registered UMKM marker)
  const [pickupLat, setPickupLat] = useState<number | null>(null);
  const [pickupLng, setPickupLng] = useState<number | null>(null);
  const [pickupAddress, setPickupAddress] = useState('');
  const [pickupPlaceName, setPickupPlaceName] = useState('');
  const [pickupLocationNotes, setPickupLocationNotes] = useState('');
  const [selectedUmkmId, setSelectedUmkmId] = useState<string | null>(null);
  const [pickupGeocoding, setPickupGeocoding] = useState(false);
  const [pickupGeocodeError, setPickupGeocodeError] = useState<string | null>(null);
  const pickupAbortRef = useRef<AbortController | null>(null);

  // Delivery location state
  const [deliveryLat, setDeliveryLat] = useState<number | null>(null);
  const [deliveryLng, setDeliveryLng] = useState<number | null>(null);
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryGeocoding, setDeliveryGeocoding] = useState(false);
  const [deliveryGeocodeError, setDeliveryGeocodeError] = useState<string | null>(null);
  const deliveryAbortRef = useRef<AbortController | null>(null);

  // Buyer details & notes
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [orderNotes, setOrderNotes] = useState('');

  // Dynamic requested items list
  const [items, setItems] = useState<DraftJastipItem[]>([makeDraftItem()]);

  // Road routing calculation state
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeResult, setRouteResult] = useState<RouteCalculationResult | null>(null);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [createdOrder, setCreatedOrder] = useState<OrderWithDetails | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const [areasRes, jastipRes, shippingRes] = await Promise.all([
        fetchServiceAreas(),
        fetchJastipSettings(),
        fetchShippingSettings(),
      ]);
      if (!active) return;
      setServiceAreas(areasRes.areas);
      setAreasTableAvailable(areasRes.tableAvailable);
      setJastipSettings(jastipRes.settings);
      setTariff(shippingRes.tariff);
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

  useEffect(() => {
    return () => {
      pickupAbortRef.current?.abort();
      deliveryAbortRef.current?.abort();
    };
  }, []);

  const defaultMapCenter = useMemo<[number, number]>(() => {
    const firstActive = serviceAreas.find((a) => a.is_active);
    if (firstActive) {
      return [firstActive.center_latitude, firstActive.center_longitude];
    }
    return PICKER_KOTAGAJAH_CENTER;
  }, [serviceAreas]);

  const areaCheck = useMemo(
    () => evaluateServiceAreaForPoint(pickupLat, pickupLng, serviceAreas),
    [pickupLat, pickupLng, serviceAreas],
  );

  // Recalculate road route whenever both pickup & delivery coordinates exist
  useEffect(() => {
    if (
      pickupLat === null ||
      pickupLng === null ||
      deliveryLat === null ||
      deliveryLng === null
    ) {
      setRouteResult(null);
      return;
    }

    const controller = new AbortController();
    setRouteLoading(true);
    void (async () => {
      try {
        const res = await calculateOsmRoadRoute(
          [
            {
              latitude: pickupLat,
              longitude: pickupLng,
              label: pickupPlaceName.trim() || 'Lokasi Pembelian',
            },
          ],
          {
            latitude: deliveryLat,
            longitude: deliveryLng,
            label: 'Alamat Tujuan',
          },
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setRouteResult(res);
        }
      } catch {
        // Aborted
      } finally {
        if (!controller.signal.aborted) {
          setRouteLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, [pickupLat, pickupLng, deliveryLat, deliveryLng, pickupPlaceName]);

  const shippingEstimate = useMemo(() => {
    if (routeResult?.status !== 'calculated') return null;
    const calc = calculateShippingBreakdown({
      routeDistanceKm: routeResult.totalDistanceKm,
      totalUmkm: 1,
      productSubtotal: 0,
      tariff,
    });
    return calc.ok ? calc.breakdown : null;
  }, [routeResult, tariff]);

  const handlePickPickup = useCallback(async (payload: PickedCoordinatesPayload) => {
    setSelectedUmkmId(null);
    setPickupLat(payload.latitude);
    setPickupLng(payload.longitude);
    setPickupGeocodeError(null);
    if (payload.prefetchedAddress) {
      setPickupAddress(payload.prefetchedAddress);
      return;
    }

    pickupAbortRef.current?.abort();
    const controller = new AbortController();
    pickupAbortRef.current = controller;
    setPickupGeocoding(true);
    try {
      const geo = await reverseGeocode(payload.latitude, payload.longitude, controller.signal);
      if (!controller.signal.aborted) {
        setPickupAddress(geo.address || geo.displayName);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setPickupGeocodeError(
          err instanceof Error ? err.message : 'Gagal membaca alamat otomatis.',
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setPickupGeocoding(false);
      }
    }
  }, []);

  const handleSelectRegisteredUmkm = useCallback((item: UmkmWithLocation) => {
    pickupAbortRef.current?.abort();
    setPickupGeocoding(false);
    setPickupGeocodeError(null);
    setSelectedUmkmId(item.business.id);
    setPickupLat(Number(item.location.latitude.toFixed(6)));
    setPickupLng(Number(item.location.longitude.toFixed(6)));
    setPickupPlaceName(item.business.name);
    setPickupAddress(item.location.address);
    setPickupLocationNotes(item.location.landmarkNote ?? '');
  }, []);

  const handlePickDelivery = useCallback(async (payload: PickedCoordinatesPayload) => {
    setDeliveryLat(payload.latitude);
    setDeliveryLng(payload.longitude);
    setDeliveryGeocodeError(null);
    if (payload.prefetchedAddress) {
      setDeliveryAddress(payload.prefetchedAddress);
      return;
    }

    deliveryAbortRef.current?.abort();
    const controller = new AbortController();
    deliveryAbortRef.current = controller;
    setDeliveryGeocoding(true);
    try {
      const geo = await reverseGeocode(payload.latitude, payload.longitude, controller.signal);
      if (!controller.signal.aborted) {
        setDeliveryAddress(geo.address || geo.displayName);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setDeliveryGeocodeError(
          err instanceof Error ? err.message : 'Gagal membaca alamat otomatis.',
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setDeliveryGeocoding(false);
      }
    }
  }, []);

  const updateItem = (localId: string, patch: Partial<DraftJastipItem>) => {
    setItems((prev) =>
      prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item)),
    );
  };

  const handleItemFileChange = (localId: string, file: File | null) => {
    setSubmitError(null);
    if (file) {
      const err = validateJastipAssetFile(file);
      if (err) {
        setSubmitError(err);
        return;
      }
    }
    updateItem(localId, { referenceFile: file });
  };

  const handleSubmit = async () => {
    setSubmitError(null);

    if (!user?.id) {
      setSubmitError('Silakan masuk ke akun JEKIY Anda terlebih dahulu untuk mengirim permintaan Jastip.');
      return;
    }
    if (pickupLat === null || pickupLng === null) {
      setSubmitError('Pilih titik lokasi toko, warung, atau pasar tempat pembelian pada peta terlebih dahulu.');
      return;
    }
    if (customerName.trim().length < 2) {
      setSubmitError('Nama penerima wajib diisi minimal 2 karakter.');
      return;
    }
    if (deliveryAddress.trim().length < 5) {
      setSubmitError('Alamat tujuan pengantaran wajib diisi minimal 5 karakter.');
      return;
    }
    if (items.length === 0) {
      setSubmitError('Tambahkan minimal satu barang permintaan jastip.');
      return;
    }
    for (const item of items) {
      if (item.itemName.trim().length < 2) {
        setSubmitError('Mohon isi nama setiap barang (minimal 2 karakter).');
        return;
      }
      const qty = Number(item.quantity);
      if (!Number.isFinite(qty) || qty < 1) {
        setSubmitError(`Jumlah untuk "${item.itemName}" minimal 1.`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const order = await createCustomJastipOrderInSupabase({
        customerId: user.id,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim() || undefined,
        pickupPlaceName: pickupPlaceName.trim() || 'Lokasi Pilihan Peta',
        pickupAddress:
          pickupAddress.trim() ||
          `Koordinat (${pickupLat.toFixed(5)}, ${pickupLng.toFixed(5)})`,
        pickupLatitude: pickupLat,
        pickupLongitude: pickupLng,
        pickupLocationNotes: pickupLocationNotes.trim() || undefined,
        deliveryAddress: deliveryAddress.trim(),
        deliveryLatitude: deliveryLat,
        deliveryLongitude: deliveryLng,
        notes: orderNotes.trim() || undefined,
        routingStatus:
          routeResult?.status === 'calculated'
            ? 'calculated'
            : routeResult?.status === 'missing_coordinates'
              ? 'missing_coordinates'
              : 'pending_admin_review',
        routingProvider: routeResult?.status === 'calculated' ? routeResult.provider : null,
        routeDistanceKm: routeResult?.status === 'calculated' ? routeResult.totalDistanceKm : null,
        routeDurationMinutes:
          routeResult?.status === 'calculated' ? routeResult.totalDurationMinutes : null,
        items: items.map((item) => ({
          itemName: item.itemName.trim(),
          quantity: Math.max(1, Math.floor(Number(item.quantity) || 1)),
          itemNotes: item.itemNotes.trim() || undefined,
          referenceFile: item.referenceFile,
        })),
      });

      setCreatedOrder(order);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Gagal mengirim permintaan Jastip Custom Tempat.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (createdOrder) {
    const isOutOfArea = createdOrder.service_area_status === 'outside';
    return (
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <Card className="p-6 sm:p-8 space-y-5">
          <div className="flex items-start gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#E8F0E8] text-[#245C43]">
              <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <p className="text-xs font-semibold text-[#5B8C68]">
                Jastip Custom Tempat Terkirim
              </p>
              <h1 className="font-display text-2xl font-extrabold text-[#26352C]">
                {createdOrder.order_code}
              </h1>
              <p className="mt-1 text-sm text-[#788278]">
                Status saat ini:{' '}
                <strong className="text-[#245C43]">
                  {ORDER_STATUS_LABELS[createdOrder.status]}
                </strong>
              </p>
            </div>
          </div>

          {isOutOfArea ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-bold">Lokasi di Luar Area Layanan Aktif</p>
                <p className="mt-1 leading-relaxed">
                  Permintaan Anda telah diteruskan ke Admin JEKIY untuk ditinjau. Jika disetujui berdasarkan kesiapan driver, sistem akan otomatis mencari driver terdekat.
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/80 p-4 text-xs text-[#26352C] space-y-1.5">
              <p className="font-bold text-[#245C43]">
                Sistem sedang mencari driver terdekat dari lokasi pembelian
              </p>
              <p className="text-[#788278] leading-relaxed">
                Setelah driver mengunjungi lokasi dan mengecek ketersediaan serta harga aktual barang, Anda akan menerima konfirmasi harga di dashboard untuk disetujui sebelum pembayaran DP 70% (bila total barang melebihi {formatRupiah(DP_THRESHOLD_AMOUNT)}).
              </p>
            </div>
          )}

          <div className="flex flex-wrap gap-3 pt-2">
            <Button asChild>
              <Link to="/pelanggan">
                <span>Pantau Status di Akun Saya</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCreatedOrder(null);
                setItems([makeDraftItem()]);
                setSelectedUmkmId(null);
                setPickupPlaceName('');
                setPickupLocationNotes('');
                setOrderNotes('');
              }}
            >
              Buat Permintaan Baru
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#5B8C68] hover:text-[#245C43]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Kembali ke Beranda</span>
          </Link>
          <h1 className="mt-2 font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
            Jastip Custom Tempat
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-[#788278]">
            Pilih sendiri toko, warung, pasar, atau titik bebas melalui peta JEKIY. Driver terdekat akan mengecek barang dan mengonfirmasi harga aktual sebelum pembelian.
          </p>
        </div>

        <Button asChild variant="outline" size="sm">
          <Link to="/pesan">
            <ShoppingBag className="h-4 w-4" aria-hidden="true" />
            <span>Pesan dari UMKM Terdaftar</span>
          </Link>
        </Button>
      </div>

      {!user && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-4 text-xs text-[#26352C]">
          <span>Masuk ke akun Anda agar dapat mengirim permintaan Jastip dan memantau statusnya secara langsung.</span>
          <Button asChild size="sm">
            <Link to="/masuk">Masuk / Daftar</Link>
          </Button>
        </div>
      )}

      {!areasTableAvailable && (
        <div className="mb-6 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Konfigurasi area layanan belum aktif di Supabase. Jalankan migration{' '}
            <code className="font-mono font-semibold">012_jastip_custom_and_service_areas.sql</code>{' '}
            agar fitur Jastip Custom Tempat berjalan penuh.
          </span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        {/* Left column: pickup map, items, delivery */}
        <div className="space-y-6 lg:col-span-8">
          {/* Step 1: Pickup Location */}
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="border-b border-[#DCE5DC] pb-3">
              <p className="text-xs font-bold uppercase tracking-wide text-[#5B8C68]">
                Langkah 1 · Titik Pembelian
              </p>
              <h2 className="mt-0.5 font-display text-lg font-bold text-[#26352C]">
                Pilih Lokasi Toko, Warung, atau Pasar
              </h2>
              <p className="mt-1 text-xs text-[#788278]">
                Pilih marker UMKM terdaftar (hijau) atau ketuk lokasi mana pun di peta untuk menentukan titik bebas. Lingkaran hijau putus-putus menandakan area layanan aktif.
              </p>
            </div>

            <LocationPickerMap
              latitude={pickupLat}
              longitude={pickupLng}
              existingLocations={[]}
              isReverseGeocoding={pickupGeocoding}
              reverseGeocodeError={pickupGeocodeError}
              onPickCoordinates={(p) => void handlePickPickup(p)}
              onSelectExistingLocation={() => undefined}
              instructionText="Pilih marker UMKM terdaftar atau ketuk peta untuk lokasi custom"
              searchPlaceholder="Cari nama toko, warung, pasar, atau jalan..."
              defaultCenter={defaultMapCenter}
              serviceAreas={serviceAreas}
              umkmItems={registeredUmkm}
              selectedUmkmId={selectedUmkmId}
              onSelectUmkm={handleSelectRegisteredUmkm}
              umkmLoading={umkmLoading}
              umkmError={umkmError}
              onRetryUmkmLoad={() => void reloadUmkm()}
              customMarkerVariant="custom_pickup"
              showUmkmLegend
            />

            {selectedUmkmId && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#245C43]/30 bg-[#E8F0E8]/60 px-3.5 py-2.5 text-xs text-[#245C43]">
                <span>
                  Titik pembelian dipilih dari UMKM terdaftar: <strong>{pickupPlaceName}</strong>. Ketuk titik lain di peta jika ingin beralih ke lokasi custom.
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedUmkmId(null)}
                  className="text-[11px] font-semibold underline underline-offset-2 hover:text-[#1D4B36] cursor-pointer"
                >
                  Ubah sebagai custom
                </button>
              </div>
            )}

            {pickupLat !== null && pickupLng !== null && (
              <div
                className={
                  areaCheck.inside
                    ? 'flex items-start gap-2.5 rounded-xl border border-[#5B8C68]/40 bg-[#E8F0E8]/70 p-3.5 text-xs text-[#245C43]'
                    : 'flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900'
                }
              >
                {areaCheck.inside ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                ) : (
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                )}
                <div className="space-y-0.5">
                  <p className="font-bold">
                    {areaCheck.inside
                      ? `Dalam Area Layanan: ${areaCheck.area?.name}`
                      : 'Di Luar Area Layanan Aktif — Memerlukan Persetujuan Admin'}
                  </p>
                  <p className="text-[11px] opacity-90">
                    Koordinat terpilih: {pickupLat.toFixed(6)}, {pickupLng.toFixed(6)}
                    {!areaCheck.inside && areaCheck.nearestArea && areaCheck.nearestDistanceKm !== null
                      ? ` · Jarak ke pusat ${areaCheck.nearestArea.name}: ~${areaCheck.nearestDistanceKm.toFixed(2)} km (batas ${areaCheck.nearestArea.radius_km} km).`
                      : ''}
                  </p>
                  {!areaCheck.inside && (
                    <p className="text-[11px] leading-relaxed">
                      Anda tetap dapat mengirim permintaan ini. Status akan menjadi <strong>Menunggu Persetujuan Area Admin</strong> hingga Admin memverifikasi kemampuan operasional.
                    </p>
                  )}
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                  Nama Toko / Warung / Tempat
                </label>
                <Input
                  value={pickupPlaceName}
                  onChange={(e) => setPickupPlaceName(e.target.value)}
                  placeholder="Contoh: Toko Bangunan Maju / Pasar Pagi"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                  Alamat Lokasi Pembelian
                </label>
                <Input
                  value={pickupAddress}
                  onChange={(e) => setPickupAddress(e.target.value)}
                  placeholder="Terisi otomatis dari peta atau edit manual"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                Catatan Lokasi / Patokan (Opsional)
              </label>
              <Input
                value={pickupLocationNotes}
                onChange={(e) => setPickupLocationNotes(e.target.value)}
                placeholder="Misal: Kios biru sebelah masjid, dekat pintu timur pasar"
              />
            </div>
          </Card>

          {/* Step 2: Requested Items */}
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE5DC] pb-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wide text-[#5B8C68]">
                  Langkah 2 · Daftar Titipan
                </p>
                <h2 className="mt-0.5 font-display text-lg font-bold text-[#26352C]">
                  Barang yang Ingin Dibelikan
                </h2>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setItems((prev) => [...prev, makeDraftItem()])}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Tambah Barang</span>
              </Button>
            </div>

            <div className="space-y-3">
              {items.map((item, idx) => (
                <div
                  key={item.localId}
                  className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#245C43]">
                      Barang #{idx + 1}
                    </span>
                    {items.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setItems((prev) => prev.filter((i) => i.localId !== item.localId))
                        }
                        className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 hover:text-red-800 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Hapus</span>
                      </button>
                    )}
                  </div>

                  <div className="grid gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-6">
                      <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                        Nama Barang *
                      </label>
                      <Input
                        value={item.itemName}
                        onChange={(e) => updateItem(item.localId, { itemName: e.target.value })}
                        placeholder="Misal: Tepung terigu Segitiga Biru 1 kg"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                        Jumlah *
                      </label>
                      <Input
                        type="number"
                        min={1}
                        step={1}
                        value={item.quantity}
                        onChange={(e) => updateItem(item.localId, { quantity: e.target.value })}
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                        Catatan Barang (Opsional)
                      </label>
                      <Input
                        value={item.itemNotes}
                        onChange={(e) => updateItem(item.localId, { itemNotes: e.target.value })}
                        placeholder="Merek / ukuran / varian"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[#DCE5DC] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#245C43] hover:bg-[#E8F0E8]">
                      <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {item.referenceFile ? 'Ganti Foto Referensi' : 'Unggah Foto Referensi (Opsional)'}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        className="sr-only"
                        onChange={(e) =>
                          handleItemFileChange(item.localId, e.target.files?.[0] ?? null)
                        }
                      />
                    </label>
                    {item.referenceFile && (
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#E8F0E8] px-2.5 py-1 text-[11px] text-[#245C43]">
                        <span className="max-w-[180px] truncate font-medium">
                          {item.referenceFile.name}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateItem(item.localId, { referenceFile: null })}
                          aria-label="Hapus foto referensi"
                          className="cursor-pointer hover:text-red-700"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {/* Step 3: Delivery Address */}
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="border-b border-[#DCE5DC] pb-3">
              <p className="text-xs font-bold uppercase tracking-wide text-[#5B8C68]">
                Langkah 3 · Tujuan Pengantaran
              </p>
              <h2 className="mt-0.5 font-display text-lg font-bold text-[#26352C]">
                Alamat Pengantaran &amp; Penerima
              </h2>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                  Nama Penerima *
                </label>
                <Input
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Nama lengkap penerima"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                  Nomor WhatsApp / Telepon
                </label>
                <Input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Contoh: 081234567890"
                />
              </div>
            </div>

            <LocationPickerMap
              latitude={deliveryLat}
              longitude={deliveryLng}
              existingLocations={[]}
              isReverseGeocoding={deliveryGeocoding}
              reverseGeocodeError={deliveryGeocodeError}
              onPickCoordinates={(p) => void handlePickDelivery(p)}
              onSelectExistingLocation={() => undefined}
              instructionText="Ketuk peta untuk menandai alamat tujuan pengantaran (untuk hitung jarak & ongkir)"
              searchPlaceholder="Cari alamat pengantaran..."
              defaultCenter={defaultMapCenter}
              serviceAreas={serviceAreas}
            />

            <div>
              <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                Alamat Lengkap Tujuan Pengantaran *
              </label>
              <Input
                value={deliveryAddress}
                onChange={(e) => setDeliveryAddress(e.target.value)}
                placeholder="Nama jalan, dusun/RT/RW, patokan rumah..."
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[#26352C]">
                Catatan Tambahan untuk Driver (Opsional)
              </label>
              <Input
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                placeholder="Contoh: Jika merek utama habis, boleh ganti yang serupa dan kabari dulu"
              />
            </div>
          </Card>
        </div>

        {/* Right column: Sticky summary */}
        <div className="lg:col-span-4 lg:sticky lg:top-20 space-y-4">
          <Card className="p-5 sm:p-6 space-y-4">
            <div className="border-b border-[#DCE5DC] pb-3">
              <h2 className="font-display text-base font-bold text-[#26352C]">
                Ringkasan Jastip Custom
              </h2>
              <p className="mt-0.5 text-xs text-[#788278]">
                Harga barang belum ditetapkan sekarang — driver akan mengonfirmasi harga aktual setelah mengecek toko.
              </p>
            </div>

            <dl className="space-y-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <dt className="text-[#788278]">Lokasi Pembelian</dt>
                <dd className="text-right font-semibold text-[#26352C]">
                  {pickupPlaceName.trim() ||
                    (pickupLat !== null ? 'Titik peta dipilih' : 'Belum dipilih')}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-2">
                <dt className="text-[#788278]">Status Area</dt>
                <dd className="text-right font-semibold">
                  {pickupLat === null ? (
                    <span className="text-[#788278]">—</span>
                  ) : areaCheck.inside ? (
                    <span className="text-[#245C43]">Dalam Area</span>
                  ) : (
                    <span className="text-amber-700">Luar Area (Tinjau Admin)</span>
                  )}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-2">
                <dt className="text-[#788278]">Jumlah Item</dt>
                <dd className="font-semibold text-[#26352C] tabular-nums">
                  {items.length} jenis barang
                </dd>
              </div>
              <div className="flex items-start justify-between gap-2">
                <dt className="flex items-center gap-1 text-[#788278]">
                  <RouteIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Jarak Rute Jalan</span>
                </dt>
                <dd className="font-semibold text-[#26352C] tabular-nums">
                  {routeLoading ? (
                    <span className="inline-flex items-center gap-1">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Menghitung...
                    </span>
                  ) : routeResult?.status === 'calculated' ? (
                    formatDistanceKm(routeResult.totalDistanceKm)
                  ) : (
                    'Belum dihitung'
                  )}
                </dd>
              </div>

              <div className="border-t border-[#DCE5DC] pt-2.5 flex items-start justify-between gap-2">
                <dt className="text-[#788278]">Estimasi Ongkir Pengantaran</dt>
                <dd className="font-bold text-[#245C43] tabular-nums">
                  {shippingEstimate ? formatRupiah(shippingEstimate.totalShippingFee) : '—'}
                </dd>
              </div>

              <div className="flex items-start justify-between gap-2">
                <dt className="text-[#788278]">Biaya Layanan Jastip</dt>
                <dd className="text-right font-semibold tabular-nums">
                  {jastipSettings.is_configured && jastipSettings.jastip_service_fee !== null ? (
                    <span className="text-[#245C43]">
                      {formatRupiah(jastipSettings.jastip_service_fee)}
                    </span>
                  ) : (
                    <span className="text-amber-700 text-[11px]">
                      Belum dikonfigurasi Admin
                    </span>
                  )}
                </dd>
              </div>

              <div className="flex items-start justify-between gap-2">
                <dt className="text-[#788278]">Harga Barang Aktual</dt>
                <dd className="text-right font-medium text-[#788278]">
                  Dikonfirmasi Driver
                </dd>
              </div>
            </dl>

            <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/80 p-3 text-[11px] leading-relaxed text-[#788278]">
              <p className="font-semibold text-[#26352C]">Aturan DP 70% Jastip Custom</p>
              <p className="mt-1">
                Jika total <strong className="text-[#26352C]">harga aktual barang</strong> di atas{' '}
                {formatRupiah(DP_THRESHOLD_AMOUNT)}, DP 70% dihitung dari harga barang saja (tidak termasuk ongkir maupun biaya jastip) setelah Anda menyetujui harga dari driver.
              </p>
            </div>

            {submitError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{submitError}</span>
              </div>
            )}

            <Button
              type="button"
              size="lg"
              className="w-full"
              disabled={submitting || !user}
              onClick={() => void handleSubmit()}
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Mengirim Permintaan...</span>
                </>
              ) : pickupLat !== null && !areaCheck.inside ? (
                <>
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  <span>Kirim untuk Persetujuan Admin</span>
                </>
              ) : (
                <>
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  <span>Kirim Jastip &amp; Cari Driver</span>
                </>
              )}
            </Button>
          </Card>
        </div>
      </div>
    </div>
  );
}
