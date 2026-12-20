import { requireSupabaseClient } from '@/src/lib/supabase';
import type {
  ModerationStatus,
  ProfileRow,
  UmkmJoinedRow,
  UserRole,
} from '@/src/types';

export interface AdminSummaryMetrics {
  totalUmkm: number;
  approvedUmkm: number;
  pendingUmkm: number;
  rejectedUmkm: number;
  totalCustomers: number;
  totalOwners: number;
  totalDrivers: number;
  totalAdmins: number;
  totalOrders: number | null;
  ordersTableAvailable: boolean;
}

export interface AdminDashboardSnapshot {
  umkmList: UmkmJoinedRow[];
  profiles: ProfileRow[];
  metrics: AdminSummaryMetrics;
  profilesError: string | null;
  umkmError: string | null;
}

export async function fetchAllUmkmForModeration(): Promise<UmkmJoinedRow[]> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('umkm')
    .select(
      `
      id,
      owner_id,
      location_id,
      category_id,
      business_name,
      slug,
      short_description,
      description,
      phone,
      whatsapp_number,
      image_url,
      featured,
      status,
      created_at,
      updated_at,
      location:locations (
        id,
        name,
        address,
        village,
        district,
        landmark_note,
        latitude,
        longitude,
        created_at
      ),
      category:categories (
        id,
        name,
        slug,
        icon,
        created_at
      ),
      business_hours (
        id,
        umkm_id,
        day_of_week,
        opening_time,
        closing_time,
        is_closed
      ),
      menus (
        id,
        umkm_id,
        name,
        description,
        price,
        image_url,
        is_available,
        is_recommended,
        created_at
      )
      `
    )
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`Gagal memuat data UMKM: ${error.message}`);
  }
  return (data ?? []) as unknown as UmkmJoinedRow[];
}

export async function fetchAllProfilesForAdmin(): Promise<ProfileRow[]> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('profiles')
    .select('id, full_name, phone, avatar_url, role, created_at')
    .order('created_at', { ascending: false });

  if (error) {
    throw new Error(`Gagal memuat daftar pengguna: ${error.message}`);
  }

  return (data ?? []).map((row) => ({
    ...(row as ProfileRow),
    role: (typeof row.role === 'string'
      ? row.role.trim().toLowerCase()
      : 'customer') as UserRole,
  }));
}

async function fetchOrdersCountIfAvailable(): Promise<{
  totalOrders: number | null;
  ordersTableAvailable: boolean;
}> {
  const client = requireSupabaseClient();
  const { count, error } = await client
    .from('orders')
    .select('id', { count: 'exact', head: true });

  if (error) {
    // Stage 2 does not yet create public.orders — handle gracefully without failing dashboard
    return {
      totalOrders: null,
      ordersTableAvailable: false,
    };
  }

  return {
    totalOrders: count ?? 0,
    ordersTableAvailable: true,
  };
}

export async function fetchAdminDashboardSnapshot(): Promise<AdminDashboardSnapshot> {
  const [umkmResult, profilesResult, ordersResult] = await Promise.allSettled([
    fetchAllUmkmForModeration(),
    fetchAllProfilesForAdmin(),
    fetchOrdersCountIfAvailable(),
  ]);

  const umkmList = umkmResult.status === 'fulfilled' ? umkmResult.value : [];
  const umkmError =
    umkmResult.status === 'rejected'
      ? umkmResult.reason instanceof Error
        ? umkmResult.reason.message
        : 'Gagal memuat data UMKM.'
      : null;

  const profiles = profilesResult.status === 'fulfilled' ? profilesResult.value : [];
  const profilesError =
    profilesResult.status === 'rejected'
      ? profilesResult.reason instanceof Error
        ? profilesResult.reason.message
        : 'Gagal memuat data pengguna.'
      : null;

  const ordersMeta =
    ordersResult.status === 'fulfilled'
      ? ordersResult.value
      : { totalOrders: null, ordersTableAvailable: false };

  const metrics: AdminSummaryMetrics = {
    totalUmkm: umkmList.length,
    approvedUmkm: umkmList.filter((u) => u.status === 'approved').length,
    pendingUmkm: umkmList.filter((u) => u.status === 'pending').length,
    rejectedUmkm: umkmList.filter((u) => u.status === 'rejected').length,
    totalCustomers: profiles.filter((p) => p.role === 'customer').length,
    totalOwners: profiles.filter((p) => p.role === 'umkm_owner').length,
    totalDrivers: profiles.filter((p) => p.role === 'driver').length,
    totalAdmins: profiles.filter((p) => p.role === 'admin').length,
    totalOrders: ordersMeta.totalOrders,
    ordersTableAvailable: ordersMeta.ordersTableAvailable,
  };

  return {
    umkmList,
    profiles,
    metrics,
    umkmError,
    profilesError,
  };
}

export async function updateUmkmModerationStatus(
  umkmId: string,
  status: ModerationStatus,
  featured?: boolean
): Promise<void> {
  const client = requireSupabaseClient();
  const { error } = await client
    .from('umkm')
    .update({
      status,
      ...(featured !== undefined ? { featured } : {}),
    })
    .eq('id', umkmId);

  if (error) {
    throw new Error(`Gagal memperbarui status moderasi: ${error.message}`);
  }
}

export async function updateUserRoleAsAdmin(
  targetUserId: string,
  newRole: UserRole
): Promise<void> {
  const validRoles: UserRole[] = ['customer', 'umkm_owner', 'driver', 'admin'];
  if (!validRoles.includes(newRole)) {
    throw new Error('Peran yang dipilih tidak valid.');
  }

  const client = requireSupabaseClient();
  const { error } = await client
    .from('profiles')
    .update({ role: newRole })
    .eq('id', targetUserId);

  if (error) {
    throw new Error(`Gagal memperbarui peran pengguna: ${error.message}`);
  }
}
