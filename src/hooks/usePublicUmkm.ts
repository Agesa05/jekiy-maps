import { useCallback, useEffect, useState } from 'react';
import { getDemoApprovedUmkmWithLocations, getDemoUmkmWithLocationBySlug } from '@/src/data/demo/kotagajahDemo';
import { isSupabaseConfigured } from '@/src/lib/supabase';
import { fetchPublicApprovedUmkm, fetchPublicUmkmBySlug } from '@/src/services/umkmService';
import type { UmkmWithLocation } from '@/src/types';

export type DataSourceMode = 'supabase' | 'demo';

export function usePublicUmkm() {
  const [items, setItems] = useState<UmkmWithLocation[]>(() =>
    isSupabaseConfigured ? [] : getDemoApprovedUmkmWithLocations()
  );
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [error, setError] = useState<string | null>(null);
  const [useDemoOverride, setUseDemoOverride] = useState<boolean>(false);

  const loadFromSupabase = useCallback(async () => {
    if (!isSupabaseConfigured) {
      setItems(getDemoApprovedUmkmWithLocations());
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const liveRows = await fetchPublicApprovedUmkm();
      setItems(liveRows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data UMKM.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFromSupabase();
  }, [loadFromSupabase]);

  const effectiveSource: DataSourceMode =
    !isSupabaseConfigured || useDemoOverride ? 'demo' : 'supabase';

  const effectiveItems =
    effectiveSource === 'demo' ? getDemoApprovedUmkmWithLocations() : items;

  return {
    items: effectiveItems,
    loading: effectiveSource === 'demo' ? false : loading,
    error: effectiveSource === 'demo' ? null : error,
    source: effectiveSource,
    isSupabaseConfigured,
    useDemoOverride,
    setUseDemoOverride,
    reload: loadFromSupabase,
  };
}

export function usePublicUmkmDetail(slug: string | undefined) {
  const [item, setItem] = useState<UmkmWithLocation | null>(null);
  const [coLocated, setCoLocated] = useState<UmkmWithLocation[]>([]);
  const [loading, setLoading] = useState<boolean>(Boolean(slug));
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState<DataSourceMode>(
    isSupabaseConfigured ? 'supabase' : 'demo'
  );

  const loadDetail = useCallback(async () => {
    if (!slug) {
      setItem(null);
      setCoLocated([]);
      setLoading(false);
      return;
    }

    if (!isSupabaseConfigured) {
      const demoItem = getDemoUmkmWithLocationBySlug(slug);
      setItem(demoItem);
      if (demoItem) {
        const others = getDemoApprovedUmkmWithLocations().filter(
          (entry) =>
            entry.location.id === demoItem.location.id &&
            entry.business.id !== demoItem.business.id
        );
        setCoLocated(others);
      } else {
        setCoLocated([]);
      }
      setSource('demo');
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const liveItem = await fetchPublicUmkmBySlug(slug);
      if (liveItem) {
        const allApproved = await fetchPublicApprovedUmkm();
        setItem(liveItem);
        setCoLocated(
          allApproved.filter(
            (entry) =>
              entry.location.id === liveItem.location.id &&
              entry.business.id !== liveItem.business.id
          )
        );
        setSource('supabase');
      } else {
        // Fallback check on separated demo dataset if slug belongs to illustrative demo preview
        const demoItem = getDemoUmkmWithLocationBySlug(slug);
        if (demoItem) {
          setItem(demoItem);
          setCoLocated(
            getDemoApprovedUmkmWithLocations().filter(
              (entry) =>
                entry.location.id === demoItem.location.id &&
                entry.business.id !== demoItem.business.id
            )
          );
          setSource('demo');
        } else {
          setItem(null);
          setCoLocated([]);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat detail UMKM.');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  return {
    item,
    coLocated,
    loading,
    error,
    source,
    reload: loadDetail,
  };
}
