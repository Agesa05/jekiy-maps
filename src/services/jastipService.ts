import { requireSupabaseClient, supabase } from '@/src/lib/supabase';
import {
  isSafeJastipAssetPath,
  validateJastipAssetFile,
  validateServiceAreaInput,
} from '@/src/lib/serviceArea';
import type {
  CustomJastipItemRow,
  JastipItemAvailabilityStatus,
  JastipSettingsRow,
  OrderWithDetails,
  RoutingStatus,
  ServiceAreaRow,
} from '@/src/types';

export const JASTIP_ASSETS_BUCKET = 'jastip-assets';

export const DEFAULT_JASTIP_SETTINGS: JastipSettingsRow = {
  id: 1,
  is_configured: false,
  jastip_service_fee: null,
  offer_timeout_seconds: 90,
  notes: null,
  updated_at: new Date(0).toISOString(),
  updated_by: null,
};

function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  );
}

function isMissingFunctionError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    msg.includes('could not find the function') ||
    (msg.includes('function') && msg.includes('does not exist'))
  );
}

function getFileExtension(file: File): string {
  switch (file.type) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'application/pdf':
      return 'pdf';
    default: {
      const fromName = file.name.split('.').pop()?.toLowerCase();
      return fromName && /^[a-z0-9]{2,4}$/.test(fromName) ? fromName : 'bin';
    }
  }
}

