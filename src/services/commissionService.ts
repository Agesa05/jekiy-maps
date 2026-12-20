import { requireSupabaseClient, supabase } from '@/src/lib/supabase';
import {
  DEFAULT_DEPOSIT_DEADLINE_HOUR,
  DEFAULT_DEPOSIT_DEADLINE_MINUTE,
  DEFAULT_PRODUCT_COMMISSION_PERCENT,
  getEffectiveDepositStatus,
  isSafeQrisObjectPath,
  isSafeStorageObjectPath,
  validateDepositProofFile,
  validateQrisImageFile,
} from '@/src/lib/commission';
import type {
  CommissionSettingsRow,
  DepositPaymentMethod,
  DriverCommissionEntryRow,
  DriverDailyDepositRow,
  DriverDailyDepositWithEntries,
  DriverDepositVerificationLogRow,
} from '@/src/types';

export const DEPOSIT_PROOF_BUCKET = 'deposit-proofs';
export const QRIS_ASSETS_BUCKET = 'qris-assets';

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

function isMissingTableOrFunctionError(
  error: { code?: string; message?: string } | null
): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the table') ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
}

function isMissingQrisColumnError(
  error: { code?: string; message?: string } | null
): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    (code === '42703' || code === 'PGRST204' || msg.includes('could not find')) &&
    msg.includes('qris_')
  );
}

export interface CommissionSettingsResult {
  settings: CommissionSettingsRow;
  tableAvailable: boolean;
  qrisColumnsAvailable: boolean;
}

const DEFAULT_COMMISSION_SETTINGS: CommissionSettingsRow = {
  id: 1,
  product_commission_percent: DEFAULT_PRODUCT_COMMISSION_PERCENT,
  daily_deadline_hour: DEFAULT_DEPOSIT_DEADLINE_HOUR,
  daily_deadline_minute: DEFAULT_DEPOSIT_DEADLINE_MINUTE,
  bank_name: null,
  account_number: null,
  account_holder: null,
  qris_enabled: false,
  qris_merchant_name: null,
  qris_image_storage_path: null,
  qris_instructions: null,
  updated_at: '',
  updated_by: null,
};

export async function fetchCommissionSettings(): Promise<CommissionSettingsResult> {
  if (!supabase) {
    return {
      settings: { ...DEFAULT_COMMISSION_SETTINGS },
      tableAvailable: false,
      qrisColumnsAvailable: false,
    };
  }

  const { data, error } = await supabase
    .from('commission_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    return {
      settings: { ...DEFAULT_COMMISSION_SETTINGS },
      tableAvailable: false,
      qrisColumnsAvailable: false,
    };
  }

  if (!data) {
    return {
      settings: { ...DEFAULT_COMMISSION_SETTINGS },
      tableAvailable: true,
      qrisColumnsAvailable: true,
    };
  }

  const row = data as CommissionSettingsRow;
  const hasQrisCols = Object.prototype.hasOwnProperty.call(row, 'qris_enabled');
  return {
    settings: {
      ...row,
      product_commission_percent: Number(row.product_commission_percent),
      daily_deadline_hour: Number(row.daily_deadline_hour),
      daily_deadline_minute: Number(row.daily_deadline_minute),
      qris_enabled: Boolean(row.qris_enabled),
      qris_merchant_name: row.qris_merchant_name ?? null,
      qris_image_storage_path: row.qris_image_storage_path ?? null,
      qris_instructions: row.qris_instructions ?? null,
    },
    tableAvailable: true,
    qrisColumnsAvailable: hasQrisCols,
  };
}

