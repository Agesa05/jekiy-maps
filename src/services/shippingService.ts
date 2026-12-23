import { requireSupabaseClient, supabase } from '@/src/lib/supabase';
import {
  DEFAULT_SHIPPING_TARIFF,
  validateShippingTariff,
  type ShippingTariff,
} from '@/src/lib/shipping';
import { validateDpProofFile, isSafeDpProofPath } from '@/src/lib/dp';
import { OFFER_TIMEOUT_SECONDS } from '@/src/lib/dispatch';
import { safeTimestampToIso } from '@/src/lib/regularAddressVerification';
import type {
  AdminNotificationRow,
  DpPaymentMethod,
  DriverAvailabilityRow,
  DriverAvailabilityStatus,
  DriverNotificationRow,
  IssueCategory,
  OrderActivityLogRow,
  OrderActivityType,
  OrderAddressVerificationLogRow,
  OrderAssignmentRow,
  OrderCommunicationEventType,
  OrderCommunicationLogRow,
  OrderDpVerificationLogRow,
  OrderLifecycleStatus,
  OrderWithDetails,
  PaymentStatus,
  RoutingStatus,
  SettlementStatus,
  ShippingSettingsRow,
  WhatsAppConfirmationStatus,
} from '@/src/types';

export const DP_PROOFS_BUCKET = 'dp-proofs';

export interface ShippingSettingsResult {
  tariff: ShippingTariff;
  source: 'supabase' | 'default';
  tableAvailable: boolean;
  updatedAt: string | null;
}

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

function isMissingWhatsAppColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    (code === '42703' || code === 'PGRST204' || msg.includes('could not find')) &&
    msg.includes('whatsapp_')
  );
}

function isMissingDriverWaColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    (code === '42703' || code === 'PGRST204' || msg.includes('could not find')) &&
    msg.includes('driver_wa_')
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

function isMissingColumnError(
  error: { code?: string; message?: string } | null,
  columnHint?: string
): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  const matchesCode = code === '42703' || code === 'PGRST204' || msg.includes('could not find');
  if (!matchesCode) return false;
  return columnHint ? msg.includes(columnHint.toLowerCase()) : true;
}

function mapRowToTariff(row: ShippingSettingsRow): ShippingTariff {
  return {
    baseDistanceKm: Number(row.base_distance_km),
    baseFee: Number(row.base_fee),
    extraFeePerKm: Number(row.extra_fee_per_km),
    extraUmkmFee: Number(row.extra_umkm_fee),
    jekiySharePercent: Number(row.jekiy_share_percent),
    driverSharePercent: Number(row.driver_share_percent),
    adminWhatsappNumber: row.admin_whatsapp_number ?? null,
  };
}

export async function fetchShippingSettings(): Promise<ShippingSettingsResult> {
  if (!supabase) {
    return {
      tariff: { ...DEFAULT_SHIPPING_TARIFF },
      source: 'default',
      tableAvailable: false,
      updatedAt: null,
    };
  }

  const { data, error } = await supabase
    .from('shipping_settings')
    .select('*')
    .eq('id', 1)
    .maybeSingle();

  if (error) {
    if (isMissingTableError(error)) {
      return {
        tariff: { ...DEFAULT_SHIPPING_TARIFF },
        source: 'default',
        tableAvailable: false,
        updatedAt: null,
      };
    }
    return {
      tariff: { ...DEFAULT_SHIPPING_TARIFF },
      source: 'default',
      tableAvailable: false,
      updatedAt: null,
    };
  }

  if (!data) {
    return {
      tariff: { ...DEFAULT_SHIPPING_TARIFF },
      source: 'default',
      tableAvailable: true,
      updatedAt: null,
    };
  }

  const row = data as ShippingSettingsRow;
  return {
    tariff: mapRowToTariff(row),
    source: 'supabase',
    tableAvailable: true,
    updatedAt: row.updated_at,
  };
}

export async function updateShippingSettingsAsAdmin(
  tariff: ShippingTariff
): Promise<ShippingSettingsRow> {
  const validationError = validateShippingTariff(tariff);
  if (validationError) {
    throw new Error(validationError);
  }

  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('shipping_settings')
    .update({
      base_distance_km: Number(tariff.baseDistanceKm.toFixed(2)),
      base_fee: Math.round(tariff.baseFee),
      extra_fee_per_km: Math.round(tariff.extraFeePerKm),
      extra_umkm_fee: Math.round(tariff.extraUmkmFee),
      jekiy_share_percent: Number(tariff.jekiySharePercent.toFixed(2)),
      driver_share_percent: Number(tariff.driverSharePercent.toFixed(2)),
      admin_whatsapp_number: tariff.adminWhatsappNumber?.trim() || null,
    })
    .eq('id', 1)
    .select('*')
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      throw new Error(
        'Tabel public.shipping_settings belum tersedia. Jalankan migration 006_shipping_and_orders.sql di Supabase SQL Editor terlebih dahulu.'
      );
    }
    throw new Error(`Gagal menyimpan pengaturan ongkir: ${error.message}`);
  }

  return data as ShippingSettingsRow;
}

export interface CreateOrderDraftInput {
  customerId: string;
  customerName: string;
  customerPhone?: string;
  deliveryAddress: string;
  deliveryLatitude: number | null;
  deliveryLongitude: number | null;
  notes?: string;
  routingStatus: RoutingStatus;
  routingProvider?: string | null;
  routeDistanceKm: number | null;
  routeDurationMinutes: number | null;
  productSubtotal: number;
  stops: Array<{
    umkmId: string;
    pickupOrder: number;
    umkmNameSnapshot: string;
    locationAddressSnapshot: string;
    locationLatSnapshot: number | null;
    locationLngSnapshot: number | null;
  }>;
  items?: Array<{
    umkmId: string;
    menuId: string | null;
    itemNameSnapshot: string;
    unitPriceSnapshot: number;
    quantity: number;
  }>;
}

export type AutoDispatchOutcomeStatus =
  | 'offered'
  | 'already_accepted'
  | 'no_driver'
  | 'rpc_missing'
  | 'rpc_error'
  | 'skipped_legacy_status';

export interface AutoDispatchResult {
  status: AutoDispatchOutcomeStatus;
  errorMessage?: string;
  driverId?: string | null;
  attemptCount?: number;
  expiresAt?: string | null;
}

export type CreatedOrderWithDispatch = OrderWithDetails & {
  autoDispatchResult: AutoDispatchResult;
};

export interface OrdersQueryResult {
  orders: OrderWithDetails[];
  tableAvailable: boolean;
  errorMessage: string | null;
}

const ORDER_WITH_DETAILS_SELECT_BASE = `
  *,
  order_stops (
    id,
    order_id,
    umkm_id,
    pickup_order,
    umkm_name_snapshot,
    location_address_snapshot,
    location_lat_snapshot,
    location_lng_snapshot,
    picked_up,
    picked_up_at
  ),
  order_items (
    id,
    order_id,
    umkm_id,
    menu_id,
    item_name_snapshot,
    unit_price_snapshot,
    quantity,
    line_total
  )
`;

const ORDER_WITH_DETAILS_SELECT = `
  ${ORDER_WITH_DETAILS_SELECT_BASE},
  custom_jastip_items (
    id,
    order_id,
    item_order,
    item_name,
    quantity,
    item_notes,
    reference_photo_path,
    reference_photo_name,
    reference_photo_mime,
    availability_status,
    found_quantity,
    actual_unit_price,
    actual_line_total,
    driver_item_note,
    created_at,
    updated_at
  )
`;

function isMissingCustomJastipRelationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message ?? '').toLowerCase();
  return msg.includes('custom_jastip_items');
}

