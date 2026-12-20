import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Bell,
  Bike,
  CheckCheck,
  CheckCircle2,
  Clock,
  Info,
  MapPin,
  Package,
  Phone,
  RefreshCw,
  ShieldCheck,
  Store,
  User,
  Wallet,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  DRIVER_AVAILABILITY_LABELS,
  ORDER_STATUS_LABELS,
} from '@/src/lib/orderStatus';
import { formatDistanceKm } from '@/src/lib/shipping';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  fetchAssignedOrdersForDriver,
  fetchDriverAvailability,
  fetchDriverNotifications,
  markAllDriverNotificationsRead,
  markDriverNotificationRead,
  toggleOrderStopPickedUp,
  updateDriverAvailability,
  updateDriverLifecycleAction,
  type DriverLifecycleAction,
  type DriverNotificationsQueryResult,
  type OrdersQueryResult,
} from '@/src/services/shippingService';
import type {
  DriverAvailabilityStatus,
  OrderWithDetails,
  SettlementStatus,
} from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';

const SETTLEMENT_LABELS: Record<SettlementStatus, string> = {
  pending: 'Menunggu Settlement',
  settled: 'Sudah Dibayarkan',
};

const AVAILABILITY_OPTIONS: DriverAvailabilityStatus[] = [
  'available',
  'busy',
  'offline',
];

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

function getSequentialStepStates(order: OrderWithDetails): Array<{
  action: DriverLifecycleAction;
  label: string;
  done: boolean;
  enabled: boolean;
  timestamp: string | null;
}> {
  const isFinished = order.status === 'completed' || order.status === 'cancelled';
  const accepted =
    Boolean(order.driver_accepted_at) ||
    ['heading_to_umkm', 'picking_up', 'picked_up', 'delivering', 'completed'].includes(
      order.status
    );
  const headingDone =
    ['heading_to_umkm', 'picking_up', 'picked_up', 'delivering', 'completed'].includes(
      order.status
    );
  const pickedUpDone = ['picked_up', 'delivering', 'completed'].includes(order.status);
  const deliveringDone = ['delivering', 'completed'].includes(order.status);
  const completedDone = order.status === 'completed';

  return [
    {
      action: 'accept_task',
      label: 'Terima tugas',
      done: accepted,
      enabled:
        !isFinished &&
        !accepted &&
        (order.status === 'driver_assigned' || order.status === 'confirmed'),
      timestamp: formatShortTime(order.driver_accepted_at),
    },
    {
      action: 'heading_to_umkm',
      label: 'Menuju UMKM',
      done: headingDone,
      enabled:
        !isFinished &&
        accepted &&
        !headingDone &&
        (order.status === 'driver_assigned' || order.status === 'confirmed'),
      timestamp: formatShortTime(order.heading_to_umkm_at),
    },
    {
      action: 'picked_up',
      label: 'Pesanan berhasil diambil',
      done: pickedUpDone,
      enabled:
        !isFinished &&
        !pickedUpDone &&
        (order.status === 'heading_to_umkm' || order.status === 'picking_up'),
      timestamp: formatShortTime(order.picked_up_at),
    },
    {
      action: 'delivering',
      label: 'Dalam pengantaran',
      done: deliveringDone,
      enabled:
        !isFinished &&
        !deliveringDone &&
        (order.status === 'picked_up' || order.status === 'picking_up'),
      timestamp: formatShortTime(order.delivering_at),
    },
    {
      action: 'completed',
      label: 'Pesanan selesai',
      done: completedDone,
      enabled: !isFinished && order.status === 'delivering',
      timestamp: formatShortTime(order.completed_at),
    },
  ];
}

