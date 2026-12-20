import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  History,
  Info,
  Landmark,
  QrCode,
  Receipt,
  RefreshCw,
  ShieldCheck,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  DEFAULT_QRIS_INSTRUCTIONS,
  DEPOSIT_PAYMENT_METHOD_LABELS,
  DEPOSIT_STATUS_LABELS,
  DEPOSIT_VERIFICATION_EVENT_LABELS,
  formatJakartaDateLabel,
  formatJakartaDateTime,
  formatRupiah,
  getJakartaDateString,
  validateDepositProofFile,
} from '@/src/lib/commission';
import { supabase } from '@/src/lib/supabase';
import { cn } from '@/src/lib/utils';
import {
  fetchCommissionSettings,
  fetchDriverDeposits,
  getDepositProofSignedUrl,
  getQrisImageSignedUrl,
  uploadDepositProofAndSubmit,
  type CommissionSettingsResult,
  type DriverDepositsQueryResult,
} from '@/src/services/commissionService';
import type {
  CommissionSettingsRow,
  DepositStatus,
  DriverDailyDepositWithEntries,
} from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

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

function QrisPaymentModal({
  deposit,
  driverId,
  settings,
  qrisImageUrl,
  qrisLoading,
  qrisError,
  onClose,
  onSubmitted,
  onError,
}: {
  deposit: DriverDailyDepositWithEntries;
  driverId: string;
  settings: CommissionSettingsRow;
  qrisImageUrl: string | null;
  qrisLoading: boolean;
  qrisError: string | null;
  onClose: () => void;
  onSubmitted: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [driverNote, setDriverNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const instructions =
    settings.qris_instructions?.trim() || DEFAULT_QRIS_INSTRUCTIONS;

  const isQrisReady = Boolean(
    settings.qris_enabled && settings.qris_image_storage_path
  );

  const handleFileChange = (file: File | null) => {
    setLocalError(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const err = validateDepositProofFile(file);
    if (err) {
      setSelectedFile(null);
      setLocalError(err);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
  };

  const handleSubmit = async () => {
    if (!isQrisReady) {
      setLocalError('QRIS resmi JEKIY belum diaktifkan oleh Admin.');
      return;
    }
    if (!selectedFile) {
      setLocalError('Pilih berkas bukti pembayaran QRIS terlebih dahulu.');
      return;
    }

    setSubmitting(true);
    setLocalError(null);
    try {
      await uploadDepositProofAndSubmit({
        depositId: deposit.id,
        driverId,
        file: selectedFile,
        driverNote,
        paymentMethod: 'qris',
      });
      await onSubmitted(
        `Bukti pembayaran QRIS untuk setoran ${formatJakartaDateLabel(deposit.deposit_date)} berhasil dikirim. Status kini: Menunggu Verifikasi.`
      );
      onClose();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Gagal mengirim bukti pembayaran QRIS.';
      setLocalError(msg);
      onError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pembayaran Setoran dengan QRIS"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
    >
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-[#DCE5DC] bg-white p-5 shadow-xl sm:p-6">
        <div className="flex items-start justify-between gap-3 border-b border-[#DCE5DC] pb-3">
          <div className="flex items-start gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E8F0E8] text-[#245C43]">
              <QrCode className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-display text-base font-bold text-[#26352C]">
                Bayar dengan QRIS
              </h2>
              <p className="text-xs text-[#788278]">
                Setoran {formatJakartaDateLabel(deposit.deposit_date)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal QRIS"
            className="rounded-lg p-1.5 text-[#788278] hover:bg-[#E8F0E8] hover:text-[#26352C] cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {/* Merchant & Total */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/70 p-3.5 text-xs">
              <p className="text-[#788278]">Nama Merchant</p>
              <p className="mt-1 font-display text-sm font-bold text-[#26352C]">
                {settings.qris_merchant_name?.trim() || 'Belum diatur Admin'}
              </p>
            </div>
            <div className="rounded-xl border border-[#5B8C68]/40 bg-[#E8F0E8]/60 p-3.5 text-xs">
              <p className="text-[#5B8C68]">Total Setoran yang Harus Dibayar</p>
              <p className="mt-1 font-display text-lg font-extrabold text-[#245C43] tabular-nums">
                {formatRupiah(deposit.total_deposit_due)}
              </p>
            </div>
          </div>

          {/* Official QRIS Image */}
          <div className="flex flex-col items-center justify-center rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/40 p-4 text-center">
            {!isQrisReady ? (
              <div className="py-6 space-y-2 text-xs text-[#8F5B00]">
                <Info className="mx-auto h-7 w-7" aria-hidden="true" />
                <p className="font-semibold text-[#26352C]">
                  QRIS resmi JEKIY belum diaktifkan oleh Admin
                </p>
                <p className="max-w-sm text-[#788278]">
                  Silakan gunakan metode Transfer Bank yang tersedia atau hubungi Admin untuk mengunggah QRIS resmi JEKIY.
                </p>
              </div>
            ) : qrisLoading ? (
              <div className="h-56 w-56 animate-pulse rounded-xl bg-[#DCE5DC]/50" />
            ) : qrisError ? (
              <div className="py-6 space-y-1 text-xs text-red-700">
                <AlertCircle className="mx-auto h-6 w-6" aria-hidden="true" />
                <p>{qrisError}</p>
              </div>
            ) : qrisImageUrl ? (
              <>
                <img
                  src={qrisImageUrl}
                  alt={`QRIS Resmi ${settings.qris_merchant_name || 'JEKIY'}`}
                  className="max-h-72 w-auto rounded-lg border border-[#DCE5DC] bg-white p-2 object-contain"
                />
                <p className="mt-2 text-[11px] font-medium text-[#5B8C68]">
                  QRIS Statis Resmi — verifikasi manual oleh Admin setelah bukti diunggah
                </p>
              </>
            ) : (
              <p className="py-6 text-xs text-[#788278]">
                Gambar QRIS belum tersedia.
              </p>
            )}
          </div>

          {/* Payment Instructions */}
          <div className="rounded-xl border border-[#DCE5DC] bg-white p-3.5 text-xs">
            <p className="font-bold text-[#26352C]">Petunjuk Pembayaran</p>
            <div className="mt-1.5 space-y-1 whitespace-pre-line leading-relaxed text-[#788278]">
              {instructions}
            </div>
          </div>

          {/* Upload QRIS Proof */}
          {isQrisReady && (
            <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-4 space-y-3">
              <p className="flex items-center gap-1.5 text-xs font-bold text-[#26352C]">
                <Upload className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                <span>Unggah Bukti Pembayaran QRIS</span>
              </p>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Bukti Pembayaran (JPG, PNG, WebP, atau PDF · maks. 5 MB)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                  className="block w-full rounded-lg border border-[#DCE5DC] bg-white px-2.5 py-2 text-xs text-[#26352C] file:mr-3 file:rounded-md file:border-0 file:bg-[#245C43] file:px-3 file:py-1 file:text-xs file:font-semibold file:text-white hover:file:bg-[#1D4A36]"
                />
                {selectedFile && (
                  <p className="mt-1 text-[11px] text-[#5B8C68]">
                    Dipilih: {selectedFile.name} ({(selectedFile.size / 1024).toFixed(0)} KB)
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Catatan Pembayaran (Opsional)
                </label>
                <Input
                  type="text"
                  value={driverNote}
                  onChange={(e) => setDriverNote(e.target.value)}
                  placeholder="Mis. Bayar via GoPay / DANA / m-Banking jam 19.45 WIB"
                  className="h-10 bg-white text-xs"
                />
              </div>

              <p className="text-[11px] text-[#788278]">
                Mengunggah bukti pembayaran tidak otomatis melunaskan setoran — status akan menjadi{' '}
                <strong className="text-[#8F5B00]">Menunggu Verifikasi</strong> sampai Admin menyetujui.
              </p>

              {localError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800"
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{localError}</span>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onClose}
                  disabled={submitting}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting || !selectedFile}
                  onClick={() => void handleSubmit()}
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {submitting ? 'Mengirim Bukti...' : 'Kirim Bukti Pembayaran QRIS'}
                  </span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DepositCard({
  deposit,
  driverId,
  deadlineLabel,
  isToday,
  qrisAvailable,
  verificationLogsAvailable,
  onOpenQris,
  onUploaded,
  onFeedback,
  onError,
}: {
  deposit: DriverDailyDepositWithEntries;
  driverId: string;
  deadlineLabel: string;
  isToday: boolean;
  qrisAvailable: boolean;
  verificationLogsAvailable: boolean;
  onOpenQris: (deposit: DriverDailyDepositWithEntries) => void;
  onUploaded: () => Promise<void>;
  onFeedback: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [driverNote, setDriverNote] = useState(deposit.driver_note ?? '');
  const [uploading, setUploading] = useState(false);
  const [openingProof, setOpeningProof] = useState(false);
  const [signedProofUrl, setSignedProofUrl] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(isToday);
  const [showLogs, setShowLogs] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isLockedForPayment =
    deposit.effective_status === 'verified' ||
    deposit.effective_status === 'pending_verification';
  const canPay = !isLockedForPayment && deposit.total_deposit_due > 0;

  const handleFileChange = (file: File | null) => {
    if (!file) {
      setSelectedFile(null);
      return;
    }
    const validationErr = validateDepositProofFile(file);
    if (validationErr) {
      setSelectedFile(null);
      onError(validationErr);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setSelectedFile(file);
  };

  const handleSubmitBankProof = async () => {
    if (!selectedFile) {
      onError('Pilih berkas bukti transfer terlebih dahulu.');
      return;
    }
    setUploading(true);
    try {
      await uploadDepositProofAndSubmit({
        depositId: deposit.id,
        driverId,
        file: selectedFile,
        driverNote,
        paymentMethod: 'bank_transfer',
      });
      setSelectedFile(null);
      setSignedProofUrl(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      onFeedback(
        `Bukti transfer bank untuk setoran tanggal ${formatJakartaDateLabel(deposit.deposit_date)} berhasil diunggah. Status kini: Menunggu Verifikasi.`
      );
      await onUploaded();
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal mengunggah bukti transfer.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleOpenProof = async () => {
    if (!deposit.proof_storage_path) return;
    setOpeningProof(true);
    try {
      const url = await getDepositProofSignedUrl(deposit.proof_storage_path);
      setSignedProofUrl(url);
    } catch (err) {
      onError(
        err instanceof Error ? err.message : 'Gagal membuka bukti pembayaran.'
      );
    } finally {
      setOpeningProof(false);
    }
  };

  return (
    <Card className="p-5 sm:p-6">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-[#DCE5DC] pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-bold text-[#26352C]">
              {formatJakartaDateLabel(deposit.deposit_date)}
            </span>
            {isToday && (
              <span className="rounded-md bg-[#245C43] px-2 py-0.5 text-[10px] font-bold text-white">
                Hari Ini
              </span>
            )}
            <span
              className={cn(
                'rounded-md border px-2 py-0.5 text-[11px] font-bold',
                statusStyleClass(deposit.effective_status)
              )}
            >
              {DEPOSIT_STATUS_LABELS[deposit.effective_status]}
            </span>
            {deposit.payment_method && (
              <span className="rounded-md border border-[#DCE5DC] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#26352C]">
                {DEPOSIT_PAYMENT_METHOD_LABELS[deposit.payment_method]}
              </span>
            )}
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-[#788278] tabular-nums">
            <span>{deposit.total_orders} pesanan selesai</span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3.5 w-3.5 text-[#5B8C68]" aria-hidden="true" />
              Batas setor: {deadlineLabel} ({formatJakartaDateTime(deposit.due_at)})
            </span>
          </p>
          {deposit.paid_at && (
            <p className="mt-1 text-[11px] text-[#5B8C68] tabular-nums">
              Waktu pembayaran dikirim: {formatJakartaDateTime(deposit.paid_at)}
              {deposit.payment_amount_submitted != null
                ? ` · Nominal: ${formatRupiah(deposit.payment_amount_submitted)}`
                : ''}
            </p>
          )}
        </div>

        <div className="rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/60 px-4 py-2.5 text-left sm:text-right shrink-0">
          <p className="text-[11px] font-medium text-[#5B8C68]">
            Total Setoran ke JEKIY
          </p>
          <p className="font-display text-xl font-extrabold text-[#245C43] tabular-nums">
            {formatRupiah(deposit.total_deposit_due)}
          </p>
        </div>
      </div>

      {/* Summary Grid */}
      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs tabular-nums">
        <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3">
          <p className="text-[#788278]">Total Harga Produk</p>
          <p className="mt-1 font-bold text-[#26352C]">
            {formatRupiah(deposit.total_product_subtotal)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#5B8C68]">
            Hak UMKM (90%): {formatRupiah(deposit.total_umkm_share)}
          </p>
        </div>
        <div className="rounded-xl border border-[#DCE5DC] bg-white p-3">
          <p className="text-[#788278]">Komisi Produk JEKIY</p>
          <p className="mt-1 font-bold text-[#245C43]">
            {formatRupiah(deposit.total_product_commission)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">Wajib disetor</p>
        </div>
        <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3">
          <p className="text-[#788278]">Total Ongkir</p>
          <p className="mt-1 font-bold text-[#26352C]">
            {formatRupiah(deposit.total_shipping_fee)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#5B8C68]">
            Hak Driver (90%): {formatRupiah(deposit.total_driver_shipping_share)}
          </p>
        </div>
        <div className="rounded-xl border border-[#DCE5DC] bg-white p-3">
          <p className="text-[#788278]">Komisi Ongkir JEKIY</p>
          <p className="mt-1 font-bold text-[#245C43]">
            {formatRupiah(deposit.total_shipping_commission)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">Wajib disetor</p>
        </div>
      </div>

      {/* Pending Verification Notice */}
      {deposit.effective_status === 'pending_verification' && (
        <div
          role="status"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-[#8F5B00]"
        >
          <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-bold text-[#26352C]">
              Pembayaran sedang menunggu verifikasi Admin
            </p>
            <p className="mt-0.5">
              Anda tidak dapat mengirim ulang pembayaran sementara bukti ini masih diperiksa. Jika ditolak, Anda dapat mengunggah ulang bukti pembayaran.
            </p>
          </div>
        </div>
      )}

      {/* Rejection alert */}
      {deposit.rejection_reason && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-bold">Bukti pembayaran sebelumnya ditolak Admin</p>
            <p className="mt-0.5">{deposit.rejection_reason}</p>
            <p className="mt-1 text-[11px]">
              Silakan bayar/unggah ulang bukti pembayaran melalui QRIS atau Transfer Bank.
            </p>
          </div>
        </div>
      )}

      {/* Verified note */}
      {deposit.effective_status === 'verified' && deposit.verified_at && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#5B8C68]/40 bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-bold">
              Setoran Lunas · Diverifikasi {formatJakartaDateTime(deposit.verified_at)}
            </p>
            {deposit.admin_note && <p className="mt-0.5">{deposit.admin_note}</p>}
          </div>
        </div>
      )}

      {/* Existing proof link */}
      {deposit.proof_storage_path && (
        <div className="mt-4 flex flex-col gap-2.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3.5 text-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
            <div className="min-w-0">
              <p className="truncate font-semibold text-[#26352C]">
                {deposit.proof_file_name || 'Bukti pembayaran tersimpan'}
              </p>
              <p className="text-[11px] text-[#788278] tabular-nums">
                Diunggah: {formatJakartaDateTime(deposit.proof_uploaded_at)}
                {deposit.payment_method
                  ? ` · ${DEPOSIT_PAYMENT_METHOD_LABELS[deposit.payment_method]}`
                  : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={openingProof}
              onClick={() => void handleOpenProof()}
            >
              <span>{openingProof ? 'Memuat...' : 'Siapkan Tautan Bukti'}</span>
            </Button>
            {signedProofUrl && (
              <Button asChild size="sm" variant="secondary">
                <a href={signedProofUrl} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Lihat Bukti</span>
                </a>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Payment Options: QRIS & Transfer Bank */}
      {canPay && (
        <div className="mt-4 space-y-3">
          {/* Primary QRIS CTA */}
          <div className="flex flex-col gap-3 rounded-xl border border-[#5B8C68]/40 bg-[#E8F0E8]/50 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5 text-xs">
              <QrCode className="mt-0.5 h-5 w-5 shrink-0 text-[#245C43]" aria-hidden="true" />
              <div>
                <p className="font-bold text-[#26352C]">Pembayaran via QRIS Resmi JEKIY</p>
                <p className="mt-0.5 text-[#788278]">
                  {qrisAvailable
                    ? 'Pindai QRIS statis resmi JEKIY lalu unggah bukti pembayaran untuk verifikasi manual Admin.'
                    : 'QRIS belum diaktifkan oleh Admin. Sementara gunakan Transfer Bank di bawah.'}
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() => onOpenQris(deposit)}
              className="shrink-0"
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>Bayar dengan QRIS</span>
            </Button>
          </div>

          {/* Existing Bank Transfer Upload Form */}
          <div className="rounded-xl border border-[#DCE5DC] bg-white p-4 space-y-3">
            <p className="flex items-center gap-1.5 text-xs font-bold text-[#26352C]">
              <Landmark className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
              <span>
                {deposit.rejection_reason
                  ? 'Unggah Ulang Bukti Transfer Bank'
                  : 'Transfer Bank — Unggah Bukti Transfer'}
              </span>
            </p>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Berkas Bukti (JPG, PNG, WebP, atau PDF · maks. 5 MB)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                  className="block w-full rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/50 px-2.5 py-2 text-xs text-[#26352C] file:mr-3 file:rounded-md file:border-0 file:bg-[#245C43] file:px-3 file:py-1 file:text-xs file:font-semibold file:text-white hover:file:bg-[#1D4A36]"
                />
                {selectedFile && (
                  <p className="mt-1 text-[11px] text-[#5B8C68]">
                    Dipilih: {selectedFile.name} ({(selectedFile.size / 1024).toFixed(0)} KB)
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Catatan Transfer (Opsional)
                </label>
                <Input
                  type="text"
                  value={driverNote}
                  onChange={(e) => setDriverNote(e.target.value)}
                  placeholder="Mis. Transfer BCA a.n. Andi jam 19.30 WIB"
                  className="h-10 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] text-[#788278]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#5B8C68]" aria-hidden="true" />
                Status berubah menjadi Menunggu Verifikasi hingga Admin menyetujui.
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={uploading || !selectedFile}
                onClick={() => void handleSubmitBankProof()}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{uploading ? 'Mengunggah...' : 'Kirim Bukti Transfer Bank'}</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Expandable order-by-order breakdown & verification logs */}
      <div className="mt-4 flex flex-wrap gap-5 border-t border-[#DCE5DC] pt-3">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="text-xs font-semibold text-[#245C43] hover:underline cursor-pointer"
        >
          {expanded
            ? `Sembunyikan rincian pesanan (${deposit.entries.length})`
            : `Lihat rincian per pesanan (${deposit.entries.length})`}
        </button>

        {verificationLogsAvailable && (
          <button
            type="button"
            onClick={() => setShowLogs((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-semibold text-[#5B8C68] hover:underline cursor-pointer"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {showLogs
                ? `Tutup riwayat verifikasi (${deposit.verification_logs.length})`
                : `Riwayat verifikasi (${deposit.verification_logs.length})`}
            </span>
          </button>
        )}
      </div>

      {expanded && deposit.entries.length > 0 && (
        <div className="mt-3 overflow-x-auto">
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
                <tr key={entry.id} className="text-[#26352C]">
                  <td className="py-2.5 pr-3 font-mono font-bold text-[#245C43]">
                    {entry.order_code_snapshot}
                  </td>
                  <td className="py-2.5 pr-3 text-[#788278] whitespace-nowrap">
                    {formatJakartaDateTime(entry.order_completed_at)}
                  </td>
                  <td className="py-2.5 pr-3">
                    {formatRupiah(entry.product_subtotal_snapshot)}
                  </td>
                  <td className="py-2.5 pr-3 text-[#788278]">
                    {formatRupiah(entry.umkm_share_snapshot)}
                  </td>
                  <td className="py-2.5 pr-3 font-semibold text-[#245C43]">
                    {formatRupiah(entry.jekiy_product_commission_snapshot)}{' '}
                    <span className="text-[10px] font-normal text-[#788278]">
                      ({entry.product_commission_percent_snapshot}%)
                    </span>
                  </td>
                  <td className="py-2.5 pr-3">
                    {formatRupiah(entry.shipping_fee_snapshot)}
                  </td>
                  <td className="py-2.5 pr-3 text-[#5B8C68]">
                    {formatRupiah(entry.driver_shipping_share_snapshot)}
                  </td>
                  <td className="py-2.5 pr-3 font-semibold text-[#245C43]">
                    {formatRupiah(entry.jekiy_shipping_commission_snapshot)}{' '}
                    <span className="text-[10px] font-normal text-[#788278]">
                      ({entry.shipping_commission_percent_snapshot}%)
                    </span>
                  </td>
                  <td className="py-2.5 text-right font-bold text-[#245C43]">
                    {formatRupiah(entry.total_driver_deposit_snapshot)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showLogs && verificationLogsAvailable && (
        <div className="mt-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3.5 text-xs">
          {deposit.verification_logs.length === 0 ? (
            <p className="text-[#788278]">
              Belum ada riwayat verifikasi untuk setoran ini.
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
                    Nominal: {formatRupiah(log.amount)}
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
}

export function DriverCommissionPage() {
  const { user, profile } = useAuth();
  const [depositsResult, setDepositsResult] =
    useState<DriverDepositsQueryResult | null>(null);
  const [settingsResult, setSettingsResult] =
    useState<CommissionSettingsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // QRIS modal state
  const [activeQrisDeposit, setActiveQrisDeposit] =
    useState<DriverDailyDepositWithEntries | null>(null);
  const [qrisImageUrl, setQrisImageUrl] = useState<string | null>(null);
  const [qrisLoading, setQrisLoading] = useState(false);
  const [qrisError, setQrisError] = useState<string | null>(null);

  const todayWib = useMemo(() => getJakartaDateString(), []);

  const loadData = useCallback(async () => {
    if (!user?.id) {
      setDepositsResult(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [depositsRes, settingsRes] = await Promise.all([
        fetchDriverDeposits(user.id),
        fetchCommissionSettings(),
      ]);
      setDepositsResult(depositsRes);
      setSettingsResult(settingsRes);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat data setoran komisi.'
      );
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Live updates when orders complete or Admin verifies/rejects deposits
  useEffect(() => {
    if (!supabase || !user?.id) return;
    const channel = supabase
      .channel(`driver-deposits-${user.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'driver_daily_deposits',
          filter: `driver_id=eq.${user.id}`,
        },
        () => {
          void loadData();
        }
      )
      .subscribe();

    return () => {
      void supabase?.removeChannel(channel);
    };
  }, [user?.id, loadData]);

  const handleOpenQrisModal = async (deposit: DriverDailyDepositWithEntries) => {
    setActiveQrisDeposit(deposit);
    setQrisError(null);
    const settings = settingsResult?.settings;
    if (!settings?.qris_enabled || !settings.qris_image_storage_path) {
      setQrisImageUrl(null);
      return;
    }

    setQrisLoading(true);
    try {
      const signed = await getQrisImageSignedUrl(settings.qris_image_storage_path);
      setQrisImageUrl(signed);
    } catch (err) {
      setQrisImageUrl(null);
      setQrisError(
        err instanceof Error ? err.message : 'Gagal memuat gambar QRIS resmi JEKIY.'
      );
    } finally {
      setQrisLoading(false);
    }
  };

  const deposits = depositsResult?.deposits ?? [];
  const todayDeposit = deposits.find((d) => d.deposit_date === todayWib) ?? null;

  const summary = useMemo(() => {
    const unpaidAndOverdueTotal = deposits
      .filter((d) => d.effective_status === 'unpaid' || d.effective_status === 'overdue')
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const pendingTotal = deposits
      .filter((d) => d.effective_status === 'pending_verification')
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const verifiedTotal = deposits
      .filter((d) => d.effective_status === 'verified')
      .reduce((sum, d) => sum + d.total_deposit_due, 0);
    const overdueCount = deposits.filter((d) => d.effective_status === 'overdue').length;
    return { unpaidAndOverdueTotal, pendingTotal, verifiedTotal, overdueCount };
  }, [deposits]);

  const settings = settingsResult?.settings;
  const deadlineLabel = settings
    ? `${String(settings.daily_deadline_hour).padStart(2, '0')}.${String(settings.daily_deadline_minute).padStart(2, '0')} WIB`
    : '21.00 WIB';

  const qrisAvailable = Boolean(
    settings?.qris_enabled && settings.qris_image_storage_path
  );

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#245C43] text-white">
            <Wallet className="h-6 w-6" aria-hidden="true" />
          </div>
          <div>
            <Link
              to="/driver"
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#5B8C68] hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Kembali ke Dashboard Driver</span>
            </Link>
            <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
              Setoran Komisi Harian
            </h1>
            <p className="mt-1 text-sm text-[#788278]">
              Halo, <strong className="text-[#26352C]">{profile?.full_name ?? user?.email}</strong>. Setor komisi JEKIY (10% produk + 10% ongkir) melalui <strong className="text-[#26352C]">QRIS</strong> atau <strong className="text-[#26352C]">Transfer Bank</strong> paling lambat pukul <strong className="text-[#26352C]">{deadlineLabel}</strong> setiap hari.
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void loadData()}
          disabled={loading}
        >
          <RefreshCw
            className={cn('h-4 w-4', loading && 'animate-spin')}
            aria-hidden="true"
          />
          <span>Muat Ulang</span>
        </Button>
      </div>

      {/* Payment Channels Info */}
      {settings && (settings.bank_name || settings.account_number || qrisAvailable) && (
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {(settings.bank_name || settings.account_number) && (
            <Card className="flex items-start gap-3 border-[#DCE5DC] bg-[#F8F5EC]/70 p-4">
              <Landmark className="mt-0.5 h-5 w-5 shrink-0 text-[#245C43]" aria-hidden="true" />
              <div className="text-xs">
                <p className="font-bold text-[#26352C]">Rekening Tujuan Transfer Bank</p>
                <p className="mt-0.5 text-[#26352C]">
                  {settings.bank_name || 'Bank'} ·{' '}
                  <strong className="font-mono">{settings.account_number || '—'}</strong>
                  {settings.account_holder ? ` a.n. ${settings.account_holder}` : ''}
                </p>
              </div>
            </Card>
          )}
          {qrisAvailable && (
            <Card className="flex items-start gap-3 border-[#5B8C68]/40 bg-[#E8F0E8]/50 p-4">
              <QrCode className="mt-0.5 h-5 w-5 shrink-0 text-[#245C43]" aria-hidden="true" />
              <div className="text-xs">
                <p className="font-bold text-[#26352C]">QRIS Statis Resmi JEKIY Aktif</p>
                <p className="mt-0.5 text-[#26352C]">
                  Merchant: <strong>{settings.qris_merchant_name || 'JEKIY'}</strong>
                </p>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* Summary Cards */}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Wajib Disetor Hari Ini</span>
            <Banknote className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#245C43] tabular-nums">
            {loading ? '—' : formatRupiah(todayDeposit?.total_deposit_due ?? 0)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">
            {todayDeposit
              ? `${todayDeposit.total_orders} pesanan · ${DEPOSIT_STATUS_LABELS[todayDeposit.effective_status]}`
              : 'Belum ada pesanan selesai hari ini'}
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Belum Disetor / Terlambat</span>
            <AlertTriangle className="h-4 w-4 text-red-600" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#26352C] tabular-nums">
            {loading ? '—' : formatRupiah(summary.unpaidAndOverdueTotal)}
          </p>
          <p className="mt-0.5 text-[11px] text-red-700">
            {summary.overdueCount > 0
              ? `${summary.overdueCount} setoran terlambat`
              : 'Tidak ada keterlambatan'}
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Menunggu Verifikasi</span>
            <Receipt className="h-4 w-4 text-[#8F5B00]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#8F5B00] tabular-nums">
            {loading ? '—' : formatRupiah(summary.pendingTotal)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">
            Sedang diperiksa Admin
          </p>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-[#788278]">
            <span>Total Lunas</span>
            <CheckCircle2 className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          </div>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#245C43] tabular-nums">
            {loading ? '—' : formatRupiah(summary.verifiedTotal)}
          </p>
          <p className="mt-0.5 text-[11px] text-[#788278]">
            Sudah diverifikasi Admin
          </p>
        </Card>
      </div>

      {/* Rules Reminder */}
      <div className="mt-4 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-3.5 text-xs text-[#26352C]">
        <p className="font-semibold">Ringkasan Pembagian Uang per Transaksi</p>
        <p className="mt-1 text-[#788278]">
          UMKM menerima <strong className="text-[#26352C]">90%</strong> harga produk · JEKIY menerima komisi{' '}
          <strong className="text-[#245C43]">
            {settings?.product_commission_percent ?? 10}%
          </strong>{' '}
          harga produk · Driver menerima <strong className="text-[#26352C]">90%</strong> ongkir · JEKIY menerima{' '}
          <strong className="text-[#245C43]">10%</strong> ongkir. Pembayaran via QRIS atau Transfer Bank wajib diverifikasi manual oleh Admin sebelum berstatus <strong className="text-[#245C43]">Lunas</strong>.
        </p>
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

      {/* Deposit History */}
      <div className="mt-6 space-y-4">
        <h2 className="font-display text-lg font-extrabold text-[#26352C]">
          Riwayat Setoran Komisi Harian
        </h2>

        {loading ? (
          <div className="h-48 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
        ) : depositsResult && !depositsResult.tableAvailable ? (
          <Card className="p-6">
            <div className="flex items-start gap-3">
              <Info className="mt-0.5 h-5 w-5 shrink-0 text-[#8F5B00]" aria-hidden="true" />
              <div className="space-y-1 text-xs">
                <h3 className="font-display text-base font-bold text-[#26352C]">
                  Modul Setoran Komisi Belum Aktif di Database
                </h3>
                <p className="leading-relaxed text-[#788278]">
                  Admin perlu menjalankan migrasi{' '}
                  <code className="font-mono font-semibold text-[#26352C]">
                    009_driver_daily_commission_deposits.sql
                  </code>{' '}
                  dan{' '}
                  <code className="font-mono font-semibold text-[#26352C]">
                    010_driver_deposit_qris.sql
                  </code>{' '}
                  di Supabase SQL Editor.
                </p>
              </div>
            </div>
          </Card>
        ) : depositsResult?.errorMessage ? (
          <Card className="p-6 text-xs text-red-700">{depositsResult.errorMessage}</Card>
        ) : deposits.length === 0 ? (
          <Card className="p-8 text-center">
            <p className="text-sm font-bold text-[#26352C]">
              Belum Ada Kewajiban Setoran Komisi
            </p>
            <p className="mt-1.5 text-xs text-[#788278]">
              Komisi akan dihitung otomatis setiap kali pesanan pengantaran Anda mencapai status <strong>Selesai</strong>.
            </p>
          </Card>
        ) : (
          deposits.map((deposit) => (
            <DepositCard
              key={deposit.id}
              deposit={deposit}
              driverId={user!.id}
              deadlineLabel={deadlineLabel}
              isToday={deposit.deposit_date === todayWib}
              qrisAvailable={qrisAvailable}
              verificationLogsAvailable={depositsResult?.verificationLogsAvailable ?? false}
              onOpenQris={(d) => void handleOpenQrisModal(d)}
              onUploaded={loadData}
              onFeedback={(msg) => {
                setError(null);
                setFeedback(msg);
              }}
              onError={(msg) => {
                setFeedback(null);
                setError(msg);
              }}
            />
          ))
        )}
      </div>

      {/* QRIS Payment Modal */}
      {activeQrisDeposit && settings && (
        <QrisPaymentModal
          deposit={activeQrisDeposit}
          driverId={user!.id}
          settings={settings}
          qrisImageUrl={qrisImageUrl}
          qrisLoading={qrisLoading}
          qrisError={qrisError}
          onClose={() => {
            setActiveQrisDeposit(null);
            setQrisImageUrl(null);
            setQrisError(null);
          }}
          onSubmitted={async (msg) => {
            setError(null);
            setFeedback(msg);
            await loadData();
          }}
          onError={(msg) => setError(msg)}
        />
      )}
    </div>
  );
}
