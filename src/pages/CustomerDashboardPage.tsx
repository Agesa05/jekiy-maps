import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Bike,
  CheckCircle2,
  Clock,
  MapPin,
  Package,
  RefreshCw,
  ShoppingBag,
  Store,
  User,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  ORDER_ACTIVITY_LABELS,
  ORDER_STATUS_LABELS,
  ORDER_TRACKING_STEPS,
  getOrderStepIndex,
} from '@/src/lib/orderStatus';
import { formatDistanceKm } from '@/src/lib/shipping';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  fetchCustomerOrders,
  fetchOrderActivityLogs,
  type OrderActivityLogsQueryResult,
  type OrdersQueryResult,
} from '@/src/services/shippingService';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';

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
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [ordersError, setOrdersError] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    if (!user?.id) {
      setOrdersResult(null);
      setActivityResult(null);
      setLoadingOrders(false);
      return;
    }
    setLoadingOrders(true);
    setOrdersError(null);
    try {
      const res = await fetchCustomerOrders(user.id);
      setOrdersResult(res);
      if (res.tableAvailable && res.orders.length > 0) {
        const logsRes = await fetchOrderActivityLogs(res.orders.map((o) => o.id));
        setActivityResult(logsRes);
      } else {
        setActivityResult(null);
      }
    } catch (err) {
      setOrdersError(
        err instanceof Error ? err.message : 'Gagal memuat status pesanan Anda.'
      );
    } finally {
      setLoadingOrders(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  // Live order tracking updates via Supabase Realtime
  useEffect(() => {
    if (!supabase || !user?.id) return;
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
        () => {
          void loadOrders();
        }
      )
      .subscribe();

    return () => {
      void supabase?.removeChannel(channel);
    };
  }, [user?.id, loadOrders]);

  const orders = ordersResult?.orders ?? [];

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="space-y-1.5">
        <p className="text-xs font-semibold text-[#5B8C68]">Halaman Pelanggan</p>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
          Halo, {profile?.full_name ?? user?.email}
        </h1>
        <p className="text-sm text-[#788278]">
          Jelajahi UMKM di sekitarmu, cek jadwal buka, dan pantau status pengantaran pesanan Anda secara langsung.
        </p>
      </div>

      <div className="mt-7 grid gap-5 sm:grid-cols-3">
        <Card className="flex flex-col justify-between p-6">
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E8F0E8] text-[#245C43]">
              <MapPin className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-bold text-[#26352C]">Jelajah Peta UMKM</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
              Lihat seluruh Mitra UMKM JEKIY terverifikasi lengkap dengan titik lokasi dan jam buka di Area Layanan JEKIY.
            </p>
          </div>
          <Button asChild size="sm" className="mt-5 w-fit">
            <Link to="/jelajah">
              <span>Buka Peta</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
        </Card>

        <Card className="flex flex-col justify-between p-6">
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

        <Card className="flex flex-col justify-between p-6">
          <div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F8F5EC] text-[#5B8C68]">
              <ShoppingBag className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-base font-bold text-[#26352C]">Hitung Ongkir &amp; Pesan</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#788278]">
              Estimasi jarak rute pengantaran, rincian ongkir per km, dan konfirmasi pesanan melalui WhatsApp Admin JEKIY.
            </p>
          </div>
          <Button asChild variant="outline" size="sm" className="mt-5 w-fit">
            <Link to="/pesan">
              <span>Hitung Ongkir</span>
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
              Pelacakan Pesanan Saya
            </h2>
            <p className="text-xs text-[#788278]">
              Status pesanan diperbarui otomatis saat Admin mengonfirmasi, menugaskan driver, dan driver mengantar pesanan.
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

        {ordersError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{ordersError}</span>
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
              Mulai hitung ongkir dan kirim pesanan pertama Anda dari Mitra UMKM JEKIY.
            </p>
            <Button asChild size="sm" className="mt-4">
              <Link to="/pesan">Hitung Ongkir &amp; Pesan</Link>
            </Button>
          </Card>
        ) : (
          orders.map((order) => {
            const currentIdx = getOrderStepIndex(order.status);
            const isCancelled = order.status === 'cancelled';
            const logs = activityResult?.logsByOrderId[order.id] ?? [];

            return (
              <Card key={order.id} className="p-5 sm:p-6">
                <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#245C43]">
                        {order.order_code}
                      </span>
                      <span aria-hidden="true" className="text-[#DCE5DC]">·</span>
                      <span
                        className={cn(
                          'font-bold',
                          isCancelled
                            ? 'text-red-700'
                            : order.status === 'completed'
                              ? 'text-[#245C43]'
                              : 'text-[#8F5B00]'
                        )}
                      >
                        {ORDER_STATUS_LABELS[order.status]}
                      </span>
                    </div>
                    <p className="mt-1 flex items-start gap-1.5 text-xs text-[#788278]">
                      <MapPin
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5B8C68]"
                        aria-hidden="true"
                      />
                      <span>{order.delivery_address}</span>
                    </p>
                    {order.driver_id && (
                      <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#245C43]">
                        <Bike className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Driver JEKIY sudah ditugaskan</span>
                      </p>
                    )}
                  </div>

                  <div className="text-left sm:text-right text-xs shrink-0 tabular-nums">
                    <p className="text-[#788278]">
                      {new Date(order.created_at).toLocaleString('id-ID')}
                    </p>
                    <p className="mt-1 font-display text-base font-extrabold text-[#26352C]">
                      {formatRupiah(order.total_estimated_payment)}
                    </p>
                    <p className="text-[11px] text-[#788278]">
                      Produk {formatRupiah(order.product_subtotal)} · Ongkir{' '}
                      {formatRupiah(order.total_shipping_fee)}
                    </p>
                    {order.route_distance_km !== null && (
                      <p className="text-[11px] text-[#5B8C68]">
                        Jarak rute {formatDistanceKm(Number(order.route_distance_km))}
                      </p>
                    )}
                  </div>
                </div>

                {/* Status Stepper */}
                <div className="mt-4">
                  {isCancelled ? (
                    <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-800">
                      <XCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Pesanan ini telah dibatalkan.</span>
                    </div>
                  ) : (
                    <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-7">
                      {ORDER_TRACKING_STEPS.map((step, idx) => {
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

                {/* Stops & Items */}
                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3 text-xs">
                    <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                      <Store className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                      <span>Mitra UMKM ({order.order_stops.length})</span>
                    </p>
                    <ul className="mt-1.5 space-y-1 text-[#788278]">
                      {order.order_stops.map((stop) => (
                        <li key={stop.id}>
                          {stop.pickup_order}. <strong className="text-[#26352C]">{stop.umkm_name_snapshot}</strong>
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
                      <p className="mt-1.5 text-[#788278]">Sesuai konfirmasi Admin.</p>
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

                {/* Activity Log Preview */}
                {activityResult?.tableAvailable && logs.length > 0 && (
                  <div className="mt-4 border-t border-[#DCE5DC] pt-3 text-xs">
                    <p className="flex items-center gap-1.5 font-semibold text-[#26352C]">
                      <Clock className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                      <span>Riwayat Aktivitas</span>
                    </p>
                    <ul className="mt-2 space-y-1 text-[11px] text-[#788278]">
                      {logs.slice(0, 5).map((log) => (
                        <li
                          key={log.id}
                          className="flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            <strong className="text-[#26352C]">
                              {ORDER_ACTIVITY_LABELS[log.activity_type]}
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
    </div>
  );
}
