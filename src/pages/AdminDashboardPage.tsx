import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  BarChart3,
  Bike,
  CheckCircle2,
  ExternalLink,
  FileDown,
  LayoutDashboard,
  MapPin,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Star,
  Store,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import { getRoleLabel, VALID_USER_ROLES } from '@/src/lib/authRedirect';
import { cn } from '@/src/lib/utils';
import {
  fetchAdminDashboardSnapshot,
  updateUmkmModerationStatus,
  updateUserRoleAsAdmin,
  type AdminDashboardSnapshot,
} from '@/src/services/adminService';
import { supabase } from '@/src/lib/supabase';
import {
  fetchAllOrdersForAdmin,
  fetchDriverAvailability,
  fetchOrderActivityLogs,
  fetchOrderAssignments,
  fetchOrderCommunicationLogs,
  fetchShippingSettings,
  type CommunicationLogsQueryResult,
  type DriverAvailabilityQueryResult,
  type OrderActivityLogsQueryResult,
  type OrderAssignmentsQueryResult,
  type OrdersQueryResult,
  type ShippingSettingsResult,
} from '@/src/services/shippingService';
import type { ModerationStatus, UserRole } from '@/src/types';
import { DriverDepositsManagementPanel } from '@/src/components/admin/DriverDepositsManagementPanel';
import { OrdersManagementPanel } from '@/src/components/admin/OrdersManagementPanel';
import { ServiceAreaSettingsPanel } from '@/src/components/admin/ServiceAreaSettingsPanel';
import { ShippingSettingsPanel } from '@/src/components/admin/ShippingSettingsPanel';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

type AdminTab =
  | 'ringkasan'
  | 'pesanan'
  | 'setoran'
  | 'ongkir'
  | 'area'
  | 'umkm'
  | 'pengguna'
  | 'laporan';

interface AdminDashboardPageProps {
  initialTab?: AdminTab;
}

const UMKM_STATUS_LABELS: Record<ModerationStatus, string> = {
  pending: 'Menunggu Tinjauan',
  approved: 'Disetujui',
  rejected: 'Ditolak',
};

