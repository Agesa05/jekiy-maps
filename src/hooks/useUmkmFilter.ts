import { useMemo } from 'react';
import { getOperatingStatus, type WibTimeParts } from '@/src/lib/schedule';
import type {
  BusinessLocation,
  LocationGroup,
  OperatingStatusResult,
  UmkmBusiness,
  UmkmCategory,
  UmkmWithLocation,
} from '@/src/types';

export interface EnrichedUmkm {
  business: UmkmBusiness;
  location: BusinessLocation;
  status: OperatingStatusResult;
  sharedCountAtLocation: number;
}

export interface UmkmFilterOptions {
  items: UmkmWithLocation[];
  searchQuery: string;
  selectedCategory: UmkmCategory | 'Semua';
  onlyOpen: boolean;
  wibTime: WibTimeParts;
}

export function useUmkmFilter(options: UmkmFilterOptions) {
  const { items, searchQuery, selectedCategory, onlyOpen, wibTime } = options;

  return useMemo(() => {
    const approved = items.filter(
      (entry) => entry.business.moderationStatus === 'approved'
    );

    const totalAtLocation = new Map<string, number>();
    for (const entry of approved) {
      totalAtLocation.set(
        entry.location.id,
        (totalAtLocation.get(entry.location.id) ?? 0) + 1
      );
    }

    const enriched: EnrichedUmkm[] = approved.map(({ business, location }) => ({
      business,
      location,
      status: getOperatingStatus(business.weeklySchedule, wibTime),
      sharedCountAtLocation: totalAtLocation.get(location.id) ?? 1,
    }));

    const normalizedQuery = searchQuery.trim().toLowerCase();

    const filtered = enriched.filter(({ business, location, status }) => {
      if (selectedCategory !== 'Semua' && business.category !== selectedCategory) {
        return false;
      }

      if (onlyOpen && status.state !== 'open') {
        return false;
      }

      if (normalizedQuery) {
        const nameMatch = business.name.toLowerCase().includes(normalizedQuery);
        const categoryMatch = business.category.toLowerCase().includes(normalizedQuery);
        const locationMatch =
          location.label.toLowerCase().includes(normalizedQuery) ||
          location.village.toLowerCase().includes(normalizedQuery) ||
          location.address.toLowerCase().includes(normalizedQuery);
        const menuMatch = business.menu.some(
          (item) =>
            item.name.toLowerCase().includes(normalizedQuery) ||
            item.description.toLowerCase().includes(normalizedQuery)
        );
        if (!nameMatch && !categoryMatch && !locationMatch && !menuMatch) {
          return false;
        }
      }

      return true;
    });

    const groupMap = new Map<string, { location: BusinessLocation; items: EnrichedUmkm[] }>();
    for (const entry of filtered) {
      const existing = groupMap.get(entry.location.id);
      if (existing) {
        existing.items.push(entry);
      } else {
        groupMap.set(entry.location.id, {
          location: entry.location,
          items: [entry],
        });
      }
    }

    const locationGroups: Array<LocationGroup & { items: EnrichedUmkm[] }> = Array.from(
      groupMap.values()
    ).map((group) => ({
      location: group.location,
      businesses: group.items.map((i) => i.business),
      items: group.items,
    }));

    return {
      allApprovedCount: enriched.length,
      filteredItems: filtered,
      locationGroups,
    };
  }, [items, searchQuery, selectedCategory, onlyOpen, wibTime]);
}
