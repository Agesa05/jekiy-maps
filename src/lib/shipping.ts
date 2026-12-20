export interface ShippingTariff {
  baseDistanceKm: number;
  baseFee: number;
  extraFeePerKm: number;
  extraUmkmFee: number;
  jekiySharePercent: number;
  driverSharePercent: number;
  adminWhatsappNumber?: string | null;
}

export const DEFAULT_SHIPPING_TARIFF: ShippingTariff = {
  baseDistanceKm: 2.5,
  baseFee: 5000,
  extraFeePerKm: 2000,
  extraUmkmFee: 2000,
  jekiySharePercent: 10,
  driverSharePercent: 90,
  adminWhatsappNumber: null,
};

export interface ShippingBreakdown {
  routeDistanceKm: number;
  totalUmkm: number;
  additionalDistanceKm: number;
  additionalKmBilled: number;
  distanceFee: number;
  umkmExtraFee: number;
  totalShippingFee: number;
  jekiyShare: number;
  driverShare: number;
  productSubtotal: number;
  totalEstimatedPayment: number;
  tariffSnapshot: ShippingTariff;
}

export type ShippingCalculationResult =
  | {
      ok: true;
      breakdown: ShippingBreakdown;
    }
  | {
      ok: false;
      reason: 'routing_failed' | 'missing_coordinates' | 'invalid_tariff';
      message: string;
    };

/**
 * Validates tariff configuration before calculation or admin save.
 */
export function validateShippingTariff(tariff: ShippingTariff): string | null {
  if (!Number.isFinite(tariff.baseDistanceKm) || tariff.baseDistanceKm < 0) {
    return 'Jarak dasar tidak boleh negatif.';
  }
  if (!Number.isFinite(tariff.baseFee) || tariff.baseFee < 0) {
    return 'Ongkir dasar tidak boleh negatif.';
  }
  if (!Number.isFinite(tariff.extraFeePerKm) || tariff.extraFeePerKm < 0) {
    return 'Tarif tambahan per kilometer tidak boleh negatif.';
  }
  if (!Number.isFinite(tariff.extraUmkmFee) || tariff.extraUmkmFee < 0) {
    return 'Biaya tambahan per UMKM tidak boleh negatif.';
  }
  if (
    !Number.isFinite(tariff.jekiySharePercent) ||
    !Number.isFinite(tariff.driverSharePercent) ||
    tariff.jekiySharePercent < 0 ||
    tariff.driverSharePercent < 0
  ) {
    return 'Persentase pembagian tidak boleh negatif.';
  }
  const sum = Number((tariff.jekiySharePercent + tariff.driverSharePercent).toFixed(2));
  if (Math.abs(sum - 100) > 0.001) {
    return 'Jumlah persentase JEKIY dan Driver harus tepat 100%.';
  }
  return null;
}

/**
 * Exact JEKIY shipping formula:
 * - additionalDistance = max(0, totalRouteDistance - baseDistanceKm)
 * - additionalKm = ceil(additionalDistance) (rounded to 6 decimals first to avoid FP drift)
 * - distanceFee = baseFee + (additionalKm * extraFeePerKm)
 * - umkmExtraFee = max(0, totalUmkm - 1) * extraUmkmFee
 * - totalShippingFee = distanceFee + umkmExtraFee
 * - jekiyShare = round(totalShippingFee * (jekiySharePercent / 100))
 * - driverShare = totalShippingFee - jekiyShare
 *
 * Guarantees jekiyShare + driverShare === totalShippingFee always.
 * Never fabricates distance or shipping fee when routeDistanceKm is unavailable.
 */