function normalizeOrders(raw: unknown): OrderWithDetails[] {
  const list = (raw ?? []) as OrderWithDetails[];
  return list.map((order) => ({
    ...order,
    order_stops: [...(order.order_stops ?? [])].sort(
      (a, b) => a.pickup_order - b.pickup_order
    ),
    order_items: order.order_items ?? [],
    custom_jastip_items: [...(order.custom_jastip_items ?? [])].sort(
      (a, b) => a.item_order - b.item_order
    ),
  }));
}

/**
 * Inserts a regular order into Supabase.
 * Requires at least 1 valid product item; product_subtotal is derived strictly
 * from the items so a regular order can never have subtotal > 0 with 0 items.
 * Prefers the atomic RPC `create_regular_order_atomic` (migration 014) so that
 * orders, order_stops, and order_items commit/rollback in a single transaction.
 * Snapshot tariff, distance fee, extra UMKM fee, JEKIY share, driver share, and
 * DP 70% remain strictly enforced by PostgreSQL triggers (migrations 006/011/012).
 */
export async function createOrderDraftInSupabase(
  input: CreateOrderDraftInput
): Promise<CreatedOrderWithDispatch> {
  if (input.stops.length === 0) {
    throw new Error('Pilih minimal satu Mitra UMKM JEKIY.');
  }
  if (input.deliveryAddress.trim().length < 5) {
    throw new Error('Alamat pengantaran minimal 5 karakter.');
  }
  if (input.customerName.trim().length < 2) {
    throw new Error('Nama penerima minimal 2 karakter.');
  }

  const rawItems = input.items ?? [];
  if (rawItems.length === 0) {
    throw new Error(
      'Pilih minimal satu produk dari menu UMKM untuk membuat pesanan reguler.'
    );
  }

  const stopUmkmIdSet = new Set(input.stops.map((stop) => stop.umkmId));
  const validatedItems = rawItems.map((item) => {
    const trimmedName = item.itemNameSnapshot.trim();
    const unitPrice = Math.round(Number(item.unitPriceSnapshot));
    const quantity = Math.floor(Number(item.quantity));

    if (!item.umkmId || !stopUmkmIdSet.has(item.umkmId)) {
      throw new Error(
        `Item "${trimmedName || 'produk'}" tidak sesuai dengan daftar UMKM yang dipilih.`
      );
    }
    if (!trimmedName) {
      throw new Error('Nama item produk tidak valid.');
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error(`Harga satuan item "${trimmedName}" tidak valid.`);
    }
    if (!Number.isFinite(quantity) || quantity < 1) {
      throw new Error(`Kuantitas item "${trimmedName}" minimal 1.`);
    }

    return {
      umkmId: item.umkmId,
      menuId: item.menuId || null,
      itemNameSnapshot: trimmedName,
      unitPriceSnapshot: unitPrice,
      quantity,
    };
  });

  const computedSubtotal = validatedItems.reduce(
    (sum, item) => sum + item.unitPriceSnapshot * item.quantity,
    0
  );
  if (computedSubtotal <= 0) {
    throw new Error(
      'Total harga produk pesanan reguler harus lebih dari Rp0 berdasarkan item yang dipilih.'
    );
  }

  const client = requireSupabaseClient();
  let orderId: string | null = null;

  // Prefer single-transaction atomic RPC (migration 014) so failure on stops/items
  // rolls back the orders row automatically inside PostgreSQL.
  const stopPayload = input.stops.map((stop, idx) => ({
    umkm_id: stop.umkmId,
    pickup_order: idx + 1,
    umkm_name_snapshot: stop.umkmNameSnapshot,
    location_address_snapshot: stop.locationAddressSnapshot,
    location_lat_snapshot: stop.locationLatSnapshot,
    location_lng_snapshot: stop.locationLngSnapshot,
  }));

  const itemPayload = validatedItems.map((item) => ({
    umkm_id: item.umkmId,
    menu_id: item.menuId,
    item_name_snapshot: item.itemNameSnapshot,
    unit_price_snapshot: item.unitPriceSnapshot,
    quantity: item.quantity,
  }));

  const { data: atomicOrder, error: atomicError } = await client.rpc(
    'create_regular_order_atomic',
    {
      p_customer_name: input.customerName.trim(),
      p_customer_phone: input.customerPhone?.trim() || null,
      p_delivery_address: input.deliveryAddress.trim(),
      p_delivery_latitude: input.deliveryLatitude,
      p_delivery_longitude: input.deliveryLongitude,
      p_notes: input.notes?.trim() || null,
      p_routing_status: input.routingStatus,
      p_routing_provider: input.routingProvider ?? null,
      p_route_distance_km: input.routeDistanceKm,
      p_route_duration_minutes: input.routeDurationMinutes,
      p_stops: stopPayload,
      p_items: itemPayload,
    }
  );

  if (!atomicError && atomicOrder) {
    orderId = (atomicOrder as { id: string }).id;
  } else if (atomicError && !isMissingFunctionError(atomicError)) {
    throw new Error(`Gagal membuat pesanan reguler: ${atomicError.message}`);
  } else {
    // Fallback when migration 014 has not been applied yet:
    // still enforce validated items & computedSubtotal, and never treat failure as success.
    const { data: createdOrder, error: orderError } = await client
      .from('orders')
      .insert({
        customer_id: input.customerId,
        customer_name: input.customerName.trim(),
        customer_phone: input.customerPhone?.trim() || null,
        delivery_address: input.deliveryAddress.trim(),
        delivery_latitude: input.deliveryLatitude,
        delivery_longitude: input.deliveryLongitude,
        notes: input.notes?.trim() || null,
        routing_status: input.routingStatus,
        routing_provider: input.routingProvider ?? null,
        route_distance_km: input.routeDistanceKm,
        route_duration_minutes: input.routeDurationMinutes,
        total_umkm: input.stops.length,
        product_subtotal: computedSubtotal,
        // Explicitly request auto-dispatch intake so even Admin test checkouts do not fall back
        // to the legacy column DEFAULT 'awaiting_admin_confirmation' from migration 006.
        status: 'waiting_driver',
      })
      .select('*')
      .single();

    if (orderError) {
      if (isMissingTableError(orderError)) {
        throw new Error(
          'Tabel pesanan belum tersedia di Supabase. Jalankan migration 006_shipping_and_orders.sql terlebih dahulu.'
        );
      }
      if (
        orderError.code === '23514' &&
        (orderError.message ?? '').toLowerCase().includes('status')
      ) {
        throw new Error(
          'Skema status pesanan di database belum mendukung auto-dispatch (waiting_driver). Pastikan migration 011_auto_dispatch_and_dp.sql dan 012_jastip_custom_and_service_areas.sql sudah diterapkan.'
        );
      }
      throw new Error(`Gagal menyimpan draf pesanan: ${orderError.message}`);
    }

    orderId = (createdOrder as { id: string }).id;

    const cleanupIncompleteOrder = async () => {
      try {
        await client.from('orders').delete().eq('id', orderId!);
      } catch {
        // RLS may disallow buyer DELETE; migration 014 RPC prevents orphans atomically in DB.
      }
    };

    const stopRows = stopPayload.map((stop) => ({
      order_id: orderId!,
      ...stop,
    }));

    const { error: stopsError } = await client.from('order_stops').insert(stopRows);
    if (stopsError) {
      await cleanupIncompleteOrder();
      throw new Error(
        `Pesanan dibatalkan karena gagal menyimpan urutan jemput UMKM: ${stopsError.message}`
      );
    }

    const itemRows = itemPayload.map((item) => ({
      order_id: orderId!,
      ...item,
    }));

    const { error: itemsError } = await client.from('order_items').insert(itemRows);
    if (itemsError) {
      await cleanupIncompleteOrder();
      throw new Error(
        `Pesanan dibatalkan karena gagal menyimpan rincian item produk: ${itemsError.message} (Terapkan migration 014_atomic_regular_order_creation.sql untuk rollback atomik penuh di database.)`
      );
    }
  }

  // Trigger automatic nearest-driver dispatch immediately and surface exact outcome/errors
  let dispatchErrorStatus: 'rpc_missing' | 'rpc_error' | null = null;
  let dispatchErrorMessage: string | undefined;

  try {
    const { error: dispatchErr } = await client.rpc('dispatch_order_to_nearest_driver', {
      p_order_id: orderId,
      p_offer_timeout_seconds: null,
    });
    if (dispatchErr) {
      if (isMissingFunctionError(dispatchErr)) {
        dispatchErrorStatus = 'rpc_missing';
        dispatchErrorMessage =
          'Fungsi RPC dispatch_order_to_nearest_driver belum tersedia di database Supabase. Pastikan migration 011 dan 012 sudah dijalankan.';
      } else {
        dispatchErrorStatus = 'rpc_error';
        dispatchErrorMessage =
          dispatchErr.message || 'Gagal menjalankan pencarian driver otomatis.';
      }
    }
  } catch (dispatchErr) {
    dispatchErrorStatus = 'rpc_error';
    dispatchErrorMessage =
      dispatchErr instanceof Error
        ? dispatchErr.message
        : 'Gagal menghubungi fungsi pencarian driver otomatis.';
  }

  let { data: fullOrder, error: reloadError } = await client
    .from('orders')
    .select(ORDER_WITH_DETAILS_SELECT)
    .eq('id', orderId)
    .single();

  if (reloadError && isMissingCustomJastipRelationError(reloadError)) {
    const retry = await client
      .from('orders')
      .select(ORDER_WITH_DETAILS_SELECT_BASE)
      .eq('id', orderId)
      .single();
    fullOrder = retry.data as typeof fullOrder;
    reloadError = retry.error;
  }

  if (reloadError) {
    throw new Error(`Pesanan tersimpan, namun gagal memuat rincian: ${reloadError.message}`);
  }

  const normalized = normalizeOrders([fullOrder])[0];
  if (!normalized.order_items || normalized.order_items.length === 0) {
    throw new Error(
      'Pesanan reguler gagal diverifikasi karena tidak memiliki rincian item produk (order_items kosong).'
    );
  }
  let autoDispatchResult: AutoDispatchResult;

  if (dispatchErrorStatus) {
    autoDispatchResult = {
      status: dispatchErrorStatus,
      errorMessage: dispatchErrorMessage,
      driverId: normalized.driver_id,
      attemptCount: normalized.dispatch_attempt_count ?? 0,
      expiresAt: normalized.dispatch_offer_expires_at ?? null,
    };
  } else if (normalized.status === 'awaiting_admin_confirmation') {
    autoDispatchResult = {
      status: 'skipped_legacy_status',
      errorMessage:
        'Database masih mengembalikan status awaiting_admin_confirmation. Periksa trigger compute_order_shipping_fields() pada migration 011 & 012.',
      driverId: normalized.driver_id,
      attemptCount: normalized.dispatch_attempt_count ?? 0,
      expiresAt: normalized.dispatch_offer_expires_at ?? null,
    };
  } else if (normalized.status === 'awaiting_driver_acceptance') {
    autoDispatchResult = {
      status: 'offered',
      driverId: normalized.driver_id,
      attemptCount: normalized.dispatch_attempt_count ?? 0,
      expiresAt: normalized.dispatch_offer_expires_at ?? null,
    };
  } else if (normalized.driver_id && normalized.driver_accepted_at) {
    autoDispatchResult = {
      status: 'already_accepted',
      driverId: normalized.driver_id,
      attemptCount: normalized.dispatch_attempt_count ?? 0,
      expiresAt: null,
    };
  } else {
    autoDispatchResult = {
      status: 'no_driver',
      driverId: normalized.driver_id,
      attemptCount: normalized.dispatch_attempt_count ?? 0,
      expiresAt: null,
    };
  }

  return {
    ...normalized,
    autoDispatchResult,
  };
}

