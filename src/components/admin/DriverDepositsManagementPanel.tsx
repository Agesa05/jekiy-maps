import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Filter,
  History,
  Info,
  Landmark,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Upload,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import {
  DEFAULT_QRIS_INSTRUCTIONS,
  DEPOSIT_PAYMENT_METHOD_LABELS,
  DEPOSIT_STATUS_LABELS,
  DEPOSIT_VERIFICATION_EVENT_LABELS,
  formatJakartaDateLabel,
  formatJakartaDateTime,
  formatRupiah,
  getJakartaDateString,
  validateQrisImageFile,
} from '@/src/lib/commission';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  fetchAllDepositsForAdmin,
  fetchCommissionSettings,
  getDepositProofSignedUrl,
  getQrisImageSignedUrl,
  syncCompletedCommissionsAsAdmin,
  updateCommissionSettingsAsAdmin,
  uploadOfficialQrisImageAsAdmin,
  verifyDriverDepositAsAdmin,
  type CommissionSettingsResult,
  type DriverDepositsQueryResult,
} from '@/src/services/commissionService';
import type {
  DepositStatus,
  DriverDailyDepositWithEntries,
  ProfileRow,
} from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

interface DriverDepositsManagementPanelProps {
  drivers: ProfileRow[];
  allProfiles?: ProfileRow[];
}

function statusStyleClass(status: DepositStatus): string {
  switch (status) {
    case 'verified':
      return 'bg-[#E8F0E8] text-[#245C43] border-[#5B8C68]/40';
    case 'pending_verification':
      return 'bg-amber-50 text-[#8F5B00] border-amber-200';
    case 'overdue':
      return 'bg-red-50 text-red-700 border-red-200';
    default:
      return 'bg-[#F8F5EC] text-[#26352C] border-[#DCE5DC]';
  }
}

