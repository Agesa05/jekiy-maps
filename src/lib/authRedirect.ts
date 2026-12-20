import type { UserRole } from '@/src/types';

export const VALID_USER_ROLES: readonly UserRole[] = [
  'customer',
  'umkm_owner',
  'driver',
  'admin',
] as const;

export const ROLE_LABELS_ID: Record<UserRole, string> = {
  customer: 'Pelanggan',
  umkm_owner: 'Pemilik UMKM',
  driver: 'Mitra Driver',
  admin: 'Administrator',
};

export function normalizeUserRole(rawRole: unknown): UserRole | null {
  if (typeof rawRole !== 'string') return null;
  const cleaned = rawRole.trim().toLowerCase();
  if (VALID_USER_ROLES.includes(cleaned as UserRole)) {
    return cleaned as UserRole;
  }
  return null;
}

export function getDefaultRouteForRole(role: UserRole): string {
  switch (role) {
    case 'admin':
      return '/admin';
    case 'umkm_owner':
      return '/kelola-umkm';
    case 'driver':
      return '/driver';
    case 'customer':
      return '/pelanggan';
  }
}

export function getRoleLabel(role: UserRole | null | undefined): string {
  if (!role) return 'Tidak diketahui';
  return ROLE_LABELS_ID[role] ?? role;
}

/**
 * Ensures post-login redirect only sends a user to a route permitted for their role.
 */
export function resolvePostLoginRoute(
  role: UserRole,
  requestedFrom?: string | null
): string {
  if (!requestedFrom || !requestedFrom.startsWith('/') || requestedFrom.startsWith('//')) {
    return getDefaultRouteForRole(role);
  }

  if (requestedFrom === '/masuk' || requestedFrom === '/daftar') {
    return getDefaultRouteForRole(role);
  }

  if (requestedFrom.startsWith('/admin') && role !== 'admin') {
    return getDefaultRouteForRole(role);
  }

  if (
    requestedFrom.startsWith('/kelola-umkm') &&
    role !== 'umkm_owner' &&
    role !== 'admin'
  ) {
    return getDefaultRouteForRole(role);
  }

  if (
    requestedFrom.startsWith('/driver') &&
    role !== 'driver' &&
    role !== 'admin'
  ) {
    return getDefaultRouteForRole(role);
  }

  return requestedFrom;
}