export async function fetchAllOrdersForAdmin(): Promise<OrdersQueryResult> {
  const client = requireSupabaseClient();
  let { data, error } = await client
    .from('orders')
    .select(ORDER_WITH_DETAILS_SELECT)
    .order('created_at', { ascending: false });

  if (error && isMissingCustomJastipRelationError(error)) {
    const retry = await client
      .from('orders')
      .select(ORDER_WITH_DETAILS_SELECT_BASE)
      .order('created_at', { ascending: false });
    data = retry.data as typeof data;
    error = retry.error;
  }

  if (error) {
    if (isMissingTableError(error)) {
      return {
        orders: [],
        tableAvailable: false,
        errorMessage: null,
      };
    }
    return {
      orders: [],
      tableAvailable: true,
      errorMessage: `Gagal memuat daftar pesanan: ${error.message}`,
    };
  }

  return {
    orders: normalizeOrders(data),
    tableAvailable: true,
    errorMessage: null,
  };
}

export async function fetchAssignedOrdersForDriver(
  driverId: string
): Promise<OrdersQueryResult> {
  const client = requireSupabaseClient();
  let { data, error } = await client
    .from('orders')
    .select(ORDER_WITH_DETAILS_SELECT)
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false });

  if (error && isMissingCustomJastipRelationError(error)) {
    const retry = await client
      .from('orders')
      .select(ORDER_WITH_DETAILS_SELECT_BASE)
      .eq('driver_id', driverId)
      .order('created_at', { ascending: false });
    data = retry.data as typeof data;
    error = retry.error;
  }

  if (error) {
    if (isMissingTableError(error)) {
      return {
        orders: [],
        tableAvailable: false,
        errorMessage: null,
      };
    }
    return {
      orders: [],
      tableAvailable: true,
      errorMessage: `Gagal memuat tugas pengantaran: ${error.message}`,
    };
  }

  return {
    orders: normalizeOrders(data),
    tableAvailable: true,
    errorMessage: null,
  };
}

export async function fetchCustomerOrders(customerId: string): Promise<OrdersQueryResult> {
  const client = requireSupabaseClient();
  let { data, error } = await client
    .from('orders')
    .select(ORDER_WITH_DETAILS_SELECT)
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false });

  if (error && isMissingCustomJastipRelationError(error)) {
    const retry = await client
      .from('orders')
      .select(ORDER_WITH_DETAILS_SELECT_BASE)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false });
    data = retry.data as typeof data;
    error = retry.error;
  }

  if (error) {
    if (isMissingTableError(error)) {
      return {
        orders: [],
        tableAvailable: false,
        errorMessage: null,
      };
    }
    return {
      orders: [],
      tableAvailable: true,
      errorMessage: `Gagal memuat riwayat pesanan: ${error.message}`,
    };
  }

  return {
    orders: normalizeOrders(data),
    tableAvailable: true,
    errorMessage: null,
  };
}

export interface AdminOrderUpdatePatch {
  routeDistanceKm?: number | null;
  routingStatus?: RoutingStatus;
  productSubtotal?: number;
  shippingConfirmed?: boolean;
  driverId?: string | null;
  status?: OrderLifecycleStatus;
  paymentStatus?: PaymentStatus;
  settlementStatus?: SettlementStatus;
}