export function DriverDepositsManagementPanel({
  drivers,
  allProfiles = [],
}: DriverDepositsManagementPanelProps) {
  const todayWib = useMemo(() => getJakartaDateString(), []);

  const [depositsResult, setDepositsResult] =
    useState<DriverDepositsQueryResult | null>(null);
  const [settingsResult, setSettingsResult] =
    useState<CommissionSettingsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Filters
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [driverFilter, setDriverFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | DepositStatus>('all');

  // Expanded & per-card actions
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [expandedLogsId, setExpandedLogsId] = useState<string | null>(null);
  const [actionNotes, setActionNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  // Signed proof modal state
  const [proofPreview, setProofPreview] = useState<{
    deposit: DriverDailyDepositWithEntries;
    url: string;
    isPdf: boolean;
  } | null>(null);

  // Settings form (Bank + QRIS + Tariff)
  const [showSettingsForm, setShowSettingsForm] = useState(false);
  const [pctInput, setPctInput] = useState('10');
  const [deadlineHourInput, setDeadlineHourInput] = useState('21');
  const [deadlineMinuteInput, setDeadlineMinuteInput] = useState('0');
  const [bankNameInput, setBankNameInput] = useState('');
  const [accountNumberInput, setAccountNumberInput] = useState('');
  const [accountHolderInput, setAccountHolderInput] = useState('');
  const [qrisEnabledInput, setQrisEnabledInput] = useState(false);
  const [qrisMerchantNameInput, setQrisMerchantNameInput] = useState('');
  const [qrisImagePathInput, setQrisImagePathInput] = useState<string | null>(null);
  const [qrisInstructionsInput, setQrisInstructionsInput] = useState('');
  const [qrisPreviewUrl, setQrisPreviewUrl] = useState<string | null>(null);
  const [uploadingQris, setUploadingQris] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const qrisFileInputRef = useRef<HTMLInputElement | null>(null);

  const profilesById = useMemo(() => {
    const map = new Map<string, ProfileRow>();
    for (const p of allProfiles) map.set(p.id, p);
    for (const d of drivers) map.set(d.id, d);
    return map;
  }, [allProfiles, drivers]);

  const resolveDriverName = (id: string | null | undefined) => {
    if (!id) return '—';
    return profilesById.get(id)?.full_name || `Pengguna (${id.slice(0, 8)}…)`;
  };

  const loadDeposits = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [depositsRes, settingsRes] = await Promise.all([
        fetchAllDepositsForAdmin({
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          driverId: driverFilter,
        }),
        fetchCommissionSettings(),
      ]);
      setDepositsResult(depositsRes);
      setSettingsResult(settingsRes);
      setPctInput(String(settingsRes.settings.product_commission_percent));
      setDeadlineHourInput(String(settingsRes.settings.daily_deadline_hour));
      setDeadlineMinuteInput(String(settingsRes.settings.daily_deadline_minute));
      setBankNameInput(settingsRes.settings.bank_name ?? '');
      setAccountNumberInput(settingsRes.settings.account_number ?? '');
      setAccountHolderInput(settingsRes.settings.account_holder ?? '');
      setQrisEnabledInput(Boolean(settingsRes.settings.qris_enabled));
      setQrisMerchantNameInput(settingsRes.settings.qris_merchant_name ?? '');
      setQrisImagePathInput(settingsRes.settings.qris_image_storage_path ?? null);
      setQrisInstructionsInput(
        settingsRes.settings.qris_instructions ?? DEFAULT_QRIS_INSTRUCTIONS
      );

      if (settingsRes.settings.qris_image_storage_path) {
        try {
          const url = await getQrisImageSignedUrl(
            settingsRes.settings.qris_image_storage_path
          );
          setQrisPreviewUrl(url);
        } catch {
          setQrisPreviewUrl(null);
        }
      } else {
        setQrisPreviewUrl(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memuat data setoran driver.'
      );
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, driverFilter]);

  useEffect(() => {
    void loadDeposits();
  }, [loadDeposits]);

  // Live updates when drivers upload proofs or new orders complete
  useEffect(() => {
    if (!supabase) return;
    const channel = supabase
      .channel('admin-driver-deposits-live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'driver_daily_deposits' },
        () => {
          void loadDeposits();
        }
      )
      .subscribe();

    return () => {
      void supabase?.removeChannel(channel);
    };
  }, [loadDeposits]);

  const allDeposits = depositsResult?.deposits ?? [];
  const filteredDeposits = useMemo(() => {
    if (statusFilter === 'all') return allDeposits;
    return allDeposits.filter((d) => d.effective_status === statusFilter);
  }, [allDeposits, statusFilter]);

  const metrics = useMemo(() => {
    const todayCommission = allDeposits
      .filter((d) => d.deposit_date === todayWib)
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const totalFiltered = filteredDeposits.reduce(
      (sum, d) => sum + d.total_deposit_due,
      0
    );
    const totalVerified = allDeposits
      .filter((d) => d.effective_status === 'verified')
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const totalPending = allDeposits
      .filter((d) => d.effective_status === 'pending_verification')
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const pendingCount = allDeposits.filter(
      (d) => d.effective_status === 'pending_verification'
    ).length;
    const totalArrears = allDeposits
      .filter(
        (d) => d.effective_status === 'unpaid' || d.effective_status === 'overdue'
      )
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const overdueCount = allDeposits.filter(
      (d) => d.effective_status === 'overdue'
    ).length;
    return {
      todayCommission,
      totalFiltered,
      totalVerified,
      totalPending,
      pendingCount,
      totalArrears,
      overdueCount,
    };
  }, [allDeposits, filteredDeposits, todayWib]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await syncCompletedCommissionsAsAdmin();
      if (!res.available) {
        setError(
          'Fungsi sinkronisasi belum tersedia. Jalankan migration 009_driver_daily_commission_deposits.sql di Supabase SQL Editor.'
        );
        return;
      }
      setFeedback(
        `Sinkronisasi selesai: ${res.backfilledOrders} pesanan selesai baru dicatat, ${res.overdueUpdated} setoran ditandai Terlambat.`
      );
      await loadDeposits();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal menyinkronkan komisi.'
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleUploadQrisImage = async (file: File | null) => {
    if (!file) return;
    const validationErr = validateQrisImageFile(file);
    if (validationErr) {
      setError(validationErr);
      if (qrisFileInputRef.current) qrisFileInputRef.current.value = '';
      return;
    }

    setUploadingQris(true);
    setError(null);
    setFeedback(null);
    try {
      const objectPath = await uploadOfficialQrisImageAsAdmin(file);
      const signedUrl = await getQrisImageSignedUrl(objectPath);
      setQrisImagePathInput(objectPath);
      setQrisPreviewUrl(signedUrl);
      if (qrisFileInputRef.current) qrisFileInputRef.current.value = '';
      setFeedback(
        'Gambar QRIS resmi berhasil diunggah. Klik "Simpan Pengaturan" agar tampil pada halaman Driver.'
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal mengunggah gambar QRIS.'
      );
    } finally {
      setUploadingQris(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    setError(null);
    setFeedback(null);
    try {
      await updateCommissionSettingsAsAdmin({
        productCommissionPercent: Number(pctInput),
        dailyDeadlineHour: Number(deadlineHourInput),
        dailyDeadlineMinute: Number(deadlineMinuteInput),
        bankName: bankNameInput,
        accountNumber: accountNumberInput,
        accountHolder: accountHolderInput,
        qrisEnabled: qrisEnabledInput,
        qrisMerchantName: qrisMerchantNameInput,
        qrisImageStoragePath: qrisImagePathInput,
        qrisInstructions: qrisInstructionsInput,
      });
      setFeedback(
        'Pengaturan rekening bank, QRIS resmi, & tarif komisi berhasil disimpan. Tarif lama pada transaksi yang sudah selesai tidak berubah.'
      );
      setShowSettingsForm(false);
      await loadDeposits();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal menyimpan pengaturan komisi.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleViewProof = async (deposit: DriverDailyDepositWithEntries) => {
    if (!deposit.proof_storage_path) return;
    setBusyId(`proof-${deposit.id}`);
    setError(null);
    try {
      const url = await getDepositProofSignedUrl(deposit.proof_storage_path);
      const isPdf =
        deposit.proof_mime_type === 'application/pdf' ||
        deposit.proof_storage_path.toLowerCase().endsWith('.pdf');
      setProofPreview({ deposit, url, isPdf });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memuat bukti pembayaran.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleVerify = async (
    deposit: DriverDailyDepositWithEntries,
    decision: 'approve' | 'reject'
  ) => {
    const note = (actionNotes[deposit.id] ?? '').trim();
    if (decision === 'reject' && !note) {
      setError(
        'Isi alasan penolakan pada kolom catatan sebelum menolak bukti pembayaran.'
      );
      return;
    }

    setBusyId(deposit.id);
    setError(null);
    setFeedback(null);
    try {
      await verifyDriverDepositAsAdmin({
        depositId: deposit.id,
        decision,
        note,
      });
      setActionNotes((prev) => ({ ...prev, [deposit.id]: '' }));
      setFeedback(
        decision === 'approve'
          ? `Setoran ${resolveDriverName(deposit.driver_id)} (${deposit.deposit_date}) diverifikasi Lunas.`
          : `Bukti pembayaran ${resolveDriverName(deposit.driver_id)} (${deposit.deposit_date}) ditolak dengan alasan tercatat.`
      );
      await loadDeposits();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Gagal memproses verifikasi setoran.'
      );
    } finally {
      setBusyId(null);
    }
  };

  if (depositsResult && !depositsResult.tableAvailable) {
    return (
      <Card className="p-6">
        <div className="flex items-start gap-3">
          <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#8F5B00]" aria-hidden="true" />
          <div className="space-y-1.5 text-sm">
            <h2 className="font-display font-bold text-[#26352C]">
              Tabel Setoran Komisi Driver Belum Tersedia
            </h2>
            <p className="text-xs leading-relaxed text-[#788278]">
              Jalankan migrasi{' '}
              <code className="font-mono font-semibold text-[#26352C]">
                supabase/migrations/009_driver_daily_commission_deposits.sql
              </code>{' '}
              lalu{' '}
              <code className="font-mono font-semibold text-[#26352C]">
                supabase/migrations/010_driver_deposit_qris.sql
              </code>{' '}
              di Supabase SQL Editor untuk mengaktifkan setoran harian, Transfer Bank, QRIS resmi JEKIY, dan riwayat verifikasi.
            </p>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top KPI Summary */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Komisi JEKIY Hari Ini</span>
            <Banknote className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#245C43] tabular-nums">
            {loading ? '—' : formatRupiah(metrics.todayCommission)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">
            Filter aktif: {formatRupiah(metrics.totalFiltered)}
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Menunggu Verifikasi</span>
            <Clock className="h-4 w-4 text-[#8F5B00]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#8F5B00] tabular-nums">
            {loading ? '—' : formatRupiah(metrics.totalPending)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">
            {metrics.pendingCount} setoran perlu diperiksa
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Total Lunas</span>
            <CheckCircle2 className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#245C43] tabular-nums">
            {loading ? '—' : formatRupiah(metrics.totalVerified)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">
            Sudah masuk verifikasi Admin
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Total Tunggakan</span>
            <AlertTriangle className="h-4 w-4 text-red-600" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-red-700 tabular-nums">
            {loading ? '—' : formatRupiah(metrics.totalArrears)}
          </p>
          <p className="mt-0.5 text-[11px] text-red-700">
            {metrics.overdueCount} setoran melewati 21.00 WIB
          </p>
        </Card>
      </div>

      {/* Filters & Actions */}
      <Card className="p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-sm font-bold text-[#26352C]">
            <Filter className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
            <span>Filter Setoran Driver</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setShowSettingsForm((prev) => !prev)}
            >
              <Landmark className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Rekening, QRIS &amp; Tarif</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={syncing || loading}
              onClick={() => void handleSync()}
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5', syncing && 'animate-spin')}
                aria-hidden="true"
              />
              <span>{syncing ? 'Menyinkronkan...' : 'Sinkronkan Komisi'}</span>
            </Button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
              Dari Tanggal (WIB)
            </label>
            <Input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-10 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
              Sampai Tanggal (WIB)
            </label>
            <Input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-10 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
              Driver
            </label>
            <select
              value={driverFilter}
              onChange={(e) => setDriverFilter(e.target.value)}
              className="h-10 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C]"
            >
              <option value="all">Semua Driver</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.full_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
              Status Setoran
            </label>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | DepositStatus)}
              className="h-10 w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 text-xs text-[#26352C]"
            >
              <option value="all">Semua Status</option>
              <option value="unpaid">Belum Disetor</option>
              <option value="pending_verification">Menunggu Verifikasi</option>
              <option value="verified">Lunas</option>
              <option value="overdue">Terlambat</option>
            </select>
          </div>
          <div className="flex items-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDateFrom(todayWib);
                setDateTo(todayWib);
              }}
              className="h-10 flex-1"
            >
              Hari Ini
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDateFrom('');
                setDateTo('');
                setDriverFilter('all');
                setStatusFilter('all');
              }}
              className="h-10"
            >
              Reset
            </Button>
          </div>
        </div>

        {/* Collapsible Bank, QRIS & Commission Settings */}
        {showSettingsForm && settingsResult?.tableAvailable && (
          <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/70 p-4 space-y-5">
            {/* Section 1: Commission & Bank Transfer */}
            <div className="space-y-3">
              <p className="text-xs font-bold text-[#26352C]">
                1. Tarif Komisi Produk &amp; Rekening Transfer Bank
              </p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                    Komisi Produk JEKIY (%)
                  </label>
                  <Input
                    type="number"
                    step="0.5"
                    min="0"
                    max="100"
                    value={pctInput}
                    onChange={(e) => setPctInput(e.target.value)}
                    className="h-9 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                    Jam Batas Setor (WIB)
                  </label>
                  <Input
                    type="number"
                    min="0"
                    max="23"
                    value={deadlineHourInput}
                    onChange={(e) => setDeadlineHourInput(e.target.value)}
                    className="h-9 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                    Menit Batas Setor
                  </label>
                  <Input
                    type="number"
                    min="0"
                    max="59"
                    value={deadlineMinuteInput}
                    onChange={(e) => setDeadlineMinuteInput(e.target.value)}
                    className="h-9 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                    Nama Bank
                  </label>
                  <Input
                    type="text"
                    value={bankNameInput}
                    onChange={(e) => setBankNameInput(e.target.value)}
                    placeholder="Mis. BCA / BRI / Mandiri"
                    className="h-9 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                    Nomor Rekening
                  </label>
                  <Input
                    type="text"
                    value={accountNumberInput}
                    onChange={(e) => setAccountNumberInput(e.target.value)}
                    placeholder="1234567890"
                    className="h-9 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                    Atas Nama
                  </label>
                  <Input
                    type="text"
                    value={accountHolderInput}
                    onChange={(e) => setAccountHolderInput(e.target.value)}
                    placeholder="JEKIY Official"
                    className="h-9 bg-white text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Section 2: Static QRIS Configuration */}
            <div className="space-y-3 border-t border-[#DCE5DC] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-xs font-bold text-[#26352C]">
                  <QrCode className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                  <span>2. Pengaturan QRIS Statis Resmi JEKIY</span>
                </p>
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#26352C] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={qrisEnabledInput}
                    onChange={(e) => setQrisEnabledInput(e.target.checked)}
                    className="h-4 w-4 accent-[#245C43]"
                  />
                  <span>Aktifkan pembayaran QRIS</span>
                </label>
              </div>

              {!settingsResult.qrisColumnsAvailable && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    Jalankan migrasi{' '}
                    <code className="font-mono font-semibold">
                      010_driver_deposit_qris.sql
                    </code>{' '}
                    di Supabase SQL Editor terlebih dahulu untuk menyimpan pengaturan QRIS resmi.
                  </span>
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-12">
                <div className="space-y-3 lg:col-span-7">
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                      Nama Merchant QRIS
                    </label>
                    <Input
                      type="text"
                      value={qrisMerchantNameInput}
                      onChange={(e) => setQrisMerchantNameInput(e.target.value)}
                      placeholder="Mis. JEKIY Official"
                      className="h-9 bg-white text-xs"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                      Unggah Gambar QRIS Resmi (JPG, PNG, WebP · maks. 5 MB)
                    </label>
                    <input
                      ref={qrisFileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={uploadingQris}
                      onChange={(e) =>
                        void handleUploadQrisImage(e.target.files?.[0] ?? null)
                      }
                      className="block w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 py-2 text-xs text-[#26352C] file:mr-3 file:rounded-md file:border-0 file:bg-[#245C43] file:px-3 file:py-1 file:text-xs file:font-semibold file:text-white hover:file:bg-[#1D4A36]"
                    />
                    {uploadingQris && (
                      <p className="mt-1 text-[11px] text-[#5B8C68]">
                        Mengunggah gambar QRIS...
                      </p>
                    )}
                    {qrisImagePathInput && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#5B8C68]">
                        <span className="truncate font-mono">
                          {qrisImagePathInput}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setQrisImagePathInput(null);
                            setQrisPreviewUrl(null);
                            setQrisEnabledInput(false);
                          }}
                          className="shrink-0 font-semibold text-red-700 hover:underline cursor-pointer"
                        >
                          Hapus QRIS
                        </button>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                      Petunjuk Pembayaran QRIS
                    </label>
                    <textarea
                      rows={4}
                      value={qrisInstructionsInput}
                      onChange={(e) => setQrisInstructionsInput(e.target.value)}
                      className="w-full rounded-lg border border-[#DCE5DC] bg-white px-3 py-2 text-xs text-[#26352C] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#245C43]"
                    />
                  </div>
                </div>

                <div className="flex flex-col items-center justify-center rounded-xl border border-[#DCE5DC] bg-white p-3 text-center lg:col-span-5">
                  {qrisPreviewUrl ? (
                    <>
                      <img
                        src={qrisPreviewUrl}
                        alt="Pratinjau QRIS resmi JEKIY"
                        className="max-h-48 w-auto rounded-lg border border-[#DCE5DC] object-contain"
                      />
                      <p className="mt-2 text-[11px] font-medium text-[#245C43]">
                        Pratinjau QRIS Resmi
                      </p>
                    </>
                  ) : (
                    <div className="py-8 text-xs text-[#788278] space-y-1.5">
                      <Upload className="mx-auto h-6 w-6 text-[#5B8C68]" aria-hidden="true" />
                      <p>Belum ada gambar QRIS diunggah.</p>
                      <p className="text-[11px]">
                        QRIS tidak pernah ditanam langsung di kode aplikasi.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DCE5DC] pt-3">
              <span className="text-[11px] text-[#788278]">
                Perubahan tarif hanya berlaku untuk pesanan selesai berikutnya; snapshot lama tetap terkunci.
              </span>
              <Button
                type="button"
                size="sm"
                disabled={savingSettings || uploadingQris}
                onClick={() => void handleSaveSettings()}
              >
                {savingSettings ? 'Menyimpan...' : 'Simpan Pengaturan'}
              </Button>
            </div>
          </div>
        )}
      </Card>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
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

      {depositsResult?.errorMessage && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{depositsResult.errorMessage}</span>
        </div>
      )}

      {/* Deposits List */}
      {loading ? (
        <div className="h-56 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
      ) : filteredDeposits.length === 0 ? (
        <Card className="p-8 text-center">
          <Wallet className="mx-auto h-8 w-8 text-[#788278]" aria-hidden="true" />
          <p className="mt-2 text-sm font-bold text-[#26352C]">
            Tidak ada data setoran driver yang sesuai filter
          </p>
          <p className="mt-1 text-xs text-[#788278]">
            Setoran dibuat otomatis ketika driver menyelesaikan pesanan.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {filteredDeposits.map((deposit) => {
            const isExpanded = expandedId === deposit.id;
            const isLogsExpanded = expandedLogsId === deposit.id;
            return (
              <Card key={deposit.id} className="p-5 sm:p-6">
                <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-display text-base font-bold text-[#26352C]">
                        {resolveDriverName(deposit.driver_id)}
                      </span>
                      <span
                        className={cn(
                          'rounded-md border px-2 py-0.5 text-[11px] font-bold',
                          statusStyleClass(deposit.effective_status)
                        )}
                      >
                        {DEPOSIT_STATUS_LABELS[deposit.effective_status]}
                      </span>
                      {deposit.payment_method && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-[#DCE5DC] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#26352C]">
                          {deposit.payment_method === 'qris' ? (
                            <QrCode className="h-3 w-3 text-[#245C43]" aria-hidden="true" />
                          ) : (
                            <Landmark className="h-3 w-3 text-[#245C43]" aria-hidden="true" />
                          )}
                          {DEPOSIT_PAYMENT_METHOD_LABELS[deposit.payment_method]}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-[#788278] tabular-nums">
                      {formatJakartaDateLabel(deposit.deposit_date)} · {deposit.total_orders} pesanan selesai · Batas: {formatJakartaDateTime(deposit.due_at)}
                    </p>
                    {deposit.paid_at && (
                      <p className="mt-0.5 text-[11px] text-[#5B8C68] tabular-nums">
                        Pembayaran dikirim: {formatJakartaDateTime(deposit.paid_at)}
                        {deposit.payment_amount_submitted != null
                          ? ` · Nominal dikirim: ${formatRupiah(deposit.payment_amount_submitted)}`
                          : ''}
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/60 px-4 py-2 text-left sm:text-right shrink-0">
                    <p className="text-[11px] font-medium text-[#5B8C68]">
                      Total Setoran JEKIY
                    </p>
                    <p className="font-display text-lg font-extrabold text-[#245C43] tabular-nums">
                      {formatRupiah(deposit.total_deposit_due)}
                    </p>
                  </div>
                </div>

                {/* Split Summary */}
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4 text-xs tabular-nums">
                  <div className="rounded-lg bg-[#F8F5EC]/70 p-2.5">
                    <span className="text-[#788278]">Produk / UMKM (90%)</span>
                    <p className="font-semibold text-[#26352C]">
                      {formatRupiah(deposit.total_product_subtotal)} / {formatRupiah(deposit.total_umkm_share)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F8F5EC]/70 p-2.5">
                    <span className="text-[#788278]">Komisi Produk JEKIY</span>
                    <p className="font-bold text-[#245C43]">
                      {formatRupiah(deposit.total_product_commission)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F8F5EC]/70 p-2.5">
                    <span className="text-[#788278]">Ongkir / Driver (90%)</span>
                    <p className="font-semibold text-[#26352C]">
                      {formatRupiah(deposit.total_shipping_fee)} / {formatRupiah(deposit.total_driver_shipping_share)}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F8F5EC]/70 p-2.5">
                    <span className="text-[#788278]">Komisi Ongkir JEKIY</span>
                    <p className="font-bold text-[#245C43]">
                      {formatRupiah(deposit.total_shipping_commission)}
                    </p>
                  </div>
                </div>

                {/* Notes / Proof / Audit info */}
                <div className="mt-3 space-y-2 text-xs">
                  {deposit.driver_note && (
                    <p className="rounded-lg border border-[#DCE5DC] bg-white px-3 py-2 text-[#26352C]">
                      <strong>Catatan Driver:</strong> {deposit.driver_note}
                    </p>
                  )}
                  {deposit.rejection_reason && (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
                      <strong>Alasan Penolakan Terakhir:</strong> {deposit.rejection_reason}
                    </p>
                  )}
                  {deposit.verified_at && (
                    <p className="flex items-center gap-1.5 text-[#245C43] tabular-nums">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>
                        Diverifikasi Lunas: {formatJakartaDateTime(deposit.verified_at)} oleh{' '}
                        {resolveDriverName(deposit.verified_by)}
                        {deposit.admin_note ? ` · Catatan: ${deposit.admin_note}` : ''}
                      </span>
                    </p>
                  )}
                </div>

                {/* Actions Row */}
                <div className="mt-4 flex flex-col gap-3 border-t border-[#DCE5DC] pt-4 lg:flex-row lg:items-end lg:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    {deposit.proof_storage_path ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={busyId === `proof-${deposit.id}`}
                        onClick={() => void handleViewProof(deposit)}
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {busyId === `proof-${deposit.id}`
                            ? 'Membuka...'
                            : 'Lihat Bukti Pembayaran'}
                        </span>
                      </Button>
                    ) : (
                      <span className="text-[11px] font-medium text-[#788278]">
                        Belum ada bukti pembayaran diunggah
                      </span>
                    )}

                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        setExpandedId(isExpanded ? null : deposit.id)
                      }
                    >
                      {isExpanded
                        ? 'Tutup Rincian Pesanan'
                        : `Rincian Pesanan (${deposit.entries.length})`}
                    </Button>

                    {depositsResult?.verificationLogsAvailable && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setExpandedLogsId(isLogsExpanded ? null : deposit.id)
                        }
                      >
                        <History className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {isLogsExpanded
                            ? 'Tutup Riwayat'
                            : `Riwayat Verifikasi (${deposit.verification_logs.length})`}
                        </span>
                      </Button>
                    )}
                  </div>

                  {deposit.effective_status !== 'verified' && (
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <Input
                        type="text"
                        value={actionNotes[deposit.id] ?? ''}
                        onChange={(e) =>
                          setActionNotes((prev) => ({
                            ...prev,
                            [deposit.id]: e.target.value,
                          }))
                        }
                        placeholder="Catatan verifikasi / alasan penolakan (wajib jika tolak)"
                        className="h-9 w-full text-xs sm:w-64"
                      />
                      <div className="flex gap-2 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          disabled={busyId === deposit.id}
                          onClick={() => void handleVerify(deposit, 'approve')}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Setujui / Lunas</span>
                        </Button>
                        {deposit.effective_status === 'pending_verification' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === deposit.id}
                            onClick={() => void handleVerify(deposit, 'reject')}
                            className="border-red-200 text-red-700 hover:bg-red-50"
                          >
                            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Tolak</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Expandable Ledger Entries */}
                {isExpanded && deposit.entries.length > 0 && (
                  <div className="mt-4 overflow-x-auto border-t border-[#DCE5DC] pt-3">
                    <table className="w-full min-w-[680px] border-collapse text-left text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-[#DCE5DC] text-[11px] font-semibold text-[#788278]">
                          <th className="py-2 pr-3">Kode Pesanan</th>
                          <th className="py-2 pr-3">Selesai (WIB)</th>
                          <th className="py-2 pr-3">Produk</th>
                          <th className="py-2 pr-3">UMKM (90%)</th>
                          <th className="py-2 pr-3">Komisi Produk</th>
                          <th className="py-2 pr-3">Ongkir</th>
                          <th className="py-2 pr-3">Driver (90%)</th>
                          <th className="py-2 pr-3">Komisi Ongkir</th>
                          <th className="py-2 text-right">Setoran</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#DCE5DC]/70">
                        {deposit.entries.map((entry) => (
                          <tr key={entry.id}>
                            <td className="py-2 pr-3 font-mono font-bold text-[#245C43]">
                              {entry.order_code_snapshot}
                            </td>
                            <td className="py-2 pr-3 text-[#788278] whitespace-nowrap">
                              {formatJakartaDateTime(entry.order_completed_at)}
                            </td>
                            <td className="py-2 pr-3">
                              {formatRupiah(entry.product_subtotal_snapshot)}
                            </td>
                            <td className="py-2 pr-3 text-[#788278]">
                              {formatRupiah(entry.umkm_share_snapshot)}
                            </td>
                            <td className="py-2 pr-3 font-semibold text-[#245C43]">
                              {formatRupiah(entry.jekiy_product_commission_snapshot)}
                            </td>
                            <td className="py-2 pr-3">
                              {formatRupiah(entry.shipping_fee_snapshot)}
                            </td>
                            <td className="py-2 pr-3 text-[#5B8C68]">
                              {formatRupiah(entry.driver_shipping_share_snapshot)}
                            </td>
                            <td className="py-2 pr-3 font-semibold text-[#245C43]">
                              {formatRupiah(entry.jekiy_shipping_commission_snapshot)}
                            </td>
                            <td className="py-2 text-right font-bold text-[#245C43]">
                              {formatRupiah(entry.total_driver_deposit_snapshot)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Expandable Verification History */}
                {isLogsExpanded && depositsResult?.verificationLogsAvailable && (
                  <div className="mt-4 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3.5 text-xs">
                    <p className="mb-2 font-semibold text-[#26352C]">
                      Riwayat Verifikasi Pembayaran
                    </p>
                    {deposit.verification_logs.length === 0 ? (
                      <p className="text-[#788278]">
                        Belum ada aktivitas pembayaran atau verifikasi tercatat.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {deposit.verification_logs.map((log) => (
                          <li
                            key={log.id}
                            className="rounded-lg border border-[#DCE5DC]/80 bg-white px-3 py-2"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1">
                              <span className="font-semibold text-[#26352C]">
                                {DEPOSIT_VERIFICATION_EVENT_LABELS[log.event_type]}
                                {log.payment_method
                                  ? ` · ${DEPOSIT_PAYMENT_METHOD_LABELS[log.payment_method]}`
                                  : ''}
                              </span>
                              <span className="text-[10px] text-[#788278] tabular-nums">
                                {formatJakartaDateTime(log.created_at)}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-[#788278] tabular-nums">
                              Oleh: {resolveDriverName(log.actor_id)} · Nominal:{' '}
                              {formatRupiah(log.amount)}
                              {log.notes ? ` · ${log.notes}` : ''}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* Private Signed-URL Proof Preview Modal */}
      {proofPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pratinjau bukti pembayaran"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-[#DCE5DC] bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#DCE5DC] pb-3">
              <div>
                <h3 className="font-display text-base font-bold text-[#26352C]">
                  Bukti Pembayaran{' '}
                  {proofPreview.deposit.payment_method
                    ? `(${DEPOSIT_PAYMENT_METHOD_LABELS[proofPreview.deposit.payment_method]})`
                    : ''}{' '}
                  — {resolveDriverName(proofPreview.deposit.driver_id)}
                </h3>
                <p className="text-xs text-[#788278]">
                  {formatJakartaDateLabel(proofPreview.deposit.deposit_date)} ·{' '}
                  {formatRupiah(
                    proofPreview.deposit.payment_amount_submitted ??
                      proofPreview.deposit.total_deposit_due
                  )}{' '}
                  (tautan sementara berlaku 5 menit)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProofPreview(null)}
                aria-label="Tutup pratinjau bukti pembayaran"
                className="rounded-lg p-1.5 text-[#788278] hover:bg-[#E8F0E8] hover:text-[#26352C] cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex max-h-[60vh] items-center justify-center overflow-auto rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3">
              {proofPreview.isPdf ? (
                <div className="py-8 text-center text-xs space-y-3">
                  <FileText className="mx-auto h-10 w-10 text-[#245C43]" aria-hidden="true" />
                  <p className="font-semibold text-[#26352C]">
                    {proofPreview.deposit.proof_file_name || 'Bukti Pembayaran (PDF)'}
                  </p>
                  <Button asChild size="sm">
                    <a
                      href={proofPreview.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Buka Berkas PDF</span>
                    </a>
                  </Button>
                </div>
              ) : (
                <img
                  src={proofPreview.url}
                  alt={`Bukti pembayaran ${resolveDriverName(proofPreview.deposit.driver_id)}`}
                  className="max-h-[55vh] rounded-lg object-contain"
                />
              )}
            </div>

            <div className="mt-4 flex flex-wrap justify-between gap-2">
              <Button asChild size="sm" variant="outline">
                <a
                  href={proofPreview.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Buka di Tab Baru</span>
                </a>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setProofPreview(null)}
              >
                Tutup
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