function downloadCsv(filename: string, headers: string[], rows: string[][]) {
  const escapeCell = (value: string) => {
    const cleaned = value.replace(/"/g, '""');
    return `"${cleaned}"`;
  };
  const csv = [
    headers.map(escapeCell).join(','),
    ...rows.map((row) => row.map(escapeCell).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function AdminDashboardPage({ initialTab = 'ringkasan' }: AdminDashboardPageProps) {
  const { profile, user } = useAuth();

  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  const [snapshot, setSnapshot] = useState<AdminDashboardSnapshot | null>(null);
  const [shippingSettings, setShippingSettings] = useState<ShippingSettingsResult | null>(null);
  const [ordersResult, setOrdersResult] = useState<OrdersQueryResult | null>(null);
  const [commLogsResult, setCommLogsResult] = useState<CommunicationLogsQueryResult | null>(null);
  const [driverAvailabilityResult, setDriverAvailabilityResult] =
    useState<DriverAvailabilityQueryResult | null>(null);
  const [orderAssignmentsResult, setOrderAssignmentsResult] =
    useState<OrderAssignmentsQueryResult | null>(null);
  const [orderActivityLogsResult, setOrderActivityLogsResult] =
    useState<OrderActivityLogsQueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // UMKM filters & actions
  const [umkmQuery, setUmkmQuery] = useState('');
  const [umkmStatusFilter, setUmkmStatusFilter] = useState<'all' | ModerationStatus>('all');
  const [updatingUmkmId, setUpdatingUmkmId] = useState<string | null>(null);

  // User filters & actions
  const [userQuery, setUserQuery] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState<'all' | UserRole>('all');
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);

  const loadDashboard = useCallback(async (options?: { silent?: boolean }) => {
    const isSilent = Boolean(options?.silent);
    if (!isSilent) {
      setLoading(true);
      setError(null);
    }
    try {
      const [data, settingsRes, ordersRes, availRes] = await Promise.all([
        fetchAdminDashboardSnapshot(),
        fetchShippingSettings(),
        fetchAllOrdersForAdmin(),
        fetchDriverAvailability(),
      ]);
      setSnapshot(data);
      setShippingSettings(settingsRes);
      setOrdersResult(ordersRes);
      setDriverAvailabilityResult(availRes);
      if (ordersRes.tableAvailable) {
        const orderIds = ordersRes.orders.map((o) => o.id);
        const [logsRes, assignRes, activityRes] = await Promise.all([
          fetchOrderCommunicationLogs(orderIds),
          fetchOrderAssignments(orderIds),
          fetchOrderActivityLogs(orderIds),
        ]);
        setCommLogsResult(logsRes);
        setOrderAssignmentsResult(assignRes);
        setOrderActivityLogsResult(activityRes);
      } else {
        setCommLogsResult(null);
        setOrderAssignmentsResult(null);
        setOrderActivityLogsResult(null);
      }
    } catch (err) {
      if (!isSilent) {
        setError(
          err instanceof Error ? err.message : 'Gagal memuat data dashboard admin.'
        );
      }
    } finally {
      if (!isSilent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  // Live updates when orders, assignments, activity logs, or alerts change
  useEffect(() => {
    if (!supabase) return;
    let debounceTimer: number | undefined;
    const scheduleSilentRefresh = () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void loadDashboard({ silent: true });
      }, 250);
    };

    const channel = supabase
      .channel('admin-orders-live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'orders' },
        scheduleSilentRefresh
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'order_assignments' },
        scheduleSilentRefresh
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'order_activity_logs' },
        scheduleSilentRefresh
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'admin_notifications' },
        scheduleSilentRefresh
      )
      .subscribe();

    return () => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      void supabase?.removeChannel(channel);
    };
  }, [loadDashboard]);

  const handleUmkmDecision = async (
    umkmId: string,
    status: ModerationStatus,
    featured?: boolean
  ) => {
    setUpdatingUmkmId(umkmId);
    setError(null);
    setFeedback(null);
    try {
      await updateUmkmModerationStatus(umkmId, status, featured);
      setFeedback(
        `Status UMKM berhasil diperbarui menjadi "${UMKM_STATUS_LABELS[status]}".`
      );
      await loadDashboard();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memperbarui status UMKM.'
      );
    } finally {
      setUpdatingUmkmId(null);
    }
  };

  const handleRoleChange = async (targetUserId: string, newRole: UserRole) => {
    if (targetUserId === user?.id && newRole !== 'admin') {
      setError(
        'Untuk keamanan, Anda tidak dapat mencabut peran admin dari akun Anda sendiri di halaman ini.'
      );
      return;
    }
    setUpdatingUserId(targetUserId);
    setError(null);
    setFeedback(null);
    try {
      await updateUserRoleAsAdmin(targetUserId, newRole);
      setFeedback(
        `Peran pengguna berhasil diubah menjadi ${getRoleLabel(newRole)}.`
      );
      await loadDashboard();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memperbarui peran pengguna.'
      );
    } finally {
      setUpdatingUserId(null);
    }
  };

  const filteredUmkm = useMemo(() => {
    const list = snapshot?.umkmList ?? [];
    const q = umkmQuery.trim().toLowerCase();
    return list.filter((item) => {
      if (umkmStatusFilter !== 'all' && item.status !== umkmStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.business_name.toLowerCase().includes(q) ||
        (item.category?.name ?? '').toLowerCase().includes(q) ||
        (item.location?.name ?? '').toLowerCase().includes(q)
      );
    });
  }, [snapshot?.umkmList, umkmQuery, umkmStatusFilter]);

  const filteredProfiles = useMemo(() => {
    const list = snapshot?.profiles ?? [];
    const q = userQuery.trim().toLowerCase();
    return list.filter((item) => {
      if (userRoleFilter !== 'all' && item.role !== userRoleFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.full_name.toLowerCase().includes(q) ||
        (item.phone ?? '').toLowerCase().includes(q) ||
        item.role.toLowerCase().includes(q)
      );
    });
  }, [snapshot?.profiles, userQuery, userRoleFilter]);

  const categoryBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of snapshot?.umkmList ?? []) {
      const key = item.category?.name ?? 'Lainnya';
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [snapshot?.umkmList]);

  const handleExportUmkmCsv = () => {
    const rows = (snapshot?.umkmList ?? []).map((u) => [
      u.business_name,
      u.category?.name ?? '-',
      u.status,
      u.location?.name ?? '-',
      u.phone ?? '-',
      u.created_at,
    ]);
    downloadCsv(
      'laporan-umkm-jekiy.csv',
      ['Nama Usaha', 'Kategori', 'Status', 'Lokasi', 'Telepon', 'Dibuat'],
      rows
    );
  };

  const handleExportUsersCsv = () => {
    const rows = (snapshot?.profiles ?? []).map((p) => [
      p.full_name,
      p.role,
      p.phone ?? '-',
      p.created_at,
    ]);
    downloadCsv(
      'laporan-pengguna-jekiy.csv',
      ['Nama Lengkap', 'Peran', 'Telepon', 'Terdaftar'],
      rows
    );
  };

  const driversList = useMemo(
    () => (snapshot?.profiles ?? []).filter((p) => p.role === 'driver'),
    [snapshot?.profiles]
  );

  const metrics = snapshot?.metrics;

  const tabs: Array<{ id: AdminTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'ringkasan', label: 'Ringkasan', icon: LayoutDashboard },
    { id: 'pesanan', label: 'Pesanan & Jastip', icon: ShoppingBag },
    { id: 'setoran', label: 'Setoran Driver', icon: Wallet },
    { id: 'ongkir', label: 'Pengaturan Ongkir', icon: Bike },
    { id: 'area', label: 'Area & Jastip', icon: MapPin },
    { id: 'umkm', label: 'Pengelolaan UMKM', icon: Store },
    { id: 'pengguna', label: 'Pengelolaan Pengguna', icon: Users },
    { id: 'laporan', label: 'Pengaturan & Laporan', icon: Settings },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#245C43] text-white shadow-xs">
            <ShieldCheck className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <p className="text-xs font-semibold text-[#5B8C68]">
              Panel Administrator · Area Layanan JEKIY
            </p>
            <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
              Dashboard Admin JEKIY
            </h1>
            <p className="mt-1 text-sm text-[#788278]">
              Selamat datang, <strong className="text-[#26352C]">{profile?.full_name ?? user?.email}</strong>. Kelola persetujuan UMKM, data pengguna, dan laporan platform.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadDashboard()}
          disabled={loading}
        >
          <RefreshCw
            className={cn('h-4 w-4', loading && 'animate-spin')}
            aria-hidden="true"
          />
          <span>Muat Ulang Data</span>
        </Button>
      </div>

      {/* Feedback & Errors */}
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

      {(snapshot?.umkmError || snapshot?.profilesError) && (
        <div
          role="alert"
          className="mt-5 space-y-1 rounded-xl border border-[#DCE5DC] bg-white p-4 text-xs text-[#8F5B00]"
        >
          <p className="font-semibold text-[#26352C]">
            Sebagian data tidak dapat dimuat dari Supabase:
          </p>
          {snapshot.umkmError && <p>• UMKM: {snapshot.umkmError}</p>}
          {snapshot.profilesError && <p>• Pengguna: {snapshot.profilesError}</p>}
        </div>
      )}

      {/* 4 Summary Metric Cards */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#788278]">
            <span>Jumlah UMKM</span>
            <Store className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-[#26352C] tabular-nums">
            {loading ? '—' : metrics?.totalUmkm ?? 0}
          </p>
          <p className="mt-1 text-xs text-[#788278] tabular-nums">
            {metrics
              ? `${metrics.approvedUmkm} disetujui · ${metrics.pendingUmkm} menunggu`
              : 'Menunggu data'}
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#788278]">
            <span>Jumlah Pelanggan</span>
            <Users className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-[#26352C] tabular-nums">
            {loading ? '—' : metrics?.totalCustomers ?? 0}
          </p>
          <p className="mt-1 text-xs text-[#788278] tabular-nums">
            {metrics
              ? `${metrics.totalOwners} pemilik UMKM · ${metrics.totalAdmins} admin`
              : 'Menunggu data'}
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#788278]">
            <span>Jumlah Driver</span>
            <Bike className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-[#26352C] tabular-nums">
            {loading ? '—' : metrics?.totalDrivers ?? 0}
          </p>
          <p className="mt-1 text-xs text-[#788278]">
            Mitra pengemudi lokal JEKIY
          </p>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-[#788278]">
            <span>Jumlah Pesanan</span>
            <ShoppingBag className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-3xl font-extrabold text-[#26352C] tabular-nums">
            {loading
              ? '—'
              : ordersResult?.tableAvailable
                ? ordersResult.orders.length
                : metrics?.ordersTableAvailable
                  ? metrics.totalOrders ?? 0
                  : 0}
          </p>
          <p className="mt-1 text-xs text-[#788278]">
            {ordersResult?.tableAvailable || metrics?.ordersTableAvailable
              ? 'Total pesanan tercatat'
              : 'Jalankan migration 006'}
          </p>
        </Card>
      </div>

      {/* Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Menu dashboard admin"
        className="mt-8 flex items-center gap-1.5 overflow-x-auto rounded-xl border border-[#DCE5DC] bg-white p-1.5"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                isActive
                  ? 'bg-[#245C43] text-white'
                  : 'text-[#788278] hover:bg-[#E8F0E8] hover:text-[#245C43]'
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      <div className="mt-6">
        {loading ? (
          <div className="h-64 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
        ) : activeTab === 'ringkasan' ? (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Pending Moderation Quick Queue */}
            <Card className="p-6 lg:col-span-7">
              <div className="flex items-center justify-between gap-2 border-b border-[#DCE5DC] pb-3">
                <h2 className="font-display text-base font-bold text-[#26352C]">
                  Antrean Persetujuan UMKM
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setUmkmStatusFilter('pending');
                    setActiveTab('umkm');
                  }}
                  className="text-xs font-semibold text-[#245C43] hover:underline cursor-pointer"
                >
                  Lihat semua
                </button>
              </div>

              {(snapshot?.umkmList ?? []).filter((u) => u.status === 'pending').length ===
              0 ? (
                <p className="mt-5 text-sm text-[#788278]">
                  Tidak ada pengajuan UMKM yang menunggu persetujuan saat ini.
                </p>
              ) : (
                <ul className="mt-4 space-y-3">
                  {(snapshot?.umkmList ?? [])
                    .filter((u) => u.status === 'pending')
                    .slice(0, 5)
                    .map((row) => (
                      <li
                        key={row.id}
                        className="flex flex-col gap-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-4 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div>
                          <p className="text-sm font-bold text-[#26352C]">
                            {row.business_name}
                          </p>
                          <p className="mt-0.5 text-xs text-[#788278]">
                            {row.category?.name ?? 'Kategori'} · {row.location?.name ?? 'Lokasi UMKM'}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            disabled={updatingUmkmId === row.id}
                            onClick={() => void handleUmkmDecision(row.id, 'approved')}
                          >
                            Setujui
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={updatingUmkmId === row.id}
                            onClick={() => void handleUmkmDecision(row.id, 'rejected')}
                          >
                            Tolak
                          </Button>
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </Card>

            {/* Quick Navigation & Role Distribution */}
            <Card className="p-6 lg:col-span-5">
              <h2 className="font-display text-base font-bold text-[#26352C] border-b border-[#DCE5DC] pb-3">
                Akses Cepat &amp; Distribusi Akun
              </h2>
              <dl className="mt-4 divide-y divide-[#DCE5DC] text-sm">
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#788278]">Pelanggan</dt>
                  <dd className="font-bold text-[#26352C] tabular-nums">
                    {metrics?.totalCustomers ?? 0}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#788278]">Pemilik UMKM</dt>
                  <dd className="font-bold text-[#26352C] tabular-nums">
                    {metrics?.totalOwners ?? 0}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#788278]">Mitra Driver</dt>
                  <dd className="font-bold text-[#26352C] tabular-nums">
                    {metrics?.totalDrivers ?? 0}
                  </dd>
                </div>
                <div className="flex items-center justify-between py-2.5">
                  <dt className="text-[#788278]">Administrator</dt>
                  <dd className="font-bold text-[#245C43] tabular-nums">
                    {metrics?.totalAdmins ?? 0}
                  </dd>
                </div>
              </dl>

              <div className="mt-5 grid gap-2.5">
                <Button asChild variant="secondary" size="sm" className="justify-start">
                  <Link to="/jelajah">
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    <span>Lihat Peta UMKM</span>
                  </Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="justify-start">
                  <Link to="/kelola-umkm">
                    <Store className="h-4 w-4" aria-hidden="true" />
                    <span>Tambah / Kelola UMKM</span>
                  </Link>
                </Button>
              </div>
            </Card>
          </div>
        ) : activeTab === 'pesanan' ? (
          <OrdersManagementPanel
            ordersResult={ordersResult}
            communicationLogsResult={commLogsResult}
            driverAvailabilityResult={driverAvailabilityResult}
            orderAssignmentsResult={orderAssignmentsResult}
            orderActivityLogsResult={orderActivityLogsResult}
            drivers={driversList}
            allProfiles={snapshot?.profiles ?? []}
            onUpdated={() => loadDashboard({ silent: true })}
          />
        ) : activeTab === 'setoran' ? (
          <DriverDepositsManagementPanel
            drivers={driversList}
            allProfiles={snapshot?.profiles ?? []}
          />
        ) : activeTab === 'ongkir' ? (
          <ShippingSettingsPanel
            settingsResult={shippingSettings}
            onSaved={loadDashboard}
          />
        ) : activeTab === 'area' ? (
          <ServiceAreaSettingsPanel onUpdated={loadDashboard} />
        ) : activeTab === 'umkm' ? (
          <Card className="p-5 sm:p-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="relative flex-1 max-w-md">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#788278]"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={umkmQuery}
                  onChange={(e) => setUmkmQuery(e.target.value)}
                  placeholder="Cari nama UMKM, kategori, atau lokasi..."
                  className="pl-10"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(['all', 'pending', 'approved', 'rejected'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setUmkmStatusFilter(st)}
                    className={cn(
                      'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                      umkmStatusFilter === st
                        ? 'bg-[#245C43] text-white'
                        : 'bg-[#E8F0E8]/70 text-[#26352C] hover:bg-[#E8F0E8]'
                    )}
                  >
                    {st === 'all' ? 'Semua' : UMKM_STATUS_LABELS[st]}
                  </button>
                ))}
              </div>
            </div>

            {filteredUmkm.length === 0 ? (
              <p className="mt-8 text-center text-sm text-[#788278]">
                Tidak ada data UMKM yang sesuai dengan filter.
              </p>
            ) : (
              <div className="mt-5 space-y-3">
                {filteredUmkm.map((row) => (
                  <div
                    key={row.id}
                    className="flex flex-col gap-4 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-4 lg:flex-row lg:items-center lg:justify-between"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#788278]">
                        <span className="font-semibold text-[#5B8C68]">
                          {row.category?.name ?? 'Kategori'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={cn(
                            'font-semibold',
                            row.status === 'approved'
                              ? 'text-[#245C43]'
                              : row.status === 'pending'
                                ? 'text-[#8F5B00]'
                                : 'text-red-700'
                          )}
                        >
                          {UMKM_STATUS_LABELS[row.status]}
                        </span>
                        {row.featured && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 font-semibold text-[#245C43]">
                              <Star className="h-3 w-3 fill-current" aria-hidden="true" />
                              Pilihan
                            </span>
                          </>
                        )}
                      </div>
                      <h3 className="text-base font-bold text-[#26352C]">
                        {row.business_name}
                      </h3>
                      <p className="text-xs text-[#788278]">
                        {row.location?.name ?? 'Lokasi'} · {row.location?.address ?? ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        disabled={updatingUmkmId === row.id || row.status === 'approved'}
                        onClick={() =>
                          void handleUmkmDecision(row.id, 'approved', row.featured)
                        }
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Setujui</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={updatingUmkmId === row.id || row.status === 'rejected'}
                        onClick={() =>
                          void handleUmkmDecision(row.id, 'rejected', row.featured)
                        }
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Tolak</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={updatingUmkmId === row.id}
                        onClick={() =>
                          void handleUmkmDecision(row.id, row.status, !row.featured)
                        }
                      >
                        <Star className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{row.featured ? 'Lepas Pilihan' : 'Jadikan Pilihan'}</span>
                      </Button>
                      {row.status === 'approved' && (
                        <Button asChild size="sm" variant="ghost">
                          <Link to={`/umkm/${row.slug}`}>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          </Link>
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        ) : activeTab === 'pengguna' ? (
          <Card className="p-5 sm:p-6">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="relative flex-1 max-w-md">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#788278]"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={userQuery}
                  onChange={(e) => setUserQuery(e.target.value)}
                  placeholder="Cari nama pengguna atau nomor telepon..."
                  className="pl-10"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(['all', ...VALID_USER_ROLES] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setUserRoleFilter(r)}
                    className={cn(
                      'rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer',
                      userRoleFilter === r
                        ? 'bg-[#245C43] text-white'
                        : 'bg-[#E8F0E8]/70 text-[#26352C] hover:bg-[#E8F0E8]'
                    )}
                  >
                    {r === 'all' ? 'Semua' : getRoleLabel(r)}
                  </button>
                ))}
              </div>
            </div>

            {filteredProfiles.length === 0 ? (
              <p className="mt-8 text-center text-sm text-[#788278]">
                Tidak ada pengguna yang cocok dengan filter.
              </p>
            ) : (
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[600px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#DCE5DC] text-xs font-semibold text-[#788278]">
                      <th className="py-3 pr-4">Nama Lengkap</th>
                      <th className="py-3 pr-4">Telepon</th>
                      <th className="py-3 pr-4">Peran Saat Ini</th>
                      <th className="py-3 pr-4">Ubah Peran</th>
                      <th className="py-3">Terdaftar</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DCE5DC]">
                    {filteredProfiles.map((row) => {
                      const isSelf = row.id === user?.id;
                      return (
                        <tr key={row.id} className="text-xs text-[#26352C]">
                          <td className="py-3.5 pr-4 font-semibold">
                            {row.full_name}
                            {isSelf && (
                              <span className="ml-1.5 font-normal text-[#5B8C68]">
                                (Anda)
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 pr-4 text-[#788278] tabular-nums">
                            {row.phone || '—'}
                          </td>
                          <td className="py-3.5 pr-4 font-medium text-[#245C43]">
                            {getRoleLabel(row.role)}
                          </td>
                          <td className="py-3.5 pr-4">
                            <select
                              aria-label={`Ubah peran ${row.full_name}`}
                              value={row.role}
                              disabled={updatingUserId === row.id || isSelf}
                              onChange={(e) =>
                                void handleRoleChange(row.id, e.target.value as UserRole)
                              }
                              className="rounded-lg border border-[#DCE5DC] bg-white px-2.5 py-1.5 text-xs font-medium text-[#26352C] disabled:opacity-60"
                            >
                              {VALID_USER_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {getRoleLabel(r)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3.5 text-[#788278] tabular-nums whitespace-nowrap">
                            {new Date(row.created_at).toLocaleDateString('id-ID', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        ) : (
          <div className="grid gap-6 lg:grid-cols-12">
            <Card className="p-6 lg:col-span-6">
              <div className="flex items-center gap-2 border-b border-[#DCE5DC] pb-3">
                <BarChart3 className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-[#26352C]">
                  Laporan Ringkas &amp; Ekspor CSV
                </h2>
              </div>
              <div className="mt-4 space-y-2">
                <p className="text-xs font-semibold text-[#26352C]">
                  Sebaran UMKM berdasarkan Kategori
                </p>
                {categoryBreakdown.length === 0 ? (
                  <p className="text-xs text-[#788278]">Belum ada data UMKM.</p>
                ) : (
                  <dl className="divide-y divide-[#DCE5DC] text-xs">
                    {categoryBreakdown.map(([catName, count]) => (
                      <div key={catName} className="flex items-center justify-between py-2">
                        <dt className="text-[#788278]">{catName}</dt>
                        <dd className="font-semibold text-[#26352C] tabular-nums">
                          {count} usaha
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>

              <div className="mt-6 flex flex-wrap gap-2.5">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleExportUmkmCsv}
                  disabled={(snapshot?.umkmList.length ?? 0) === 0}
                >
                  <FileDown className="h-4 w-4" aria-hidden="true" />
                  <span>Unduh Laporan UMKM</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleExportUsersCsv}
                  disabled={(snapshot?.profiles.length ?? 0) === 0}
                >
                  <FileDown className="h-4 w-4" aria-hidden="true" />
                  <span>Unduh Laporan Pengguna</span>
                </Button>
              </div>
            </Card>

            <Card className="p-6 lg:col-span-6">
              <div className="flex items-center gap-2 border-b border-[#DCE5DC] pb-3">
                <Settings className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-[#26352C]">
                  Pengaturan Platform
                </h2>
              </div>
              <dl className="mt-4 divide-y divide-[#DCE5DC] text-xs">
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#788278]">Area Layanan JEKIY</dt>
                  <dd className="font-semibold text-[#26352C] text-right">
                    {(() => {
                      const areas = Array.from(
                        new Set(
                          (snapshot?.umkmList ?? [])
                            .map((u) => u.location?.district?.trim())
                            .filter((d): d is string => Boolean(d))
                        )
                      );
                      return areas.length > 0
                        ? areas.join(', ')
                        : 'Mengikuti lokasi UMKM terdaftar';
                    })()}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#788278]">Zona Waktu Operasional</dt>
                  <dd className="font-semibold text-[#26352C]">WIB (Asia/Jakarta)</dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#788278]">Moderasi Publik UMKM</dt>
                  <dd className="font-semibold text-[#245C43]">Wajib Approved (RLS)</dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-[#788278]">Modul Pesanan &amp; Pengiriman</dt>
                  <dd className="font-medium text-[#788278]">
                    {metrics?.ordersTableAvailable
                      ? 'Tabel orders tersedia'
                      : 'Dijadwalkan pada tahap berikutnya'}
                  </dd>
                </div>
              </dl>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
}