export async function updateOrderAsAdmin(
  orderId: string,
  patch: AdminOrderUpdatePatch
): Promise<OrderWithDetails> {
  const client = requireSupabaseClient();
  const payload: Record<string, unknown> = {};

  if (patch.routeDistanceKm !== undefined) payload.route_distance_km = patch.routeDistanceKm;
  if (patch.routingStatus !== undefined) payload.routing_status = patch.routingStatus;
  if (patch.productSubtotal !== undefined) {
    payload.product_subtotal = Math.max(0, Math.round(patch.productSubtotal));
  }
  if (patch.shippingConfirmed !== undefined) payload.shipping_confirmed = patch.shippingConfirmed;
  if (patch.driverId !== undefined) payload.driver_id = patch.driverId;
  if (patch.status !== undefined) payload.status = patch.status;
  if (patch.paymentStatus !== undefined) payload.payment_status = patch.paymentStatus;
  if (patch.settlementStatus !== undefined) payload.settlement_status = patch.settlementStatus;

  const { data, error } = await client
    .from('orders')
    .update(payload)
    .eq('id', orderId)
    .select(ORDER_WITH_DETAILS_SELECT)
    .single();

  if (error) {
    throw new Error(`Gagal memperbarui pesanan: ${error.message}`);
  }

  return normalizeOrders([data])[0];
}

export interface ConfirmOrderShippingResult {
  order: OrderWithDetails;
  waColumnsAvailable: boolean;
}

/**
 * Atomically updates an existing order row (never inserts a duplicate) to record
 * verified route distance, product subtotal, shipping_confirmed = true,
 * status = 'confirmed', and server-side audit timestamp/admin ID.
 */
export async function confirmOrderShippingAsAdmin(
  orderId: string,
  input: {
    routeDistanceKm: number;
    productSubtotal: number;
    paymentStatus: PaymentStatus;
    settlementStatus: SettlementStatus;
    driverId?: string | null;
    markWhatsAppOpened?: boolean;
    nextWhatsAppSendCount?: number;
    /** When true, preserves current auto-dispatch / fulfillment status instead of forcing 'confirmed'. */
    preserveStatus?: boolean;
  }
): Promise<ConfirmOrderShippingResult> {
  if (!Number.isFinite(input.routeDistanceKm) || input.routeDistanceKm < 0) {
    throw new Error('Jarak rute terverifikasi harus berupa angka non-negatif.');
  }
  if (!Number.isFinite(input.productSubtotal) || input.productSubtotal < 0) {
    throw new Error('Total produk harus berupa angka non-negatif.');
  }

  const client = requireSupabaseClient();
  const basePayload: Record<string, unknown> = {
    route_distance_km: Number(input.routeDistanceKm.toFixed(3)),
    routing_status: 'calculated',
    product_subtotal: Math.max(0, Math.round(input.productSubtotal)),
    shipping_confirmed: true,
    payment_status: input.paymentStatus,
    settlement_status: input.settlementStatus,
  };
  if (!input.preserveStatus) {
    basePayload.status = 'confirmed';
  }
  if (input.driverId !== undefined) {
    basePayload.driver_id = input.driverId;
  }

  const payloadWithWa: Record<string, unknown> = { ...basePayload };
  if (input.markWhatsAppOpened) {
    payloadWithWa.whatsapp_confirmation_status = 'whatsapp_opened';
    if (input.nextWhatsAppSendCount !== undefined) {
      payloadWithWa.whatsapp_send_count = Math.max(1, Math.floor(input.nextWhatsAppSendCount));
    }
  }

  const { data, error } = await client
    .from('orders')
    .update(payloadWithWa)
    .eq('id', orderId)
    .select(ORDER_WITH_DETAILS_SELECT)
    .single();

  if (!error) {
    return {
      order: normalizeOrders([data])[0],
      waColumnsAvailable: true,
    };
  }

  // Graceful fallback if migration 007 has not yet been executed in Supabase
  if (isMissingWhatsAppColumnError(error)) {
    const retry = await client
      .from('orders')
      .update(basePayload)
      .eq('id', orderId)
      .select(ORDER_WITH_DETAILS_SELECT)
      .single();

    if (retry.error) {
      throw new Error(`Gagal mengonfirmasi ongkir pesanan: ${retry.error.message}`);
    }

    return {
      order: normalizeOrders([retry.data])[0],
      waColumnsAvailable: false,
    };
  }

  throw new Error(`Gagal mengonfirmasi ongkir pesanan: ${error.message}`);
}

export interface UpdateWhatsAppStatusResult {
  order: OrderWithDetails | null;
  waColumnsAvailable: boolean;
}

/**
 * Updates separated WhatsApp communication status without altering order fulfillment
 * status, shipping fees, or tariff snapshot.
 */
export async function updateOrderWhatsAppStatusAsAdmin(
  orderId: string,
  nextStatus: WhatsAppConfirmationStatus,
  options?: { incrementSendCountFrom?: number }
): Promise<UpdateWhatsAppStatusResult> {
  const client = requireSupabaseClient();
  const payload: Record<string, unknown> = {
    whatsapp_confirmation_status: nextStatus,
  };

  if (
    nextStatus === 'whatsapp_opened' &&
    options?.incrementSendCountFrom !== undefined
  ) {
    payload.whatsapp_send_count = Math.max(0, Math.floor(options.incrementSendCountFrom)) + 1;
  }

  const { data, error } = await client
    .from('orders')
    .update(payload)
    .eq('id', orderId)
    .select(ORDER_WITH_DETAILS_SELECT)
    .single();

  if (error) {
    if (isMissingWhatsAppColumnError(error)) {
      return { order: null, waColumnsAvailable: false };
    }
    throw new Error(`Gagal memperbarui status komunikasi WhatsApp: ${error.message}`);
  }

  return {
    order: normalizeOrders([data])[0],
    waColumnsAvailable: true,
  };
}

export interface CommunicationLogsQueryResult {
  logsByOrderId: Record<string, OrderCommunicationLogRow[]>;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchOrderCommunicationLogs(
  orderIds: string[]
): Promise<CommunicationLogsQueryResult> {
  const client = requireSupabaseClient();

  if (orderIds.length === 0) {
    const { error: probeError } = await client
      .from('order_communication_logs')
      .select('id', { count: 'exact', head: true });
    if (probeError && isMissingTableError(probeError)) {
      return { logsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return { logsByOrderId: {}, tableAvailable: true, errorMessage: null };
  }

  const { data, error } = await client
    .from('order_communication_logs')
    .select('*')
    .in('order_id', orderIds)
    .order('created_at', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) {
      return {
        logsByOrderId: {},
        tableAvailable: false,
        errorMessage: null,
      };
    }
    return {
      logsByOrderId: {},
      tableAvailable: true,
      errorMessage: `Gagal memuat riwayat komunikasi: ${error.message}`,
    };
  }

  const grouped: Record<string, OrderCommunicationLogRow[]> = {};
  for (const row of (data ?? []) as OrderCommunicationLogRow[]) {
    if (!grouped[row.order_id]) grouped[row.order_id] = [];
    grouped[row.order_id].push(row);
  }

  return {
    logsByOrderId: grouped,
    tableAvailable: true,
    errorMessage: null,
  };
}

export interface RecordCommunicationLogResult {
  logged: boolean;
  logTableAvailable: boolean;
  errorMessage: string | null;
}

/**
 * Best-effort append to public.order_communication_logs.
 * NEVER throws so a logging failure can NEVER cancel or roll back order confirmation.
 */
export async function recordOrderCommunicationLog(input: {
  orderId: string;
  eventType: OrderCommunicationEventType;
  communicationStatus: WhatsAppConfirmationStatus;
  recipientPhone?: string | null;
  notes?: string | null;
}): Promise<RecordCommunicationLogResult> {
  try {
    const client = requireSupabaseClient();
    const { error } = await client.from('order_communication_logs').insert({
      order_id: input.orderId,
      channel: 'whatsapp',
      event_type: input.eventType,
      communication_status: input.communicationStatus,
      recipient_phone: input.recipientPhone?.trim() || null,
      notes: input.notes?.trim() || null,
    });

    if (error) {
      if (isMissingTableError(error)) {
        return {
          logged: false,
          logTableAvailable: false,
          errorMessage: null,
        };
      }
      return {
        logged: false,
        logTableAvailable: true,
        errorMessage: error.message,
      };
    }

    return {
      logged: true,
      logTableAvailable: true,
      errorMessage: null,
    };
  } catch (err) {
    return {
      logged: false,
      logTableAvailable: true,
      errorMessage: err instanceof Error ? err.message : 'Gagal mencatat riwayat komunikasi.',
    };
  }
}

export async function updateDriverOrderStatus(
  orderId: string,
  status: 'heading_to_umkm' | 'picking_up' | 'picked_up' | 'delivering' | 'completed'
): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('orders')
    .update({ status })
    .eq('id', orderId);

  if (error) {
    throw new Error(`Gagal memperbarui status pengantaran: ${error.message}`);
  }
}

export async function toggleOrderStopPickedUp(
  stopId: string,
  pickedUp: boolean
): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('order_stops')
    .update({ picked_up: pickedUp })
    .eq('id', stopId);