export function calculateShippingBreakdown(input: {
  routeDistanceKm: number | null | undefined;
  totalUmkm: number;
  productSubtotal: number;
  tariff?: ShippingTariff;
  unavailableReason?: 'routing_failed' | 'missing_coordinates';
}): ShippingCalculationResult {
  const tariff = input.tariff ?? DEFAULT_SHIPPING_TARIFF;
  const tariffError = validateShippingTariff(tariff);
  if (tariffError) {
    return {
      ok: false,
      reason: 'invalid_tariff',
      message: tariffError,
    };
  }

  if (
    input.routeDistanceKm === null ||
    input.routeDistanceKm === undefined ||
    !Number.isFinite(input.routeDistanceKm) ||
    input.routeDistanceKm < 0
  ) {
    const reason = input.unavailableReason ?? 'routing_failed';
    return {
      ok: false,
      reason,
      message:
        reason === 'missing_coordinates'
          ? 'Koordinat lokasi UMKM atau alamat pembeli belum lengkap, sehingga ongkir belum dapat dihitung. Silakan lengkapi titik peta atau konfirmasi melalui Admin JEKIY.'
          : 'Ongkir belum dapat dihitung karena layanan rute jalan sedang tidak tersedia. Silakan konfirmasi ongkir melalui Admin JEKIY.',
    };
  }

  const safeTotalUmkm = Math.max(1, Math.floor(Number.isFinite(input.totalUmkm) ? input.totalUmkm : 1));
  const safeProductSubtotal = Math.max(
    0,
    Math.round(Number.isFinite(input.productSubtotal) ? input.productSubtotal : 0)
  );

  // Round intermediate diff to 6 decimals to prevent IEEE-754 drift at exact boundaries (e.g. 2.500000 km)
  const additionalDistanceKm = Math.max(
    0,
    Number((input.routeDistanceKm - tariff.baseDistanceKm).toFixed(6))
  );
  const additionalKmBilled = Math.ceil(additionalDistanceKm);
  const distanceFee =
    Math.round(tariff.baseFee) + additionalKmBilled * Math.round(tariff.extraFeePerKm);
  const umkmExtraFee = Math.max(0, safeTotalUmkm - 1) * Math.round(tariff.extraUmkmFee);
  const totalShippingFee = distanceFee + umkmExtraFee;
  const jekiyShare = Math.round(totalShippingFee * (tariff.jekiySharePercent / 100));
  const driverShare = totalShippingFee - jekiyShare;
  const totalEstimatedPayment = safeProductSubtotal + totalShippingFee;

  return {
    ok: true,
    breakdown: {
      routeDistanceKm: Number(input.routeDistanceKm.toFixed(3)),
      totalUmkm: safeTotalUmkm,
      additionalDistanceKm: Number(additionalDistanceKm.toFixed(3)),
      additionalKmBilled,
      distanceFee,
      umkmExtraFee,
      totalShippingFee,
      jekiyShare,
      driverShare,
      productSubtotal: safeProductSubtotal,
      totalEstimatedPayment,
      tariffSnapshot: { ...tariff },
    },
  };
}

export function formatDistanceKm(km: number): string {
  return `${km.toLocaleString('id-ID', {
    minimumFractionDigits: km % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })} km`;
}

function normalizeWhatsAppDigits(rawPhone?: string | null): string | null {
  if (!rawPhone) return null;
  let digits = rawPhone.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  }
  if (digits.length < 9 || digits.length > 16) return null;
  return digits;
}

export interface WhatsAppOrderMessageInput {
  adminWhatsappNumber?: string | null;
  orderCode?: string | null;
  customerName?: string;
  deliveryAddress: string;
  stops: Array<{ name: string; address: string }>;
  itemsSummary?: string;
  productSubtotal: number;
  shippingResult: ShippingCalculationResult;
  notes?: string;
}

/**
 * Builds a safe https://wa.me URL containing the full shipping estimate summary.
 * Opening WhatsApp NEVER implies an order has been saved in Supabase.
 */
export function buildAdminWhatsAppUrl(input: WhatsAppOrderMessageInput): string | null {
  const digits = normalizeWhatsAppDigits(input.adminWhatsappNumber);
  if (!digits) return null;

  const rupiah = (amount: number) => `Rp${Math.round(amount).toLocaleString('id-ID')}`;

  const lines: string[] = [
    'Halo Admin JEKIY, saya ingin mengonfirmasi pesanan & ongkir:',
  ];

  if (input.orderCode) {
    lines.push(`Kode Pesanan: ${input.orderCode}`);
  }
  if (input.customerName?.trim()) {
    lines.push(`Nama: ${input.customerName.trim()}`);
  }

  lines.push('');
  lines.push('Urutan Penjemputan UMKM:');
  input.stops.forEach((stop, index) => {
    lines.push(`${index + 1}. ${stop.name} (${stop.address})`);
  });

  if (input.itemsSummary?.trim()) {
    lines.push('');
    lines.push(`Daftar Produk: ${input.itemsSummary.trim()}`);
  }

  lines.push('');
  lines.push(`Alamat Pengantaran: ${input.deliveryAddress.trim() || '-'}`);
  lines.push(`Total Produk: ${rupiah(input.productSubtotal)}`);

  if (input.shippingResult.ok) {
    const b = input.shippingResult.breakdown;
    const extraDistanceFee = b.additionalKmBilled * b.tariffSnapshot.extraFeePerKm;
    lines.push(`Estimasi Jarak Rute: ${formatDistanceKm(b.routeDistanceKm)}`);
    lines.push(`Ongkir Dasar: ${rupiah(b.tariffSnapshot.baseFee)}`);
    lines.push(`Tambahan Jarak (${b.additionalKmBilled} km): ${rupiah(extraDistanceFee)}`);
    lines.push(`Tambahan Kunjungan UMKM: ${rupiah(b.umkmExtraFee)}`);
    lines.push(`Total Estimasi Ongkir: ${rupiah(b.totalShippingFee)}`);
    lines.push(`Total Estimasi Pembayaran: ${rupiah(b.totalEstimatedPayment)}`);
  } else {
    lines.push('Status Ongkir: Belum dapat dihitung otomatis — mohon konfirmasi Admin.');
  }

  if (input.notes?.trim()) {
    lines.push(`Catatan: ${input.notes.trim()}`);
  }

  lines.push('');
  lines.push('Mohon konfirmasi ketersediaan & ongkir final sebelum pesanan diproses.');

  const url = new URL(`https://wa.me/${digits}`);
  url.searchParams.set('text', lines.join('\n'));
  return url.toString();
}