export function DriverDashboardPage() {
  const { profile, user } = useAuth();

  const [ordersResult, setOrdersResult] = useState<OrdersQueryResult | null>(null);
  const [notifResult, setNotifResult] = useState<DriverNotificationsQueryResult | null>(
    null
  );
  const [availability, setAvailability] = useState<DriverAvailabilityStatus>('available');
  const [availabilityTableAvailable, setAvailabilityTableAvailable] = useState(true);
  const [savingAvailability, setSavingAvailability] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadDriverData = useCallback(async () => {
    if (!user?.id) {
      setOrdersResult(null);
      setNotifResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [ordersRes, notifRes, availRes] = await Promise.all([
        fetchAssignedOrdersForDriver(user.id),
        fetchDriverNotifications(user.id),
        fetchDriverAvailability(),
      ]);
      setOrdersResult(ordersRes);
      setNotifResult(notifRes);
      setAvailabilityTableAvailable(availRes.tableAvailable);
      const myAvail = availRes.availabilityByDriverId[user.id];
      if (myAvail) {
        setAvailability(myAvail.availability_status);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat daftar tugas pengantaran.'
      );
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadDriverData();
  }, [loadDriverData]);

  // Real-time updates for assigned orders and new in-app notifications
  useEffect(() => {
    if (!supabase || !user?.id) return;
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
        () => {
          void loadDriverData();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'driver_notifications',
          filter: `driver_id=eq.${user.id}`,
        },
        () => {
          void loadDriverData();
        }
      )
      .subscribe();

    return () => {
      void supabase?.removeChannel(channel);
    };
  }, [user?.id, loadDriverData]);

  const handleAvailabilityChange = async (nextStatus: DriverAvailabilityStatus) => {
    if (!user?.id || savingAvailability) return;
    setSavingAvailability(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await updateDriverAvailability(user.id, nextStatus);
      if (!res.tableAvailable) {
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

  const handleLifecycleStep = async (
    order: OrderWithDetails,
    action: DriverLifecycleAction,
    label: string
  ) => {
    setBusyId(order.id);
    setError(null);
    setFeedback(null);
    try {
      await updateDriverLifecycleAction(order.id, action);
      setFeedback(`Pesanan ${order.order_code}: "${label}" berhasil disimpan.`);
      await loadDriverData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memperbarui status pesanan.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const orders = ordersResult?.orders ?? [];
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
              Halo, <strong className="text-[#26352C]">{profile?.full_name ?? user?.email}</strong>. Pantau urutan jemput UMKM, daftar produk, jarak rute, dan hak pendapatan Anda.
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

      {/* Availability Control */}
      <Card className="mt-6 flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-xs font-bold text-[#26352C]">Status Ketersediaan Driver</p>
          <p className="text-[11px] text-[#788278]">
            {availabilityTableAvailable
              ? 'Hanya driver berstatus Tersedia yang dapat dipilih Admin untuk pesanan baru.'
              : 'Jalankan migration 008 agar status ketersediaan tersimpan permanen di Supabase.'}
          </p>
        </div>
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
      </Card>

      {/* Quick Summary */}
      <div className="mt-4 grid gap-4 sm:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs font-medium text-[#788278]">Tugas Ditugaskan</p>
          <p className="mt-1 font-display text-2xl font-extrabold text-[#26352C] tabular-nums">
            {loading ? '—' : orders.length}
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

      <div className="mt-6 space-y-4">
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
                  <code className="font-mono text-[#26352C]">
                    006_shipping_and_orders.sql
                  </code>{' '}
                  dan{' '}
                  <code className="font-mono text-[#26352C]">
                    008_driver_assignment_and_tracking.sql
                  </code>
                  , tugas pengantaran beserta urutan jemput UMKM dan pembagian ongkir 90% driver akan tampil otomatis di sini.
                </p>
              </div>
            </div>
          </Card>
        ) : ordersResult?.errorMessage ? (
          <Card className="p-6 text-xs text-red-700">{ordersResult.errorMessage}</Card>
        ) : orders.length === 0 ? (
          <Card className="p-8 text-center">
            <h2 className="font-display text-base font-bold text-[#26352C]">
              Belum Ada Pengantaran yang Ditugaskan
            </h2>
            <p className="mt-1.5 text-xs text-[#788278]">
              Admin JEKIY akan menugaskan pesanan ke akun Anda setelah ongkir dikonfirmasi. Pastikan status ketersediaan Anda adalah <strong className="text-[#245C43]">Tersedia</strong>.
            </p>
          </Card>
        ) : (
          orders.map((order) => {
            const isFinished =
              order.status === 'completed' || order.status === 'cancelled';
            const stepButtons = getSequentialStepStates(order);

            return (
              <Card key={order.id} className="p-5 sm:p-6">
                <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-mono font-bold text-[#245C43]">
                        {order.order_code}
                      </span>
                      <span aria-hidden="true" className="text-[#DCE5DC]">·</span>
                      <span className="font-semibold text-[#26352C]">
                        {ORDER_STATUS_LABELS[order.status]}
                      </span>
                      <span aria-hidden="true" className="text-[#DCE5DC]">·</span>
                      <span
                        className={cn(
                          'font-medium',
                          order.settlement_status === 'settled'
                            ? 'text-[#245C43]'
                            : 'text-[#8F5B00]'
                        )}
                      >
                        {SETTLEMENT_LABELS[order.settlement_status]}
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
                      <span>{order.delivery_address}</span>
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

                {/* Pickup sequence, Products & Summary */}
                <div className="mt-4 grid gap-5 lg:grid-cols-12">
                  <div className="space-y-4 lg:col-span-7">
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
                                disabled={busyId === stop.id || isFinished}
                                onChange={(e) =>
                                  void handleToggleStop(stop.id, e.target.checked)
                                }
                                className="h-4 w-4 accent-[#245C43]"
                              />
                              <span>Dijemput</span>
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
                  </div>

                  <div className="space-y-3 lg:col-span-5">
                    <div className="rounded-xl border border-[#DCE5DC] bg-white p-4 text-xs">
                      <p className="font-semibold text-[#26352C]">Ringkasan Pengantaran</p>
                      <dl className="mt-2.5 space-y-1.5 tabular-nums">
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#788278]">Total Jarak Rute</dt>
                          <dd className="font-semibold text-[#26352C]">
                            {order.route_distance_km !== null
                              ? formatDistanceKm(Number(order.route_distance_km))
                              : 'Menunggu konfirmasi Admin'}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#788278]">Total Ongkir Final</dt>
                          <dd className="font-semibold text-[#26352C]">
                            {formatRupiah(order.total_shipping_fee)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3">
                          <dt className="text-[#788278]">
                            Bagian Driver ({Number(order.snapshot_driver_share_percent)}%)
                          </dt>
                          <dd className="font-bold text-[#245C43]">
                            {formatRupiah(order.driver_share)}
                          </dd>
                        </div>
                        <div className="flex justify-between gap-3 border-t border-[#DCE5DC] pt-1.5">
                          <dt className="text-[#788278]">Status Penyelesaian</dt>
                          <dd className="font-semibold text-[#26352C]">
                            {SETTLEMENT_LABELS[order.settlement_status]}
                          </dd>
                        </div>
                      </dl>
                      {order.notes && (
                        <p className="mt-3 rounded-lg bg-[#F8F5EC] p-2.5 text-[11px] text-[#788278]">
                          <strong className="text-[#26352C]">Catatan:</strong> {order.notes}
                        </p>
                      )}
                      <p className="mt-3 flex items-start gap-1.5 text-[11px] text-[#788278]">
                        <ShieldCheck
                          className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#5B8C68]"
                          aria-hidden="true"
                        />
                        <span>
                          Harga produk, tarif ongkir, dan pembagian hasil 90% driver dikunci oleh sistem.
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                {/* 5 Sequential Status Buttons */}
                <div className="mt-5 border-t border-[#DCE5DC] pt-4">
                  <p className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-[#26352C]">
                    <Clock className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                    <span>Tahapan Status Pengantaran</span>
                  </p>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                    {stepButtons.map((step, idx) => (
                      <div key={step.action} className="flex flex-col gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            step.done
                              ? 'secondary'
                              : step.enabled
                                ? 'default'
                                : 'outline'
                          }
                          disabled={busyId === order.id || !step.enabled}
                          onClick={() =>
                            void handleLifecycleStep(order, step.action, step.label)
                          }
                          className="h-auto min-h-9 w-full justify-start whitespace-normal px-2.5 py-2 text-left text-[11px] leading-tight"
                        >
                          <span className="font-bold tabular-nums">{idx + 1}.</span>
                          <span className="flex-1">{step.label}</span>
                          {step.done && (
                            <CheckCircle2
                              className="h-3.5 w-3.5 shrink-0 text-[#245C43]"
                              aria-hidden="true"
                            />
                          )}
                        </Button>
                        {step.timestamp && (
                          <span className="px-1 text-[10px] text-[#5B8C68] tabular-nums">
                            {step.timestamp}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}
