export type DepositStatus =
  | 'unpaid'
  | 'pending_verification'
  | 'verified'
  | 'overdue';

export const DEFAULT_PRODUCT_COMMISSION_PERCENT = 10;
export const DEFAULT_SHIPPING_COMMISSION_PERCENT = 10;
export const DEFAULT_DEPOSIT_DEADLINE_HOUR = 21;
export const DEFAULT_DEPOSIT_DEADLINE_MINUTE = 0;
export const JAKARTA_TIMEZONE = 'Asia/Jakarta';

export const DEPOSIT_STATUS_LABELS: Record<DepositStatus, string> = {
  unpaid: 'Belum Disetor',
  pending_verification: 'Menunggu Verifikasi',
  verified: 'Lunas',
  overdue: 'Terlambat',
};

export interface OrderCommissionSplitInput {
  productSubtotal: number;
  shippingFee: number;
  productCommissionPercent?: number;
  shippingCommissionPercent?: number;
  /** Optional frozen shipping split from public.orders */
  existingJekiyShippingShare?: number | null;
  existingDriverShippingShare?: number | null;
}

export interface OrderCommissionSplit {
  productSubtotal: number;
  umkmShare: number;
  jekiyProductCommission: number;
  productCommissionPercent: number;
  shippingFee: number;
  driverShippingShare: number;
  jekiyShippingCommission: number;
  shippingCommissionPercent: number;
  totalDriverDeposit: number;
}

/**
 * Exact JEKIY daily commission split formula:
 * - Product subtotal: JEKIY gets 10% (rounded), UMKM gets remainder (exact conservation).
 * - Shipping fee: reuses order's frozen jekiy_share & driver_share when present,
 *   otherwise JEKIY gets 10% (rounded) and Driver gets remainder.
 * - Total deposit driver owes JEKIY = jekiyProductCommission + jekiyShippingCommission.
 */
export function calculateOrderCommissionSplit(
  input: OrderCommissionSplitInput
): OrderCommissionSplit {
  const productCommissionPercent =
    input.productCommissionPercent ?? DEFAULT_PRODUCT_COMMISSION_PERCENT;
  const shippingCommissionPercent =
    input.shippingCommissionPercent ?? DEFAULT_SHIPPING_COMMISSION_PERCENT;

  const productSubtotal = Math.max(
    0,
    Math.round(Number.isFinite(input.productSubtotal) ? input.productSubtotal : 0)
  );
  const jekiyProductCommission = Math.round(
    productSubtotal * (productCommissionPercent / 100)
  );
  const umkmShare = productSubtotal - jekiyProductCommission;

  const shippingFee = Math.max(
    0,
    Math.round(Number.isFinite(input.shippingFee) ? input.shippingFee : 0)
  );

  let jekiyShippingCommission: number;
  let driverShippingShare: number;

  if (
    input.existingJekiyShippingShare !== null &&
    input.existingJekiyShippingShare !== undefined &&
    input.existingDriverShippingShare !== null &&
    input.existingDriverShippingShare !== undefined &&
    Number.isFinite(Number(input.existingJekiyShippingShare)) &&
    Number.isFinite(Number(input.existingDriverShippingShare))
  ) {
    jekiyShippingCommission = Math.max(0, Math.round(Number(input.existingJekiyShippingShare)));
    driverShippingShare = Math.max(0, Math.round(Number(input.existingDriverShippingShare)));
  } else {
    jekiyShippingCommission = Math.round(
      shippingFee * (shippingCommissionPercent / 100)
    );
    driverShippingShare = shippingFee - jekiyShippingCommission;
  }

  return {
    productSubtotal,
    umkmShare,
    jekiyProductCommission,
    productCommissionPercent,
    shippingFee,
    driverShippingShare,
    jekiyShippingCommission,
    shippingCommissionPercent,
    totalDriverDeposit: jekiyProductCommission + jekiyShippingCommission,
  };
}

/**
 * Returns the YYYY-MM-DD calendar date strictly in Asia/Jakarta (WIB, UTC+7).
 */
export function getJakartaDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: JAKARTA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Builds an explicit WIB (+07:00) deadline timestamp string for a given YYYY-MM-DD date.
 */
export function getJakartaDueAtIso(
  depositDate: string,
  hour: number = DEFAULT_DEPOSIT_DEADLINE_HOUR,
  minute: number = DEFAULT_DEPOSIT_DEADLINE_MINUTE
): string {
  const hh = String(Math.max(0, Math.min(23, Math.floor(hour)))).padStart(2, '0');
  const mm = String(Math.max(0, Math.min(59, Math.floor(minute)))).padStart(2, '0');
  return `${depositDate}T${hh}:${mm}:00+07:00`;
}