export type IndonesianWhatsAppValidationResult =
  | {
      valid: true;
      normalized: string;
    }
  | {
      valid: false;
      reason: 'empty' | 'invalid_format' | 'invalid_country_code' | 'invalid_length';
      message: string;
    };

/**
 * Validates and normalizes an Indonesian WhatsApp number into international 62... digits.
 * Accepts common user formats: 0812-3456-7890, +62 812 3456 7890, 6281234567890, 81234567890.
 */
export function validateIndonesianWhatsAppNumber(
  rawPhone?: string | null
): IndonesianWhatsAppValidationResult {
  const trimmed = (rawPhone ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      reason: 'empty',
      message: 'Nomor WhatsApp pelanggan masih kosong.',
    };
  }

  // Reject unexpected alphabetic characters or control characters
  if (/[^0-9+\-\s().]/.test(trimmed)) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: 'Nomor WhatsApp pelanggan mengandung karakter yang tidak valid.',
    };
  }

  const hasPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');
  if (!digits) {
    return {
      valid: false,
      reason: 'empty',
      message: 'Nomor WhatsApp pelanggan masih kosong.',
    };
  }

  if (digits.startsWith('00')) {
    return {
      valid: false,
      reason: 'invalid_country_code',
      message: 'Gunakan format nomor Indonesia (08... atau 62...).',
    };
  }

  if (hasPlus) {
    if (!digits.startsWith('62')) {
      return {
        valid: false,
        reason: 'invalid_country_code',
        message: 'Kode negara harus Indonesia (+62).',
      };
    }
  } else if (digits.startsWith('0')) {
    digits = `62${digits.slice(1)}`;
  } else if (digits.startsWith('8')) {
    digits = `62${digits}`;
  } else if (!digits.startsWith('62')) {
    return {
      valid: false,
      reason: 'invalid_country_code',
      message: 'Nomor WhatsApp harus menggunakan awalan Indonesia (08... atau 62...).',
    };
  }

  // Indonesian subscriber number after '62' must start with 2-9 (reject '620...')
  if (!/^62[2-9]/.test(digits)) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: 'Format nomor WhatsApp Indonesia tidak valid (contoh: 081234567890 atau 6281234567890).',
    };
  }

  // ITU E.164 practical range for Indonesian numbers including '62' prefix: 10-15 digits
  if (digits.length < 10 || digits.length > 15) {
    return {
      valid: false,
      reason: 'invalid_length',
      message: 'Panjang nomor WhatsApp Indonesia harus antara 10 hingga 15 digit (termasuk awalan 62).',
    };
  }

  return {
    valid: true,
    normalized: digits,
  };
}

export interface CustomerConfirmationWhatsAppInput {
  customerPhone?: string | null;
  orderCode: string;
  customerName: string;
  deliveryAddress: string;
  routeDistanceKm?: number | null;
  items: Array<{
    name: string;
    quantity: number;
    unitPrice?: number;
    lineTotal?: number;
  }>;
  productSubtotal: number;
  finalShippingFee: number;
  totalPayment: number;
}

/**
 * Builds a validated https://wa.me/62... Click-to-Chat URL for Admin JEKIY
 * to send an order confirmation message manually to the customer.
 * Opening this URL NEVER implies the message has been delivered.
 */