  if (error) {
    throw new Error(`Gagal memperbarui status penjemputan UMKM: ${error.message}`);
  }
}

// ----------------------------------------------------------------------------
// Migration 008: Driver Availability, Atomic Assignment, Activity History,
// In-App Driver Notifications, Sequential Lifecycle & Driver WA Notification
// ----------------------------------------------------------------------------

export interface DriverAvailabilityQueryResult {
  availabilityByDriverId: Record<string, DriverAvailabilityRow>;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchDriverAvailability(): Promise<DriverAvailabilityQueryResult> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('driver_availability')
    .select('*');

  if (error) {
    if (isMissingTableError(error)) {
      return { availabilityByDriverId: {}, tableAvailable: false, errorMessage: null };
    }
    return {
      availabilityByDriverId: {},
      tableAvailable: true,
      errorMessage: `Gagal memuat status ketersediaan driver: ${error.message}`,
    };
  }

  const map: Record<string, DriverAvailabilityRow> = {};
  for (const row of (data ?? []) as DriverAvailabilityRow[]) {
    map[row.driver_id] = row;
  }
  return { availabilityByDriverId: map, tableAvailable: true, errorMessage: null };
}

export async function updateDriverAvailability(
  driverId: string,
  status: DriverAvailabilityStatus
): Promise<{ row: DriverAvailabilityRow | null; tableAvailable: boolean }> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('driver_availability')
    .upsert(
      {
        driver_id: driverId,
        availability_status: status,
      },
      { onConflict: 'driver_id' }
    )
    .select('*')
    .single();

  if (error) {
    if (isMissingTableError(error)) {
      return { row: null, tableAvailable: false };
    }
    throw new Error(`Gagal memperbarui status ketersediaan: ${error.message}`);
  }

  return { row: data as DriverAvailabilityRow, tableAvailable: true };
}

export interface AssignDriverResult {
  order: OrderWithDetails;
  migration008Available: boolean;
}

export async function assignDriverToOrderAsAdmin(
  orderId: string,
  driverId: string | null,
  reason?: string
): Promise<AssignDriverResult> {
  const client = requireSupabaseClient();

  const { data, error } = await client.rpc('assign_driver_to_order', {
    p_order_id: orderId,
    p_driver_id: driverId,
    p_reason: reason?.trim() || null,
  });

  if (!error && data) {
    const { data: fullOrder, error: reloadErr } = await client
      .from('orders')
      .select(ORDER_WITH_DETAILS_SELECT)
      .eq('id', orderId)
      .single();

    if (reloadErr) {
      throw new Error(`Driver berhasil ditugaskan, namun gagal memuat ulang pesanan: ${reloadErr.message}`);
    }

    return {
      order: normalizeOrders([fullOrder])[0],
      migration008Available: true,
    };
  }

  // Graceful fallback only if migration 008 RPC has not yet been applied
  if (isMissingFunctionError(error)) {
    const updatedOrder = await updateOrderAsAdmin(orderId, { driverId });
    return {
      order: updatedOrder,
      migration008Available: false,
    };
  }

  throw new Error(error?.message || 'Gagal menugaskan driver.');
}