export function isPastJakartaDeadline(
  dueAtIso: string,
  now: Date = new Date()
): boolean {
  const dueMs = new Date(dueAtIso).getTime();
  if (!Number.isFinite(dueMs)) return false;
  return now.getTime() > dueMs;
}

/**
 * Computes effective deposit status without requiring a cron job:
 * any 'unpaid' deposit strictly past 21:00 WIB is displayed as 'overdue' (Terlambat).
 */
export function getEffectiveDepositStatus(
  storedStatus: DepositStatus,
  dueAtIso: string,
  now: Date = new Date()
): DepositStatus {
  if (storedStatus === 'unpaid' && isPastJakartaDeadline(dueAtIso, now)) {
    return 'overdue';
  }
  return storedStatus;
}

export function formatJakartaDateLabel(depositDate: string): string {
  const parsed = new Date(`${depositDate}T12:00:00+07:00`);
  if (!Number.isFinite(parsed.getTime())) return depositDate;
  return parsed.toLocaleDateString('id-ID', {
    timeZone: JAKARTA_TIMEZONE,
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

export function formatJakartaDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) return '—';
  return `${parsed.toLocaleString('id-ID', {
    timeZone: JAKARTA_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })} WIB`;
}

export function formatRupiah(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  return `Rp${Math.round(Number(amount)).toLocaleString('id-ID')}`;
}

export const ALLOWED_PROOF_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

export const MAX_PROOF_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateDepositProofFile(file: File | null | undefined): string | null {
  if (!file) {
    return 'Pilih berkas bukti transfer terlebih dahulu.';
  }
  if (!(ALLOWED_PROOF_MIME_TYPES as readonly string[]).includes(file.type)) {
    return 'Format bukti transfer harus berupa JPG, PNG, WebP, atau PDF.';
  }
  if (file.size <= 0) {
    return 'Berkas bukti transfer kosong.';
  }
  if (file.size > MAX_PROOF_FILE_SIZE_BYTES) {
    return 'Ukuran berkas bukti transfer maksimal 5 MB.';
  }
  return null;
}

export function isSafeStorageObjectPath(path: string | null | undefined): boolean {
  if (!path) return false;
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) {
    return false;
  }
  return /^[0-9a-f-]+\/[a-zA-Z0-9._-]+$/i.test(trimmed);
}

export const DEPOSIT_PAYMENT_METHOD_LABELS: Record<'bank_transfer' | 'qris', string> = {
  bank_transfer: 'Transfer Bank',
  qris: 'QRIS',
};

export const DEPOSIT_VERIFICATION_EVENT_LABELS: Record<
  'proof_submitted' | 'proof_resubmitted' | 'approved' | 'rejected',
  string
> = {
  proof_submitted: 'Bukti pembayaran dikirim',
  proof_resubmitted: 'Bukti pembayaran dikirim ulang',
  approved: 'Diverifikasi Lunas oleh Admin',
  rejected: 'Bukti pembayaran ditolak Admin',
};

export const ALLOWED_QRIS_IMAGE_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export function validateQrisImageFile(file: File | null | undefined): string | null {
  if (!file) {
    return 'Pilih gambar QRIS terlebih dahulu.';
  }
  if (!(ALLOWED_QRIS_IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) {
    return 'Format gambar QRIS harus berupa JPG, PNG, atau WebP.';
  }
  if (file.size <= 0) {
    return 'Berkas gambar QRIS kosong.';
  }
  if (file.size > MAX_PROOF_FILE_SIZE_BYTES) {
    return 'Ukuran gambar QRIS maksimal 5 MB.';
  }
  return null;
}

export function isSafeQrisObjectPath(path: string | null | undefined): boolean {
  if (!path) return false;
  const trimmed = path.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('..') || trimmed.includes('\\')) {
    return false;
  }
  return /^qris\/[a-zA-Z0-9._-]+$/i.test(trimmed);
}

export const DEFAULT_QRIS_INSTRUCTIONS =
  '1. Pindai kode QRIS resmi JEKIY menggunakan aplikasi bank atau e-wallet Anda.\n2. Pastikan nama merchant sesuai sebelum melakukan pembayaran.\n3. Masukkan nominal tepat sesuai Total Setoran yang harus dibayar.\n4. Simpan tangkapan layar/struk pembayaran lalu unggah sebagai bukti.\n5. Status akan berubah menjadi Menunggu Verifikasi hingga Admin menyetujui.';