export function buildCustomerConfirmationWhatsAppUrl(
  input: CustomerConfirmationWhatsAppInput
): { ok: true; url: string; normalizedPhone: string; messageText: string } | { ok: false; error: string } {
  const validation = validateIndonesianWhatsAppNumber(input.customerPhone);
  if (!validation.valid) {
    return { ok: false, error: validation.message };
  }

  const rupiah = (amount: number) => `Rp${Math.round(amount).toLocaleString('id-ID')}`;

  const lines: string[] = [
    `Halo ${input.customerName.trim() || 'Pelanggan JEKIY'},`,
    '',
    'Pesanan Anda di JEKIY telah *Terkonfirmasi* oleh Admin.',
    '',
    `No. Pesanan: ${input.orderCode}`,
    `Nama Pelanggan: ${input.customerName.trim() || '-'}`,
    '',
    'Daftar Produk:',
  ];

  if (input.items.length > 0) {
    input.items.forEach((item, index) => {
      const qtyText = `${item.quantity}x`;
      const priceText =
        item.lineTotal !== undefined && Number.isFinite(Number(item.lineTotal))
          ? ` — ${rupiah(Number(item.lineTotal))}`
          : '';
      lines.push(`${index + 1}. ${item.name} (${qtyText})${priceText}`);
    });
  } else {
    lines.push('- Sesuai rincian pesanan pada sistem JEKIY');
  }

  lines.push('');
  lines.push(`Total Produk: ${rupiah(input.productSubtotal)}`);
  if (
    input.routeDistanceKm !== null &&
    input.routeDistanceKm !== undefined &&
    Number.isFinite(Number(input.routeDistanceKm))
  ) {
    lines.push(`Jarak Rute Terverifikasi: ${formatDistanceKm(Number(input.routeDistanceKm))}`);
  }
  lines.push(`Ongkir Final: ${rupiah(input.finalShippingFee)}`);
  lines.push(`Total Pembayaran: ${rupiah(input.totalPayment)}`);
  lines.push('');
  lines.push(`Alamat Pengantaran: ${input.deliveryAddress.trim() || '-'}`);
  lines.push('');
  lines.push('Terima kasih telah memesan melalui JEKIY. Mohon balas pesan ini untuk konfirmasi kesediaan menerima pesanan.');

  const messageText = lines.join('\n');
  const url = new URL(`https://wa.me/${validation.normalized}`);
  url.searchParams.set('text', messageText);

  return {
    ok: true,
    url: url.toString(),
    normalizedPhone: validation.normalized,
    messageText,
  };
}

export interface DriverAssignedWhatsAppInput {
  customerPhone?: string | null;
  orderCode: string;
  customerName: string;
  driverName?: string | null;
  deliveryAddress: string;
}

/**
 * Builds a validated https://wa.me/62... Click-to-Chat URL so Admin JEKIY
 * can manually notify the buyer that a driver has been assigned and the order
 * is being processed. Opening this URL NEVER implies the message was delivered.
 */
export function buildDriverAssignedWhatsAppUrl(
  input: DriverAssignedWhatsAppInput
): { ok: true; url: string; normalizedPhone: string; messageText: string } | { ok: false; error: string } {
  const validation = validateIndonesianWhatsAppNumber(input.customerPhone);
  if (!validation.valid) {
    return { ok: false, error: validation.message };
  }

  const lines: string[] = [
    `Halo ${input.customerName.trim() || 'Pelanggan JEKIY'},`,
    '',
    'Kabar baik! Driver JEKIY telah ditugaskan untuk pesanan Anda.',
    '',
    `No. Pesanan: ${input.orderCode}`,
    'Status Pesanan: Driver ditugaskan — pesanan sedang diproses',
  ];

  if (input.driverName?.trim()) {
    lines.push(`Driver Bertugas: ${input.driverName.trim()}`);
  }

  lines.push(`Alamat Pengantaran: ${input.deliveryAddress.trim() || '-'}`);
  lines.push('');
  lines.push(
    'Tim driver sedang memproses penjemputan pesanan Anda di Mitra UMKM JEKIY. Anda juga dapat memantau perubahan status pesanan secara langsung di halaman Pelanggan JEKIY.'
  );
  lines.push('');
  lines.push('Terima kasih telah menggunakan layanan JEKIY.');

  const messageText = lines.join('\n');
  const url = new URL(`https://wa.me/${validation.normalized}`);
  url.searchParams.set('text', messageText);

  return {
    ok: true,
    url: url.toString(),
    normalizedPhone: validation.normalized,
    messageText,
  };
}