export async function updateCommissionSettingsAsAdmin(input: {
  productCommissionPercent: number;
  dailyDeadlineHour: number;
  dailyDeadlineMinute: number;
  bankName?: string | null;
  accountNumber?: string | null;
  accountHolder?: string | null;
  qrisEnabled?: boolean;
  qrisMerchantName?: string | null;
  qrisImageStoragePath?: string | null;
  qrisInstructions?: string | null;
}): Promise<CommissionSettingsRow> {
  if (
    !Number.isFinite(input.productCommissionPercent) ||
    input.productCommissionPercent < 0 ||
    input.productCommissionPercent > 100
  ) {
    throw new Error('Persentase komisi produk harus berada di antara 0% hingga 100%.');
  }
  if (
    !Number.isInteger(input.dailyDeadlineHour) ||
    input.dailyDeadlineHour < 0 ||
    input.dailyDeadlineHour > 23
  ) {
    throw new Error('Jam batas setor harus antara 0 hingga 23 WIB.');
  }
  if (
    !Number.isInteger(input.dailyDeadlineMinute) ||
    input.dailyDeadlineMinute < 0 ||
    input.dailyDeadlineMinute > 59
  ) {
    throw new Error('Menit batas setor harus antara 0 hingga 59.');
  }

  if (input.qrisEnabled && !input.qrisImageStoragePath?.trim()) {
    throw new Error('Unggah gambar QRIS resmi JEKIY terlebih dahulu sebelum mengaktifkan pembayaran QRIS.');
  }
  if (input.qrisEnabled && !input.qrisMerchantName?.trim()) {
    throw new Error('Nama merchant QRIS wajib diisi sebelum mengaktifkan pembayaran QRIS.');
  }
  if (
    input.qrisImageStoragePath &&
    !isSafeQrisObjectPath(input.qrisImageStoragePath)
  ) {
    throw new Error('Jalur gambar QRIS tidak valid.');
  }

  const client = requireSupabaseClient();
  const payload: Record<string, unknown> = {
    product_commission_percent: Number(input.productCommissionPercent.toFixed(2)),
    daily_deadline_hour: input.dailyDeadlineHour,
    daily_deadline_minute: input.dailyDeadlineMinute,
    bank_name: input.bankName?.trim() || null,
    account_number: input.accountNumber?.trim() || null,
    account_holder: input.accountHolder?.trim() || null,
  };

  if (input.qrisEnabled !== undefined) {
    payload.qris_enabled = input.qrisEnabled;
    payload.qris_merchant_name = input.qrisMerchantName?.trim() || null;
    payload.qris_image_storage_path = input.qrisImageStoragePath?.trim() || null;
    payload.qris_instructions = input.qrisInstructions?.trim() || null;
  }

  const { data, error } = await client
    .from('commission_settings')
    .update(payload)
    .eq('id', 1)
    .select('*')
    .single();

  if (error) {
    if (isMissingQrisColumnError(error)) {
      throw new Error(
        'Kolom konfigurasi QRIS belum tersedia. Jalankan migration 010_driver_deposit_qris.sql di Supabase SQL Editor.'
      );
    }
    if (isMissingTableOrFunctionError(error)) {
      throw new Error(
        'Tabel public.commission_settings belum tersedia. Jalankan migration 009_driver_daily_commission_deposits.sql terlebih dahulu.'
      );
    }
    throw new Error(`Gagal menyimpan pengaturan setoran komisi: ${error.message}`);
  }

  return data as CommissionSettingsRow;
}

/**
 * Uploads the official JEKIY static QRIS image to the authenticated-read,
 * admin-write 'qris-assets' Storage bucket at qris/<uuid>.<ext>.
 */