export interface OrderAssignmentsQueryResult {
  assignmentsByOrderId: Record<string, OrderAssignmentRow[]>;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchOrderAssignments(
  orderIds: string[]
): Promise<OrderAssignmentsQueryResult> {
  const client = requireSupabaseClient();

  if (orderIds.length === 0) {
    const { error: probeError } = await client
      .from('order_assignments')
      .select('id', { count: 'exact', head: true });
    if (probeError && isMissingTableError(probeError)) {
      return { assignmentsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return { assignmentsByOrderId: {}, tableAvailable: true, errorMessage: null };
  }

  const { data, error } = await client
    .from('order_assignments')
    .select('*')
    .in('order_id', orderIds)
    .order('assigned_at', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) {
      return { assignmentsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return {
      assignmentsByOrderId: {},
      tableAvailable: true,
      errorMessage: `Gagal memuat riwayat penugasan driver: ${error.message}`,
    };
  }

  const grouped: Record<string, OrderAssignmentRow[]> = {};
  for (const row of (data ?? []) as OrderAssignmentRow[]) {
    if (!grouped[row.order_id]) grouped[row.order_id] = [];
    grouped[row.order_id].push(row);
  }
  return { assignmentsByOrderId: grouped, tableAvailable: true, errorMessage: null };
}

export interface OrderActivityLogsQueryResult {
  logsByOrderId: Record<string, OrderActivityLogRow[]>;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchOrderActivityLogs(
  orderIds: string[]
): Promise<OrderActivityLogsQueryResult> {
  const client = requireSupabaseClient();

  if (orderIds.length === 0) {
    const { error: probeError } = await client
      .from('order_activity_logs')
      .select('id', { count: 'exact', head: true });
    if (probeError && isMissingTableError(probeError)) {
      return { logsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return { logsByOrderId: {}, tableAvailable: true, errorMessage: null };
  }

  const { data, error } = await client
    .from('order_activity_logs')
    .select('*')
    .in('order_id', orderIds)
    .order('created_at', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) {
      return { logsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return {
      logsByOrderId: {},
      tableAvailable: true,
      errorMessage: `Gagal memuat riwayat aktivitas pesanan: ${error.message}`,
    };
  }

  const grouped: Record<string, OrderActivityLogRow[]> = {};
  for (const row of (data ?? []) as OrderActivityLogRow[]) {
    if (!grouped[row.order_id]) grouped[row.order_id] = [];
    grouped[row.order_id].push(row);
  }
  return { logsByOrderId: grouped, tableAvailable: true, errorMessage: null };
}

export async function recordOrderActivityLog(input: {
  orderId: string;
  activityType: OrderActivityType;
  fromValue?: string | null;
  toValue?: string | null;
  notes?: string | null;
}): Promise<{ logged: boolean; tableAvailable: boolean }> {
  try {
    const client = requireSupabaseClient();
    const { error } = await client.from('order_activity_logs').insert({
      order_id: input.orderId,
      activity_type: input.activityType,
      from_value: input.fromValue ?? null,
      to_value: input.toValue ?? null,
      notes: input.notes?.trim() || null,
    });

    if (error) {
      if (isMissingTableError(error)) {
        return { logged: false, tableAvailable: false };
      }
      return { logged: false, tableAvailable: true };
    }
    return { logged: true, tableAvailable: true };
  } catch {
    return { logged: false, tableAvailable: true };
  }
}

export interface DriverNotificationsQueryResult {
  notifications: DriverNotificationRow[];
  unreadCount: number;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchDriverNotifications(
  driverId: string
): Promise<DriverNotificationsQueryResult> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('driver_notifications')
    .select('*')
    .eq('driver_id', driverId)
    .order('created_at', { ascending: false })
    .limit(20);

  if (error) {
    if (isMissingTableError(error)) {
      return {
        notifications: [],
        unreadCount: 0,
        tableAvailable: false,
        errorMessage: null,
      };
    }
    return {
      notifications: [],
      unreadCount: 0,
      tableAvailable: true,
      errorMessage: `Gagal memuat notifikasi tugas: ${error.message}`,
    };
  }

  const list = (data ?? []) as DriverNotificationRow[];
  return {
    notifications: list,
    unreadCount: list.filter((n) => !n.is_read).length,
    tableAvailable: true,
    errorMessage: null,
  };
}

export async function markDriverNotificationRead(notificationId: string): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('driver_notifications')
    .update({ is_read: true })
    .eq('id', notificationId);

  if (error && !isMissingTableError(error)) {
    throw new Error(`Gagal menandai notifikasi dibaca: ${error.message}`);
  }
}

export async function markAllDriverNotificationsRead(driverId: string): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('driver_notifications')
    .update({ is_read: true })
    .eq('driver_id', driverId)
    .eq('is_read', false);

  if (error && !isMissingTableError(error)) {
    throw new Error(`Gagal menandai semua notifikasi dibaca: ${error.message}`);
  }
}

export type DriverLifecycleAction =
  | 'accept_task'
  | 'heading_to_umkm'
  | 'picked_up'
  | 'delivering'
  | 'completed';

export async function updateDriverLifecycleAction(
  orderId: string,
  action: DriverLifecycleAction
): Promise<void> {
  const client = requireSupabaseClient();

  if (action === 'accept_task') {
    const { error } = await client
      .from('orders')
      .update({ driver_accepted_at: new Date().toISOString() })
      .eq('id', orderId);

    if (error) {
      if (isMissingColumnError(error, 'driver_accepted_at')) {
        throw new Error(
          'Kolom driver_accepted_at belum tersedia. Jalankan migration 008_driver_assignment_and_tracking.sql di Supabase SQL Editor.'
        );
      }
      throw new Error(`Gagal menerima tugas pengantaran: ${error.message}`);
    }
    return;
  }

  const { error } = await client
    .from('orders')
    .update({ status: action })
    .eq('id', orderId);

  if (error) {
    // Provide clear guidance if migration 008 status constraint hasn't been executed yet
    if (error.code === '23514' && (action === 'heading_to_umkm' || action === 'picked_up')) {
      throw new Error(
        'Status pengantaran terbaru belum aktif di database. Jalankan migration 008_driver_assignment_and_tracking.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal memperbarui status pengantaran: ${error.message}`);
  }
}

export async function updateDriverWaNotificationStatusAsAdmin(
  orderId: string,
  nextStatus: WhatsAppConfirmationStatus,
  options?: { incrementSendCountFrom?: number }
): Promise<UpdateWhatsAppStatusResult> {
  const client = requireSupabaseClient();
  const payload: Record<string, unknown> = {
    driver_wa_notification_status: nextStatus,
  };

  if (
    nextStatus === 'whatsapp_opened' &&
    options?.incrementSendCountFrom !== undefined
  ) {
    payload.driver_wa_send_count = Math.max(0, Math.floor(options.incrementSendCountFrom)) + 1;
  }

  const { data, error } = await client
    .from('orders')
    .update(payload)
    .eq('id', orderId)
    .select(ORDER_WITH_DETAILS_SELECT)
    .single();

  if (error) {
    if (isMissingDriverWaColumnError(error)) {
      return { order: null, waColumnsAvailable: false };
    }
    throw new Error(`Gagal memperbarui status notifikasi driver via WhatsApp: ${error.message}`);
  }

  return {
    order: normalizeOrders([data])[0],
    waColumnsAvailable: true,
  };
}

// ----------------------------------------------------------------------------
// Migration 011: Auto-Dispatch, Nearest Driver GPS, 9-Step Driver Flow,
// 70% DP Proof & Manual Verification, Issue Reporting, Admin Notifications
// ----------------------------------------------------------------------------

async function reloadOrderWithDetails(orderId: string): Promise<OrderWithDetails> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('orders')
    .select(ORDER_WITH_DETAILS_SELECT)
    .eq('id', orderId)
    .single();

  if (error) {
    throw new Error(`Gagal memuat ulang rincian pesanan: ${error.message}`);
  }
  return normalizeOrders([data])[0];
}

export async function dispatchOrderToNearestDriver(
  orderId: string,
  timeoutSeconds?: number | null
): Promise<{ order: OrderWithDetails; migration011Available: boolean }> {
  const client = requireSupabaseClient();
  const { error } = await client.rpc('dispatch_order_to_nearest_driver', {
    p_order_id: orderId,
    p_offer_timeout_seconds: timeoutSeconds ?? null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      return {
        order: await reloadOrderWithDetails(orderId),
        migration011Available: false,
      };
    }
    throw new Error(error.message || 'Gagal mencari driver terdekat.');
  }

  return {
    order: await reloadOrderWithDetails(orderId),
    migration011Available: true,
  };
}

export async function updateDriverLocationAndAvailability(
  status: DriverAvailabilityStatus,
  latitude?: number | null,
  longitude?: number | null
): Promise<{ row: DriverAvailabilityRow | null; migration011Available: boolean }> {
  const client = requireSupabaseClient();
  const { data, error } = await client.rpc('update_driver_location_and_availability', {
    p_availability_status: status,
    p_latitude: latitude ?? null,
    p_longitude: longitude ?? null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      return { row: null, migration011Available: false };
    }
    throw new Error(error.message || 'Gagal memperbarui lokasi dan ketersediaan driver.');
  }

  return {
    row: data as DriverAvailabilityRow,
    migration011Available: true,
  };
}

export async function respondToDriverOffer(
  orderId: string,
  decision: 'accept' | 'reject',
  reason?: string
): Promise<OrderWithDetails> {
  const client = requireSupabaseClient();
  const { error } = await client.rpc('respond_to_driver_offer', {
    p_order_id: orderId,
    p_decision: decision,
    p_reason: reason?.trim() || null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi penawaran tugas otomatis belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal merespons penawaran tugas.');
  }

  return reloadOrderWithDetails(orderId);
}

export async function expireStaleDriverOffer(orderId: string): Promise<boolean> {
  try {
    const client = requireSupabaseClient();
    const { error } = await client.rpc('expire_stale_driver_offer', {
      p_order_id: orderId,
    });
    if (error) {
      if (!isMissingFunctionError(error)) {
        console.warn('expireStaleDriverOffer warning:', error.message);
      }
      return false;
    }
    return true;
  } catch (err) {
    console.warn('expireStaleDriverOffer warning:', err);
    return false;
  }
}

export async function driverConfirmProductsAvailability(
  orderId: string,
  available: boolean,
  note?: string
): Promise<OrderWithDetails> {
  if (!available && !note?.trim()) {
    throw new Error('Alasan wajib diisi saat melaporkan produk tidak tersedia.');
  }
  const client = requireSupabaseClient();
  const { error } = await client.rpc('driver_confirm_products_availability', {
    p_order_id: orderId,
    p_available: available,
    p_note: note?.trim() || null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi cek ketersediaan produk belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal memperbarui ketersediaan produk.');
  }

  return reloadOrderWithDetails(orderId);
}

export async function driverReportOrderIssue(
  orderId: string,
  category: Exclude<IssueCategory, 'no_driver' | 'driver_rejected_timeout'>,
  description: string
): Promise<OrderWithDetails> {
  if (description.trim().length < 5) {
    throw new Error('Mohon tulis keterangan kendala minimal 5 karakter.');
  }
  const client = requireSupabaseClient();
  const { error } = await client.rpc('driver_report_order_issue', {
    p_order_id: orderId,
    p_category: category,
    p_description: description.trim(),
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi pelaporan kendala belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal melaporkan kendala pesanan.');
  }

  return reloadOrderWithDetails(orderId);
}

export async function driverAdvanceOrderStep(
  orderId: string,
  nextStatus: 'heading_to_umkm' | 'checking_availability' | 'purchasing' | 'picked_up' | 'delivering' | 'completed'
): Promise<OrderWithDetails> {
  const client = requireSupabaseClient();
  const { error } = await client.rpc('driver_advance_order_step', {
    p_order_id: orderId,
    p_next_status: nextStatus,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Alur tahap pesanan terbaru belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal memperbarui tahap pengantaran.');
  }

  return reloadOrderWithDetails(orderId);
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

export async function uploadOrderDpProofAndSubmit(input: {
  orderId: string;
  userId: string;
  file: File;
  paymentMethod: DpPaymentMethod;
  buyerNote?: string;
}): Promise<OrderWithDetails> {
  const validationError = validateDpProofFile(input.file);
  if (validationError) {
    throw new Error(validationError);
  }

  const client = requireSupabaseClient();
  const ext = getFileExtension(input.file);
  const randomSuffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const objectPath = `${input.userId}/${input.orderId}-${randomSuffix}.${ext}`;

  if (!isSafeDpProofPath(objectPath, input.userId)) {
    throw new Error('Lokasi penyimpanan bukti DP tidak valid.');
  }

  const { error: uploadError } = await client.storage
    .from(DP_PROOFS_BUCKET)
    .upload(objectPath, input.file, {
      contentType: input.file.type,
      upsert: false,
    });

  if (uploadError) {
    if (uploadError.message.toLowerCase().includes('bucket')) {
      throw new Error(
        'Bucket penyimpanan bukti DP belum tersedia. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(`Gagal mengunggah bukti DP: ${uploadError.message}`);
  }

  const { error: submitError } = await client.rpc('submit_order_dp_proof', {
    p_order_id: input.orderId,
    p_proof_storage_path: objectPath,
    p_proof_file_name: input.file.name.slice(0, 180),
    p_proof_mime_type: input.file.type,
    p_payment_method: input.paymentMethod,
    p_buyer_note: input.buyerNote?.trim() || null,
  });

  if (submitError) {
    // Clean up orphaned file best-effort if RPC rejected the submission
    await client.storage.from(DP_PROOFS_BUCKET).remove([objectPath]).catch(() => undefined);
    if (isMissingFunctionError(submitError)) {
      throw new Error(
        'Fungsi pengiriman bukti DP belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(submitError.message || 'Gagal menyimpan bukti pembayaran DP.');
  }

  return reloadOrderWithDetails(input.orderId);
}

export async function getDpProofSignedUrl(storagePath: string): Promise<string> {
  if (!storagePath || storagePath.includes('..')) {
    throw new Error('Lokasi file bukti DP tidak valid.');
  }
  const client = requireSupabaseClient();
  const { data, error } = await client.storage
    .from(DP_PROOFS_BUCKET)
    .createSignedUrl(storagePath, 300);

  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Gagal membuka bukti pembayaran DP.');
  }
  return data.signedUrl;
}

export async function verifyOrderDpAsAdmin(
  orderId: string,
  decision: 'verify' | 'reject',
  note?: string
): Promise<OrderWithDetails> {
  if (decision === 'reject' && !note?.trim()) {
    throw new Error('Alasan penolakan DP wajib diisi.');
  }
  const client = requireSupabaseClient();
  const { error } = await client.rpc('verify_order_dp_as_admin', {
    p_order_id: orderId,
    p_decision: decision,
    p_note: note?.trim() || null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi verifikasi DP belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal memverifikasi pembayaran DP.');
  }

  return reloadOrderWithDetails(orderId);
}

export async function resolveOrderIssueAsAdmin(
  orderId: string,
  nextStatus:
    | 'waiting_driver'
    | 'awaiting_area_approval'
    | 'driver_assigned'
    | 'checking_availability'
    | 'awaiting_price_confirmation'
    | 'awaiting_dp_payment'
    | 'cancelled',
  note: string
): Promise<OrderWithDetails> {
  if (!note.trim()) {
    throw new Error('Catatan penyelesaian kendala wajib diisi.');
  }
  const client = requireSupabaseClient();
  const { error } = await client.rpc('resolve_order_issue_as_admin', {
    p_order_id: orderId,
    p_next_status: nextStatus,
    p_note: note.trim(),
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi penyelesaian kendala belum aktif. Jalankan migration 011_auto_dispatch_and_dp.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal menyelesaikan kendala pesanan.');
  }

  return reloadOrderWithDetails(orderId);
}

export interface DpVerificationLogsQueryResult {
  logsByOrderId: Record<string, OrderDpVerificationLogRow[]>;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchOrderDpVerificationLogs(
  orderIds: string[]
): Promise<DpVerificationLogsQueryResult> {
  const client = requireSupabaseClient();
  if (orderIds.length === 0) {
    return { logsByOrderId: {}, tableAvailable: true, errorMessage: null };
  }

  const { data, error } = await client
    .from('order_dp_verification_logs')
    .select('*')
    .in('order_id', orderIds)
    .order('created_at', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) {
      return { logsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return {
      logsByOrderId: {},
      tableAvailable: true,
      errorMessage: `Gagal memuat riwayat verifikasi DP: ${error.message}`,
    };
  }

  const grouped: Record<string, OrderDpVerificationLogRow[]> = {};
  for (const row of (data ?? []) as OrderDpVerificationLogRow[]) {
    if (!grouped[row.order_id]) grouped[row.order_id] = [];
    grouped[row.order_id].push(row);
  }

  return { logsByOrderId: grouped, tableAvailable: true, errorMessage: null };
}

export interface AdminNotificationsQueryResult {
  notifications: AdminNotificationRow[];
  unreadCount: number;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchAdminNotifications(): Promise<AdminNotificationsQueryResult> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('admin_notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(30);

  if (error) {
    if (isMissingTableError(error)) {
      return { notifications: [], unreadCount: 0, tableAvailable: false, errorMessage: null };
    }
    return {
      notifications: [],
      unreadCount: 0,
      tableAvailable: true,
      errorMessage: `Gagal memuat pemberitahuan operasional: ${error.message}`,
    };
  }

  const list = (data ?? []) as AdminNotificationRow[];
  return {
    notifications: list,
    unreadCount: list.filter((n) => !n.is_read).length,
    tableAvailable: true,
    errorMessage: null,
  };
}

export async function markAdminNotificationRead(notificationId: string): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('admin_notifications')
    .update({ is_read: true })
    .eq('id', notificationId);

  if (error && !isMissingTableError(error)) {
    throw new Error(`Gagal menandai pemberitahuan dibaca: ${error.message}`);
  }
}

export async function markAllAdminNotificationsRead(): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('admin_notifications')
    .update({ is_read: true })
    .eq('is_read', false);

  if (error && !isMissingTableError(error)) {
    throw new Error(`Gagal menandai semua pemberitahuan dibaca: ${error.message}`);
  }
}

// ----------------------------------------------------------------------------
// Migration 014: Combined Driver + Admin Service-Area & Address Verification
// for Regular Orders (Jastip Custom flows remain completely untouched).
// ----------------------------------------------------------------------------

export type DriverAddressExceptionOutcome =
  | 'out_of_area'
  | 'address_not_found';

export type AdminRegularAreaReviewDecision =
  | 'approve_exception'
  | 'update_service_area'
  | 'reject';

export interface DriverGpsEvidenceInput {
  driverGpsLatitude?: number | null;
  driverGpsLongitude?: number | null;
  driverGpsAccuracyMeters?: number | null;
  driverGpsTimestampMs?: number | null;
}

export interface BackendAddressVerificationResult {
  order: OrderWithDetails;
  verification: {
    result: 'verified_in_area' | 'out_of_area' | 'needs_confirmation';
    outcome: string;
    routingOk?: boolean;
    matchedServiceAreaName?: string;
    routeDistanceKm?: number | null;
    message?: string;
  };
}

export async function verifyRegularOrderAddressViaBackend(
  input: {
    orderId: string;
    note?: string;
    reportedLatitude?: number | null;
    reportedLongitude?: number | null;
  } & DriverGpsEvidenceInput
): Promise<BackendAddressVerificationResult> {
  const client = requireSupabaseClient();
  // Explicitly send ONLY coordinates, note, and driver device GPS evidence.
  // Routing provider, distance, duration, role, and user ID are never sent or trusted from the browser.
  const { data, error } = await client.functions.invoke(
    'verify-regular-order-address',
    {
      body: {
        orderId: input.orderId,
        note: input.note?.trim() || undefined,
        reportedLatitude: input.reportedLatitude ?? null,
        reportedLongitude: input.reportedLongitude ?? null,
        driverGpsLatitude: input.driverGpsLatitude ?? null,
        driverGpsLongitude: input.driverGpsLongitude ?? null,
        driverGpsAccuracyMeters: input.driverGpsAccuracyMeters ?? null,
        driverGpsTimestampMs: input.driverGpsTimestampMs ?? null,
      },
    }
  );

  if (error) {
    const rawMsg =
      error instanceof Error ? error.message : 'Gagal menghubungi layanan verifikasi backend.';
    throw new Error(
      rawMsg.includes('Failed to send a request to the Edge Function') ||
        rawMsg.includes('FunctionsFetchError')
        ? 'Layanan backend verifikasi alamat (Edge Function verify-regular-order-address) belum aktif atau tidak dapat dijangkau.'
        : rawMsg
    );
  }

  const payload = data as {
    error?: string;
    verification?: BackendAddressVerificationResult['verification'];
  } | null;

  if (payload?.error) {
    throw new Error(payload.error);
  }

  const reloaded = await reloadOrderWithDetails(input.orderId);
  return {
    order: reloaded,
    verification: payload?.verification ?? {
      result:
        reloaded.address_verification_status === 'verified_in_area'
          ? 'verified_in_area'
          : reloaded.address_verification_status === 'out_of_area'
            ? 'out_of_area'
            : 'needs_confirmation',
      outcome: reloaded.address_verification_status ?? 'needs_buyer_confirmation',
      routingOk: reloaded.routing_status === 'calculated',
      routeDistanceKm:
        reloaded.route_distance_km !== null ? Number(reloaded.route_distance_km) : null,
      message: reloaded.address_verification_note ?? undefined,
    },
  };
}

export async function driverReportRegularAddressException(
  input: {
    orderId: string;
    outcome: DriverAddressExceptionOutcome;
    note: string;
    reportedLatitude?: number | null;
    reportedLongitude?: number | null;
  } & DriverGpsEvidenceInput
): Promise<OrderWithDetails> {
  if (!input.note.trim()) {
    throw new Error(
      'Catatan alasan wajib diisi saat melaporkan alamat di luar area atau tidak ditemukan.'
    );
  }
  const client = requireSupabaseClient();
  const capturedAtIso = safeTimestampToIso(input.driverGpsTimestampMs);

  const { error } = await client.rpc('driver_verify_regular_address', {
    p_order_id: input.orderId,
    p_outcome: input.outcome,
    p_note: input.note.trim(),
    p_reported_latitude: input.reportedLatitude ?? null,
    p_reported_longitude: input.reportedLongitude ?? null,
    p_driver_gps_latitude: input.driverGpsLatitude ?? null,
    p_driver_gps_longitude: input.driverGpsLongitude ?? null,
    p_driver_gps_accuracy_m: input.driverGpsAccuracyMeters ?? null,
    p_driver_gps_captured_at: capturedAtIso,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi laporan pengecualian alamat oleh driver belum aktif. Jalankan migration 014_atomic_regular_order_creation.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(error.message || 'Gagal menyimpan laporan pengecualian alamat.');
  }

  return reloadOrderWithDetails(input.orderId);
}

export async function buyerApproveRegularOrderPricing(
  orderId: string
): Promise<OrderWithDetails> {
  const client = requireSupabaseClient();
  const { error } = await client.rpc('buyer_approve_regular_order_pricing', {
    p_order_id: orderId,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi persetujuan harga & ongkir reguler belum aktif. Jalankan migration 014_atomic_regular_order_creation.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(
      error.message || 'Gagal menyetujui rincian harga dan ongkir final.'
    );
  }

  return reloadOrderWithDetails(orderId);
}

export async function reviewRegularOrderAreaAsAdmin(input: {
  orderId: string;
  decision: AdminRegularAreaReviewDecision;
  note: string;
  verifiedDistanceKm?: number | null;
  serviceAreaId?: string | null;
}): Promise<OrderWithDetails> {
  if (!input.note.trim()) {
    throw new Error('Catatan keputusan Admin wajib diisi untuk jejak audit.');
  }
  if (input.decision === 'update_service_area' && !input.serviceAreaId) {
    throw new Error('Pilih area layanan aktif terlebih dahulu.');
  }
  const client = requireSupabaseClient();
  const { error } = await client.rpc('review_regular_order_area_as_admin', {
    p_order_id: input.orderId,
    p_decision: input.decision,
    p_note: input.note.trim(),
    p_verified_distance_km: input.verifiedDistanceKm ?? null,
    p_service_area_id: input.serviceAreaId ?? null,
  });

  if (error) {
    if (isMissingFunctionError(error)) {
      throw new Error(
        'Fungsi tinjauan area layanan pesanan reguler belum aktif. Jalankan migration 014_atomic_regular_order_creation.sql di Supabase SQL Editor.'
      );
    }
    throw new Error(
      error.message || 'Gagal memproses tinjauan area layanan pesanan reguler.'
    );
  }

  return reloadOrderWithDetails(input.orderId);
}

export interface AddressVerificationLogsQueryResult {
  logsByOrderId: Record<string, OrderAddressVerificationLogRow[]>;
  tableAvailable: boolean;
  errorMessage: string | null;
}

export async function fetchOrderAddressVerificationLogs(
  orderIds: string[]
): Promise<AddressVerificationLogsQueryResult> {
  const client = requireSupabaseClient();
  if (orderIds.length === 0) {
    return { logsByOrderId: {}, tableAvailable: true, errorMessage: null };
  }

  const { data, error } = await client
    .from('order_address_verification_logs')
    .select('*')
    .in('order_id', orderIds)
    .order('created_at', { ascending: false });

  if (error) {
    if (isMissingTableError(error)) {
      return { logsByOrderId: {}, tableAvailable: false, errorMessage: null };
    }
    return {
      logsByOrderId: {},
      tableAvailable: true,
      errorMessage: `Gagal memuat riwayat verifikasi alamat: ${error.message}`,
    };
  }

  const grouped: Record<string, OrderAddressVerificationLogRow[]> = {};
  for (const row of (data ?? []) as OrderAddressVerificationLogRow[]) {
    if (!grouped[row.order_id]) grouped[row.order_id] = [];
    grouped[row.order_id].push(row);
  }

  return { logsByOrderId: grouped, tableAvailable: true, errorMessage: null };
}