export interface ServiceAreasQueryResult {
  areas: ServiceAreaRow[];
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchServiceAreas(): Promise<ServiceAreasQueryResult> {
  if (!supabase) {
    return { areas: [], tableAvailable: false, errorMessage: null };
  }

  const { data, error } = await supabase
    .from('service_areas')
    .select('*')
    .order('priority', { ascending: true })
    .order('name', { ascending: true });

  if (error) {
    if (isMissingTableError(error)) {
      return { areas: [], tableAvailable: false, errorMessage: null };
    }
    return {
      areas: [],
      tableAvailable: true,
      errorMessage: `Gagal memuat area layanan: ${error.message}`,
    };
  }

  return {
    areas: (data ?? []) as ServiceAreaRow[],
    tableAvailable: true,
    errorMessage: null,
  };
}

export async function upsertServiceAreaAsAdmin(input: {
  id?: string;
  name: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusKm: number;
  isActive: boolean;
  priority: number;
  notes?: string;
}): Promise<ServiceAreaRow> {
  const errMsg = validateServiceAreaInput({
    name: input.name,
    centerLatitude: input.centerLatitude,
    centerLongitude: input.centerLongitude,
    radiusKm: input.radiusKm,
    priority: input.priority,
  });
  if (errMsg) {
    throw new Error(errMsg);
  }

  const client = requireSupabaseClient();
  const payload = {
    name: input.name.trim(),
    center_latitude: Number(input.centerLatitude.toFixed(6)),
    center_longitude: Number(input.centerLongitude.toFixed(6)),
    radius_km: Number(input.radiusKm.toFixed(2)),
    is_active: input.isActive,
    priority: Math.max(1, Math.floor(input.priority)),
    notes: input.notes?.trim() || null,
    updated_at: new Date().toISOString(),
  };

  const query = input.id
    ? client.from('service_areas').update(payload).eq('id', input.id)
    : client.from('service_areas').insert(payload);

  const { data, error } = await query.select('*').single();
  if (error) {
    if (isMissingTableError(error)) {
      throw new Error(
        'Tabel public.service_areas belum tersedia. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal menyimpan wilayah layanan: ${error.message}`);
  }
  return data as ServiceAreaRow;
}

export async function deleteServiceAreaAsAdmin(areaId: string): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client.from('service_areas').delete().eq('id', areaId);
  if (error) {
    throw new Error(`Gagal menghapus wilayah layanan: ${error.message}`);
  }
}

export interface JastipSettingsQueryResult {
  settings: JastipSettingsRow;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchJastipSettings(): Promise<JastipSettingsQueryResult> {
  if (!supabase) {
    return {
      settings: { ...DEFAULT_JASTIP_SETTINGS },
      tableAvailable: false,
      errorMessage: null,
    };
  }

  const { data, error } = await supabase
    .from('jastip_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) {
      return {
        settings: { ...DEFAULT_JASTIP_SETTINGS },
        tableAvailable: false,
        errorMessage: null,
      };
    }
    return {
      settings: { ...DEFAULT_JASTIP_SETTINGS },
      tableAvailable: true,
      errorMessage: `Gagal memuat pengaturan Jastip: ${error.message}`,
    };
  }

  if (!data) {
    return {
      settings: { ...DEFAULT_JASTIP_SETTINGS },
      tableAvailable: true,
      errorMessage: null,
    };
  }

  return {
    settings: data as JastipSettingsRow,
    tableAvailable: true,
    errorMessage: null,
  };
}

export async function updateJastipSettingsAsAdmin(input: {
  isConfigured: boolean;
  jastipServiceFee: number | null;
  offerTimeoutSeconds: number;
  notes?: string;
}): Promise<JastipSettingsRow> {
  if (
    !Number.isFinite(input.offerTimeoutSeconds) ||
    input.offerTimeoutSeconds < 30 ||
    input.offerTimeoutSeconds > 600
  ) {
    throw new Error('Waktu respons driver harus antara 30 hingga 600 detik.');
  }
  if (
    input.isConfigured &&
    (input.jastipServiceFee === null ||
      !Number.isFinite(input.jastipServiceFee) ||
      input.jastipServiceFee < 0)
  ) {
    throw new Error('Isi nominal biaya layanan Jastip (minimal Rp0) saat mengaktifkan tarif.');
  }

  const client = requireSupabaseClient();
  const { data, error } = await client.rpc('update_jastip_settings_as_admin', {
    p_is_configured: input.isConfigured,
    p_jastip_service_fee: input.isConfigured ? Math.round(input.jastipServiceFee ?? 0) : null,
    p_offer_timeout_seconds: Math.round(input.offerTimeoutSeconds),
    p_notes: input.notes?.trim() || null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi pengaturan Jastip belum aktif. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal menyimpan pengaturan Jastip.');
  }
  return data as JastipSettingsRow;
}

export async function uploadJastipAsset(
  userId: string,
  file: File,
  prefix: 'ref' | 'receipt',
): Promise<{ path: string; name: string; mime: string }> {
  const errMsg = validateJastipAssetFile(file);
  if (errMsg) {
    throw new Error(errMsg);
  }

  const client = requireSupabaseClient();
  const ext = getFileExtension(file);
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const path = `${userId}/${prefix}-${randomSuffix}.${ext}`;

  if (!isSafeJastipAssetPath(path, userId)) {
    throw new Error('Lokasi penyimpanan berkas tidak valid.');
  }

  const { error } = await client.storage.from(JASTIP_ASSETS_BUCKET).upload(path, file, {
    contentType: file.type,
    upsert: false,
  });

  if (error) {
    if (error.message.toLowerCase().includes('bucket')) {
      throw new Error(
        'Bucket penyimpanan foto Jastip belum tersedia. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal mengunggah berkas: ${error.message}`);
  }

  return {
    path,
    name: file.name.slice(0, 180),
    mime: file.type,
  };
}

export async function getJastipAssetSignedUrl(storagePath: string): Promise<string> {
  if (!storagePath || storagePath.includes('..') || storagePath.startsWith('/')) {
    throw new Error('Lokasi berkas tidak valid.');
  }
  const client = requireSupabaseClient();
  const { data, error } = await client.storage
    .from(JASTIP_ASSETS_BUCKET)
    .createSignedUrl(storagePath, 300);

  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Gagal membuka berkas lampiran Jastip.');
  }
  return data.signedUrl;
}

export interface CreateCustomJastipOrderInput {
  customerId: string;
  customerName: string;
  customerPhone?: string;
  pickupPlaceName: string;
  pickupAddress: string;
  pickupLatitude: number;
  pickupLongitude: number;
  pickupLocationNotes?: string;
  deliveryAddress: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  notes?: string;
  routingStatus: RoutingStatus;
  routingProvider?: string | null;
  routeDistanceKm: number | null;
  routeDurationMinutes: number | null;
  items: Array<{
    itemName: string;
    quantity: number;
    itemNotes?: string;
    referenceFile?: File | null;
  }>;
}

export async function createCustomJastipOrderInSupabase(
  input: CreateCustomJastipOrderInput,
): Promise<OrderWithDetails> {
  if (input.items.length === 0) {
    throw new Error('Tambahkan minimal satu barang yang ingin dititipkan.');
  }
  if (!Number.isFinite(input.pickupLatitude) || !Number.isFinite(input.pickupLongitude)) {
    throw new Error('Pilih titik lokasi pembelian pada peta terlebih dahulu.');
  }
  if (input.deliveryAddress.trim().length < 5) {
    throw new Error('Alamat tujuan pengantaran minimal 5 karakter.');
  }
  if (input.customerName.trim().length < 2) {
    throw new Error('Nama penerima minimal 2 karakter.');
  }

  for (const item of input.items) {
    if (item.itemName.trim().length < 2) {
      throw new Error('Nama setiap barang minimal 2 karakter.');
    }
    if (item.referenceFile) {
      const fErr = validateJastipAssetFile(item.referenceFile);
      if (fErr) throw new Error(`Foto referensi "${item.itemName}": ${fErr}`);
    }
  }

  const client = requireSupabaseClient();

  // Upload optional reference photos first
  const uploadedPhotos: Array<{ path: string; name: string; mime: string } | null> = [];
  for (const item of input.items) {
    if (item.referenceFile) {
      const uploaded = await uploadJastipAsset(input.customerId, item.referenceFile, 'ref');
      uploadedPhotos.push(uploaded);
    } else {
      uploadedPhotos.push(null);
    }
  }

  const { data: createdOrder, error: orderError } = await client
    .from('orders')
    .insert({
      customer_id: input.customerId,
      order_type: 'custom_jastip',
      customer_name: input.customerName.trim(),
      customer_phone: input.customerPhone?.trim() || null,
      pickup_place_name: input.pickupPlaceName.trim() || null,
      pickup_address: input.pickupAddress.trim(),
      pickup_latitude: Number(input.pickupLatitude.toFixed(6)),
      pickup_longitude: Number(input.pickupLongitude.toFixed(6)),
      pickup_location_notes: input.pickupLocationNotes?.trim() || null,
      delivery_address: input.deliveryAddress.trim(),
      delivery_latitude: input.deliveryLatitude,
      delivery_longitude: input.deliveryLongitude,
      notes: input.notes?.trim() || null,
      routing_status: input.routingStatus,
      routing_provider: input.routingProvider ?? null,
      route_distance_km: input.routeDistanceKm,
      route_duration_minutes: input.routeDurationMinutes,
      total_umkm: 1,
      product_subtotal: 0,
    })
    .select('*')
    .single();

  if (orderError) {
    // Cleanup uploaded reference photos if order creation fails
    const paths = uploadedPhotos
      .filter((p): p is { path: string; name: string; mime: string } => Boolean(p))
      .map((p) => p.path);
    if (paths.length > 0) {
      await client.storage.from(JASTIP_ASSETS_BUCKET).remove(paths).catch(() => undefined);
    }
    if (orderError.message.toLowerCase().includes('order_type')) {
      throw new Error(
        'Fitur Jastip Custom Tempat belum aktif di database. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal menyimpan permintaan Jastip Custom: ${orderError.message}`);
  }

  const orderId = (createdOrder as { id: string }).id;
  const serviceAreaStatus = (createdOrder as { service_area_status?: string }).service_area_status;

  const itemRows = input.items.map((item, idx) => ({
    order_id: orderId,
    item_order: idx + 1,
    item_name: item.itemName.trim(),
    quantity: Math.max(1, Math.floor(item.quantity)),
    item_notes: item.itemNotes?.trim() || null,
    reference_photo_path: uploadedPhotos[idx]?.path ?? null,
    reference_photo_name: uploadedPhotos[idx]?.name ?? null,
    reference_photo_mime: uploadedPhotos[idx]?.mime ?? null,
  }));

  const { error: itemsError } = await client.from('custom_jastip_items').insert(itemRows);
  if (itemsError) {
    throw new Error(`Permintaan dibuat, namun gagal menyimpan daftar barang: ${itemsError.message}`);
  }

  // Trigger auto-dispatch ONLY when inside active service area
  if (serviceAreaStatus === 'inside') {
    try {
      const { error: dispatchErr } = await client.rpc('dispatch_order_to_nearest_driver', {
        p_order_id: orderId,
        p_offer_timeout_seconds: null,
      });
      if (dispatchErr && !isMissingFunctionError(dispatchErr)) {
        console.warn('Auto-dispatch jastip warning:', dispatchErr.message);
      }
    } catch (dispatchErr) {
      console.warn('Auto-dispatch jastip warning:', dispatchErr);
    }
  }

  const { data: fullOrder, error: reloadErr } = await client
    .from('orders')
    .select('*, order_stops (*), order_items (*), custom_jastip_items (*)')
    .eq('id', orderId)
    .single();

  if (reloadErr) {
    throw new Error(`Permintaan tersimpan, namun gagal memuat rincian: ${reloadErr.message}`);
  }

  const row = fullOrder as OrderWithDetails;
  return {
    ...row,
    order_stops: [...(row.order_stops ?? [])].sort((a, b) => a.pickup_order - b.pickup_order),
    order_items: row.order_items ?? [],
    custom_jastip_items: [...(row.custom_jastip_items ?? [])].sort(
      (a: CustomJastipItemRow, b: CustomJastipItemRow) => a.item_order - b.item_order,
    ),
  };
}

export async function reviewJastipServiceAreaAsAdmin(
  orderId: string,
  decision: 'approve' | 'reject',
  note?: string,
): Promise<void> {
  if (decision === 'reject' && !note?.trim()) {
    throw new Error('Alasan penolakan wajib diisi.');
  }
  const client = requireSupabaseClient();
  const { error } = await client.rpc('review_jastip_service_area_as_admin', {
    p_order_id: orderId,
    p_decision: decision,
    p_note: note?.trim() || null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi peninjauan area layanan belum aktif. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal meninjau area layanan pesanan.');
  }
}

export interface DriverJastipQuoteItemInput {
  id: string;
  availability_status: Exclude<JastipItemAvailabilityStatus, 'pending'>;
  found_quantity: number;
  actual_unit_price: number | null;
  driver_item_note?: string | null;
}

export async function driverSubmitJastipQuote(
  orderId: string,
  items: DriverJastipQuoteItemInput[],
  note?: string,
): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client.rpc('driver_submit_jastip_quote', {
    p_order_id: orderId,
    p_items: items,
    p_note: note?.trim() || null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi konfirmasi harga Jastip belum aktif. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal mengirim konfirmasi harga aktual.');
  }
}

export async function buyerApproveJastipPrice(orderId: string): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client.rpc('buyer_approve_jastip_price', {
    p_order_id: orderId,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi persetujuan harga Jastip belum aktif. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal menyetujui harga aktual.');
  }
}

export async function driverUploadJastipReceiptAndAttach(
  orderId: string,
  driverUserId: string,
  file: File,
): Promise<void> {
  const uploaded = await uploadJastipAsset(driverUserId, file, 'receipt');
  const client = requireSupabaseClient();
  const { error } = await client.rpc('driver_upload_jastip_receipt', {
    p_order_id: orderId,
    p_storage_path: uploaded.path,
    p_file_name: uploaded.name,
    p_mime_type: uploaded.mime,
  });

  if (error) {
    await client.storage.from(JASTIP_ASSETS_BUCKET).remove([uploaded.path]).catch(() => undefined);
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi unggah bukti pembelian belum aktif. Jalankan migration 012_jastip_custom_and_service_areas.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal menyimpan bukti pembelian.');
  }
}
