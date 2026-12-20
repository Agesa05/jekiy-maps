import { LOCATION_BY_ID } from '@/src/data/locations';
import { getApprovedUmkmList, getUmkmBySlug } from '@/src/data/umkm';
import type { UmkmWithLocation } from '@/src/types';

/**
 * Separated Illustrative Demo Dataset
 * Used exclusively when Supabase environment variables are not configured in preview,
 * or when a visitor explicitly chooses to view illustrative examples.
 * Never mixed into live Supabase production queries.
 */
export function getDemoApprovedUmkmWithLocations(): UmkmWithLocation[] {
  const result: UmkmWithLocation[] = [];
  for (const business of getApprovedUmkmList()) {
    const location = LOCATION_BY_ID[business.locationId];
    if (!location) continue;
    result.push({ business, location });
  }
  return result;
}

export function getDemoUmkmWithLocationBySlug(slug: string): UmkmWithLocation | null {
  const business = getUmkmBySlug(slug);
  if (!business) return null;
  const location = LOCATION_BY_ID[business.locationId];
  if (!location) return null;
  return { business, location };
}