export async function uploadOfficialQrisImageAsAdmin(file: File): Promise<string> {
  const validationError = validateQrisImageFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const client = requireSupabaseClient();
  const ext = EXTENSION_BY_MIME[file.type] ?? 'png';
  const uniqueId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const objectPath = `qris/${uniqueId}.${ext}`;
  if (!isSafeQrisObjectPath(objectPath)) {
    throw new Error('Jalur berkas QRIS tidak valid.');
  }

  const { error: uploadError } = await client.storage
    .from(QRIS_ASSETS_BUCKET)
    .upload(objectPath, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false,
    });

  if (uploadError) {
    if (uploadError.message.toLowerCase().includes('bucket')) {
      throw new Error(
        'Bucket "qris-assets" belum tersedia. Jalankan migration 010_driver_deposit_qris.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal mengunggah gambar QRIS: ${uploadError.message}`);
  }

  return objectPath;
}

/**
 * Generates a signed URL (10 minutes) to render the official JEKIY QRIS image.
 */
export async function getQrisImageSignedUrl(storagePath: string): Promise<string> {
  if (!isSafeQrisObjectPath(storagePath)) {
    throw new Error('Jalur gambar QRIS tidak valid.');
  }
  const client = requireSupabaseClient();
  const { data, error } = await client.storage
    .from(QRIS_ASSETS_BUCKET)
    .createSignedUrl(storagePath, 600);

  if (error || !data?.signedUrl) {
    throw new Error(
      error?.message || 'Gagal memuat gambar QRIS resmi JEKIY.'
    );
  }

  const parsed = new URL(data.signedUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Tautan gambar QRIS tidak valid.');
  }
  return parsed.toString();
}

export interface DriverDepositsQueryResult {
  deposits: DriverDailyDepositWithEntries[];
  tableAvailable: boolean;
  verificationLogsAvailable: boolean;
  errorMessage: string | null;
}

function hydrateDeposits(
  depositRows: DriverDailyDepositRow[],
  entryRows: DriverCommissionEntryRow[],
  verificationLogRows: DriverDepositVerificationLogRow[]
): DriverDailyDepositWithEntries[] {
  const entriesByDeposit = new Map<string, DriverCommissionEntryRow[]>();
  for (const entry of entryRows) {
    const list = entriesByDeposit.get(entry.deposit_id) ?? [];
    list.push({
      ...entry,
      product_commission_percent_snapshot: Number(entry.product_commission_percent_snapshot),
      shipping_commission_percent_snapshot: Number(entry.shipping_commission_percent_snapshot),
    });
    entriesByDeposit.set(entry.deposit_id, list);
  }

  const logsByDeposit = new Map<string, DriverDepositVerificationLogRow[]>();
  for (const log of verificationLogRows) {
    const list = logsByDeposit.get(log.deposit_id) ?? [];
    list.push(log);
    logsByDeposit.set(log.deposit_id, list);
  }

  const now = new Date();
  return depositRows.map((row) => {
    const entries = (entriesByDeposit.get(row.id) ?? []).sort(
      (a, b) =>
        new Date(b.order_completed_at).getTime() -
        new Date(a.order_completed_at).getTime()
    );
    const verificationLogs = (logsByDeposit.get(row.id) ?? []).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
    return {
      ...row,
      entries,
      verification_logs: verificationLogs,
      effective_status: getEffectiveDepositStatus(row.status, row.due_at, now),
    };
  });
}

export async function fetchDriverDeposits(
  driverId: string
): Promise<DriverDepositsQueryResult> {
  const client = requireSupabaseClient();
  const { data: depositData, error: depositError } = await client
    .from('driver_daily_deposits')
    .select('*')
    .eq('driver_id', driverId)
    .order('deposit_date', { ascending: false });

  if (depositError) {
    if (isMissingTableOrFunctionError(depositError)) {
      return {
        deposits: [],
        tableAvailable: false,
        verificationLogsAvailable: false,
        errorMessage: null,
      };
    }
    return {
      deposits: [],
      tableAvailable: true,
      verificationLogsAvailable: false,
      errorMessage: `Gagal memuat setoran komisi: ${depositError.message}`,
    };
  }

  const rows = (depositData ?? []) as DriverDailyDepositRow[];
  if (rows.length === 0) {
    return {
      deposits: [],
      tableAvailable: true,
      verificationLogsAvailable: true,
      errorMessage: null,
    };
  }

  const depositIds = rows.map((r) => r.id);
  const [entryRes, logsRes] = await Promise.all([
    client
      .from('driver_commission_entries')
      .select('*')
      .in('deposit_id', depositIds)
      .order('order_completed_at', { ascending: false }),
    client
      .from('driver_deposit_verification_logs')
      .select('*')
      .in('deposit_id', depositIds)
      .order('created_at', { ascending: false }),
  ]);

  const verificationLogsAvailable =
    !logsRes.error || !isMissingTableOrFunctionError(logsRes.error);

  const errorMessage =
    entryRes.error && !isMissingTableOrFunctionError(entryRes.error)
      ? `Ringkasan setoran dimuat, namun rincian pesanan gagal dimuat: ${entryRes.error.message}`
      : null;

  return {
    deposits: hydrateDeposits(
      rows,
      entryRes.error ? [] : ((entryRes.data ?? []) as DriverCommissionEntryRow[]),
      logsRes.error ? [] : ((logsRes.data ?? []) as DriverDepositVerificationLogRow[])
    ),
    tableAvailable: true,
    verificationLogsAvailable,
    errorMessage,
  };
}

export interface AdminDepositFilters {
  dateFrom?: string;
  dateTo?: string;
  driverId?: string;
}

export async function fetchAllDepositsForAdmin(
  filters: AdminDepositFilters = {}
): Promise<DriverDepositsQueryResult> {
  const client = requireSupabaseClient();

  let query = client
    .from('driver_daily_deposits')
    .select('*')
    .order('deposit_date', { ascending: false })
    .order('updated_at', { ascending: false });

  if (filters.dateFrom) {
    query = query.gte('deposit_date', filters.dateFrom);
  }
  if (filters.dateTo) {
    query = query.lte('deposit_date', filters.dateTo);
  }
  if (filters.driverId && filters.driverId !== 'all') {
    query = query.eq('driver_id', filters.driverId);
  }

  const { data: depositData, error: depositError } = await query;

  if (depositError) {
    if (isMissingTableOrFunctionError(depositError)) {
      return {
        deposits: [],
        tableAvailable: false,
        verificationLogsAvailable: false,
        errorMessage: null,
      };
    }
    return {
      deposits: [],
      tableAvailable: true,
      verificationLogsAvailable: false,
      errorMessage: `Gagal memuat daftar setoran driver: ${depositError.message}`,
    };
  }

  const rows = (depositData ?? []) as DriverDailyDepositRow[];
  if (rows.length === 0) {
    return {
      deposits: [],
      tableAvailable: true,
      verificationLogsAvailable: true,
      errorMessage: null,
    };
  }

  const depositIds = rows.map((r) => r.id);
  const [entryRes, logsRes] = await Promise.all([
    client
      .from('driver_commission_entries')
      .select('*')
      .in('deposit_id', depositIds)
      .order('order_completed_at', { ascending: false }),
    client
      .from('driver_deposit_verification_logs')
      .select('*')
      .in('deposit_id', depositIds)
      .order('created_at', { ascending: false }),
  ]);

  const verificationLogsAvailable =
    !logsRes.error || !isMissingTableOrFunctionError(logsRes.error);

  const errorMessage =
    entryRes.error && !isMissingTableOrFunctionError(entryRes.error)
      ? `Sebagian rincian pesanan gagal dimuat: ${entryRes.error.message}`
      : null;

  return {
    deposits: hydrateDeposits(
      rows,
      entryRes.error ? [] : ((entryRes.data ?? []) as DriverCommissionEntryRow[]),
      logsRes.error ? [] : ((logsRes.data ?? []) as DriverDepositVerificationLogRow[])
    ),
    tableAvailable: true,
    verificationLogsAvailable,
    errorMessage,
  };
}

/**
 * Uploads payment proof (Bank Transfer or QRIS) to the PRIVATE 'deposit-proofs'
 * bucket inside <driverId>/<depositId>-<uuid>.<ext>, then submits atomically via
 * submit_driver_deposit_proof RPC (sets status = 'pending_verification', NEVER 'verified').
 * Cleans up uploaded file if the RPC call fails.
 */
export async function uploadDepositProofAndSubmit(input: {
  depositId: string;
  driverId: string;
  file: File;
  driverNote?: string;
  paymentMethod?: DepositPaymentMethod;
}): Promise<DriverDailyDepositRow> {
  const validationError = validateDepositProofFile(input.file);
  if (validationError) {
    throw new Error(validationError);
  }

  const paymentMethod: DepositPaymentMethod = input.paymentMethod ?? 'bank_transfer';
  const client = requireSupabaseClient();
  const ext = EXTENSION_BY_MIME[input.file.type] ?? 'jpg';
  const uniqueId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const objectPath = `${input.driverId}/${input.depositId}-${uniqueId}.${ext}`;
  if (!isSafeStorageObjectPath(objectPath)) {
    throw new Error('Jalur berkas bukti pembayaran tidak valid.');
  }

  const { error: uploadError } = await client.storage
    .from(DEPOSIT_PROOF_BUCKET)
    .upload(objectPath, input.file, {
      cacheControl: '3600',
      contentType: input.file.type,
      upsert: false,
    });

  if (uploadError) {
    if (uploadError.message.toLowerCase().includes('bucket')) {
      throw new Error(
        'Bucket penyimpanan privat "deposit-proofs" belum tersedia. Jalankan migration 009_driver_daily_commission_deposits.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal mengunggah bukti pembayaran: ${uploadError.message}`);
  }

  const { data, error: rpcError } = await client.rpc('submit_driver_deposit_proof', {
    p_deposit_id: input.depositId,
    p_proof_storage_path: objectPath,
    p_proof_file_name: input.file.name,
    p_proof_mime_type: input.file.type,
    p_driver_note: input.driverNote?.trim() || null,
    p_payment_method: paymentMethod,
  });

  if (rpcError) {
    // Graceful fallback if migration 010 isn't applied yet AND user chose Bank Transfer
    if (paymentMethod === 'bank_transfer' && isMissingTableOrFunctionError(rpcError)) {
      const legacyRes = await client.rpc('submit_driver_deposit_proof', {
        p_deposit_id: input.depositId,
        p_proof_storage_path: objectPath,
        p_proof_file_name: input.file.name,
        p_proof_mime_type: input.file.type,
        p_driver_note: input.driverNote?.trim() || null,
      });
      if (!legacyRes.error) {
        return legacyRes.data as DriverDailyDepositRow;
      }
    }

    await client.storage.from(DEPOSIT_PROOF_BUCKET).remove([objectPath]);
    if (isMissingTableOrFunctionError(rpcError)) {
      throw new Error(
        paymentMethod === 'qris'
          ? 'Pembayaran QRIS memerlukan migrasi 010_driver_deposit_qris.sql dijalankan di Supabase SQL Editor.'
          : 'Fungsi submit_driver_deposit_proof belum tersedia. Jalankan migration 009/010 di Supabase SQL Editor.'
      );
    }
    throw new Error(rpcError.message || 'Gagal mencatat pengiriman bukti pembayaran.');
  }

  return data as DriverDailyDepositRow;
}

/**
 * Creates a short-lived signed URL (5 minutes) for viewing a private deposit proof.
 */
export async function getDepositProofSignedUrl(
  storagePath: string
): Promise<string> {
  if (!isSafeStorageObjectPath(storagePath)) {
    throw new Error('Jalur berkas bukti pembayaran tidak valid.');
  }
  const client = requireSupabaseClient();
  const { data, error } = await client.storage
    .from(DEPOSIT_PROOF_BUCKET)
    .createSignedUrl(storagePath, 300);

  if (error || !data?.signedUrl) {
    throw new Error(
      error?.message || 'Gagal membuat tautan sementara untuk membuka bukti pembayaran.'
    );
  }

  const parsed = new URL(data.signedUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Tautan bukti pembayaran tidak valid.');
  }
  return parsed.toString();
}

export async function verifyDriverDepositAsAdmin(input: {
  depositId: string;
  decision: 'approve' | 'reject';
  note?: string;
}): Promise<DriverDailyDepositRow> {
  if (input.decision === 'reject' && !input.note?.trim()) {
    throw new Error('Alasan penolakan wajib diisi.');
  }

  const client = requireSupabaseClient();
  const { data, error } = await client.rpc('verify_driver_deposit_as_admin', {
    p_deposit_id: input.depositId,
    p_decision: input.decision,
    p_note: input.note?.trim() || null,
  });

  if (error) {
    if (isMissingTableOrFunctionError(error)) {
      throw new Error(
        'Fungsi verify_driver_deposit_as_admin belum tersedia. Jalankan migration 009_driver_daily_commission_deposits.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal memproses verifikasi setoran.');
  }

  return data as DriverDailyDepositRow;
}

export async function syncCompletedCommissionsAsAdmin(): Promise<{
  backfilledOrders: number;
  overdueUpdated: number;
  available: boolean;
}> {
  const client = requireSupabaseClient();
  const [backfillRes, overdueRes] = await Promise.all([
    client.rpc('backfill_driver_commissions_for_completed_orders'),
    client.rpc('refresh_overdue_driver_deposits'),
  ]);

  if (
    isMissingTableOrFunctionError(backfillRes.error) ||
    isMissingTableOrFunctionError(overdueRes.error)
  ) {
    return { backfilledOrders: 0, overdueUpdated: 0, available: false };
  }

  if (backfillRes.error) {
    throw new Error(`Gagal menyinkronkan komisi pesanan selesai: ${backfillRes.error.message}`);
  }
  if (overdueRes.error) {
    throw new Error(`Gagal menyinkronkan status keterlambatan: ${overdueRes.error.message}`);
  }

  return {
    backfilledOrders: Number(backfillRes.data ?? 0),
    overdueUpdated: Number(overdueRes.data ?? 0),
    available: true,
  };
}
