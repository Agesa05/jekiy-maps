import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertCircle,
  Crosshair,
  Loader2,
  LocateFixed,
  MapPin,
  Search,
  Store,
  X,
} from 'lucide-react';
import {
  createCustomPickupMarkerIcon,
  createJastipUmkmMarkerIcon,
  createPickerMarkerIcon,
  ensureLeafletAssetsConfigured,
} from '@/src/lib/leaflet';
import { getOperatingStatus, getWibTimeParts } from '@/src/lib/schedule';
import {
  PICKER_KOTAGAJAH_CENTER,
  PICKER_KOTAGAJAH_ZOOM,
  searchPlacesInKotagajah,
  type PlaceSearchResult,
} from '@/src/services/geocodingService';
import type { LocationRow, ServiceAreaRow, UmkmWithLocation } from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';

export interface PickedCoordinatesPayload {
  latitude: number;
  longitude: number;
  source: 'map_click' | 'marker_drag' | 'search' | 'geolocation';
  prefetchedAddress?: string;
  prefetchedVillage?: string;
}

interface LocationPickerMapProps {
  latitude: number | null;
  longitude: number | null;
  existingLocations: LocationRow[];
  isReverseGeocoding: boolean;
  reverseGeocodeError: string | null;
  onPickCoordinates: (payload: PickedCoordinatesPayload) => void;
  onSelectExistingLocation: (location: LocationRow) => void;
  instructionText?: string;
  searchPlaceholder?: string;
  defaultCenter?: [number, number];
  defaultZoom?: number;
  serviceAreas?: ServiceAreaRow[];
  /** Registered active UMKM items to display as selectable markers */
  umkmItems?: UmkmWithLocation[];
  selectedUmkmId?: string | null;
  onSelectUmkm?: (item: UmkmWithLocation) => void;
  umkmLoading?: boolean;
  umkmError?: string | null;
  onRetryUmkmLoad?: () => void;
  /** Visual variant for the user-selected coordinate pin */
  customMarkerVariant?: 'default' | 'custom_pickup';
  /** Show legend distinguishing registered UMKM markers from the custom chosen pin */
  showUmkmLegend?: boolean;
  /** Custom height class override for responsive sizing */
  heightClassName?: string;
}

interface UmkmCoordGroup {
  key: string;
  latitude: number;
  longitude: number;
  locationLabel: string;
  address: string;
  items: UmkmWithLocation[];
}

function isValidLatLng(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function groupUmkmByCoordinates(items: UmkmWithLocation[]): UmkmCoordGroup[] {
  const groups = new Map<string, UmkmCoordGroup>();

  for (const item of items) {
    const lat = Number(item.location?.latitude);
    const lng = Number(item.location?.longitude);
    if (!isValidLatLng(lat, lng)) continue;

    // Group by rounded coordinate (~1.1 m precision) so co-located UMKM never overlap
    const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
    } else {
      groups.set(key, {
        key,
        latitude: lat,
        longitude: lng,
        locationLabel: item.location.label || item.business.name,
        address: item.location.address || '',
        items: [item],
      });
    }
  }

  return Array.from(groups.values());
}

function buildExistingLocationPopup(
  loc: LocationRow,
  onUse: (location: LocationRow) => void
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'p-3 text-[#26352C] bg-white space-y-1.5';

  const badge = document.createElement('p');
  badge.className = 'text-[10px] font-bold uppercase tracking-wide text-[#5B8C68]';
  badge.textContent = 'Titik Lokasi Tersedia';
  wrap.appendChild(badge);

  const title = document.createElement('p');
  title.className = 'text-xs font-bold text-[#26352C]';
  title.textContent = loc.name;
  wrap.appendChild(title);

  const addr = document.createElement('p');
  addr.className = 'text-[11px] text-[#788278] leading-snug';
  addr.textContent = loc.address;
  wrap.appendChild(addr);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    'mt-1 w-full rounded-lg bg-[#245C43] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1D4B36] cursor-pointer';
  btn.textContent = 'Gunakan Lokasi Ini';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onUse(loc);
  });
  wrap.appendChild(btn);

  return wrap;
}

function buildUmkmGroupPopup(
  group: UmkmCoordGroup,
  selectedUmkmId: string | null | undefined,
  onSelect: (item: UmkmWithLocation) => void
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'p-3 text-[#26352C] bg-white space-y-2';
  const wibTime = getWibTimeParts();

  if (group.items.length > 1) {
    const header = document.createElement('div');
    header.className = 'border-b border-[#DCE5DC] pb-2';

    const title = document.createElement('p');
    title.className = 'text-xs font-bold text-[#245C43]';
    title.textContent = `${group.items.length} UMKM di Lokasi Ini`;
    header.appendChild(title);

    if (group.address || group.locationLabel) {
      const locText = document.createElement('p');
      locText.className = 'mt-0.5 text-[11px] text-[#788278] leading-snug';
      locText.textContent = group.address || group.locationLabel;
      header.appendChild(locText);
    }

    const hint = document.createElement('p');
    hint.className = 'mt-1 text-[10px] text-[#5B8C68] font-medium';
    hint.textContent = 'Pilih salah satu UMKM sebagai titik pembelian:';
    header.appendChild(hint);

    wrap.appendChild(header);

    const list = document.createElement('div');
    list.className = 'max-h-56 space-y-2 overflow-y-auto pr-0.5';

    for (const item of group.items) {
      const op = getOperatingStatus(item.business.weeklySchedule, wibTime);
      const isSelected = selectedUmkmId === item.business.id;

      const card = document.createElement('div');
      card.className = isSelected
        ? 'rounded-lg border border-[#245C43] bg-[#E8F0E8]/70 p-2.5 space-y-1'
        : 'rounded-lg border border-[#DCE5DC] bg-[#F8F5EC] p-2.5 space-y-1';

      const nameEl = document.createElement('p');
      nameEl.className = 'text-xs font-bold text-[#26352C] leading-snug';
      nameEl.textContent = item.business.name;
      card.appendChild(nameEl);

      if (item.business.category) {
        const catEl = document.createElement('p');
        catEl.className = 'text-[10px] font-semibold text-[#5B8C68]';
        catEl.textContent = item.business.category;
        card.appendChild(catEl);
      }

      if (item.location.address) {
        const addrEl = document.createElement('p');
        addrEl.className = 'text-[10px] text-[#788278] leading-snug';
        addrEl.textContent = item.location.address;
        card.appendChild(addrEl);
      }

      const hoursRow = document.createElement('p');
      hoursRow.className =
        op.state === 'open'
          ? 'text-[10px] font-semibold text-[#245C43]'
          : op.state === 'not_yet_open'
            ? 'text-[10px] font-semibold text-[#8F5B00]'
            : 'text-[10px] text-[#788278]';
      hoursRow.textContent = `${op.label}${op.todayHours ? ` · ${op.todayHours}` : ''}`;
      card.appendChild(hoursRow);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'mt-1 w-full rounded-lg bg-[#245C43] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1D4B36] transition-colors cursor-pointer';
      btn.textContent = isSelected ? 'UMKM Terpilih' : 'Jadikan Lokasi Jastip';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onSelect(item);
      });
      card.appendChild(btn);

      list.appendChild(card);
    }

    wrap.appendChild(list);
    return wrap;
  }

  const single = group.items[0];
  if (!single) return wrap;

  const op = getOperatingStatus(single.business.weeklySchedule, wibTime);
  const isSelected = selectedUmkmId === single.business.id;

  const badge = document.createElement('p');
  badge.className = 'text-[10px] font-bold uppercase tracking-wide text-[#5B8C68]';
  badge.textContent = single.business.category
    ? `UMKM Terdaftar · ${single.business.category}`
    : 'UMKM Terdaftar';
  wrap.appendChild(badge);

  const nameEl = document.createElement('p');
  nameEl.className = 'text-sm font-bold text-[#26352C] leading-snug';
  nameEl.textContent = single.business.name;
  wrap.appendChild(nameEl);

  const hoursEl = document.createElement('p');
  hoursEl.className =
    op.state === 'open'
      ? 'text-[11px] font-semibold text-[#245C43]'
      : op.state === 'not_yet_open'
        ? 'text-[11px] font-semibold text-[#8F5B00]'
        : 'text-[11px] font-medium text-[#788278]';
  hoursEl.textContent = `${op.label}${op.todayHours ? ` · ${op.todayHours}` : ''}`;
  wrap.appendChild(hoursEl);

  if (single.location.address) {
    const addrEl = document.createElement('p');
    addrEl.className = 'text-[11px] text-[#788278] leading-snug';
    addrEl.textContent = single.location.address;
    wrap.appendChild(addrEl);
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className =
    'mt-1 w-full rounded-lg bg-[#245C43] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1D4B36] transition-colors cursor-pointer';
  btn.textContent = isSelected ? 'UMKM Terpilih' : 'Jadikan Lokasi Jastip';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onSelect(single);
  });
  wrap.appendChild(btn);

  return wrap;
}

export function LocationPickerMap({
  latitude,
  longitude,
  existingLocations,
  isReverseGeocoding,
  reverseGeocodeError,
  onPickCoordinates,
  onSelectExistingLocation,
  instructionText = 'Klik peta untuk menentukan lokasi jualan Anda',
  searchPlaceholder = 'Cari nama jalan, pasar, atau kelurahan/desa...',
  defaultCenter = PICKER_KOTAGAJAH_CENTER,
  defaultZoom = PICKER_KOTAGAJAH_ZOOM,
  serviceAreas = [],
  umkmItems,
  selectedUmkmId = null,
  onSelectUmkm,
  umkmLoading = false,
  umkmError = null,
  onRetryUmkmLoad,
  customMarkerVariant = 'default',
  showUmkmLegend = false,
  heightClassName,
}: LocationPickerMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pickerMarkerRef = useRef<L.Marker | null>(null);
  const existingLayerRef = useRef<L.LayerGroup | null>(null);
  const umkmLayerRef = useRef<L.LayerGroup | null>(null);
  const serviceAreaLayerRef = useRef<L.LayerGroup | null>(null);
  const selectedUmkmMarkerRef = useRef<L.Marker | null>(null);
  const hasFittedUmkmRef = useRef(false);

  const onPickRef = useRef(onPickCoordinates);
  const onSelectExistingRef = useRef(onSelectExistingLocation);
  const onSelectUmkmRef = useRef(onSelectUmkm);
  const searchAbortRef = useRef<AbortController | null>(null);

  const [tileError, setTileError] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<PlaceSearchResult[]>([]);
  const [locatingDevice, setLocatingDevice] = useState(false);
  const [deviceGeoError, setDeviceGeoError] = useState<string | null>(null);

  const hasUmkmLayer = Array.isArray(umkmItems);
  const umkmGroups = useMemo(
    () => (umkmItems ? groupUmkmByCoordinates(umkmItems) : []),
    [umkmItems]
  );
  const validUmkmCount = useMemo(
    () => umkmGroups.reduce((sum, g) => sum + g.items.length, 0),
    [umkmGroups]
  );

  useEffect(() => {
    onPickRef.current = onPickCoordinates;
  }, [onPickCoordinates]);

  useEffect(() => {
    onSelectExistingRef.current = onSelectExistingLocation;
  }, [onSelectExistingLocation]);

  useEffect(() => {
    onSelectUmkmRef.current = onSelectUmkm;
  }, [onSelectUmkm]);

  // Initialize Leaflet map centered on active area or fallback center
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    ensureLeafletAssetsConfigured();

    const initialCenter: [number, number] =
      latitude !== null && longitude !== null
        ? [latitude, longitude]
        : defaultCenter;

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: latitude !== null && longitude !== null ? 16 : defaultZoom,
      scrollWheelZoom: true,
      zoomControl: true,
    });

    const tileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    });

    let tileErrors = 0;
    tileLayer.on('tileerror', () => {
      tileErrors += 1;
      if (tileErrors >= 3) {
        setTileError(true);
      }
    });
    tileLayer.on('tileload', () => {
      setTileError(false);
    });
    tileLayer.addTo(map);

    const serviceAreaLayer = L.layerGroup().addTo(map);
    serviceAreaLayerRef.current = serviceAreaLayer;

    const existingLayer = L.layerGroup().addTo(map);
    existingLayerRef.current = existingLayer;

    const umkmLayer = L.layerGroup().addTo(map);
    umkmLayerRef.current = umkmLayer;

    map.on('click', (event: L.LeafletMouseEvent) => {
      setDeviceGeoError(null);
      setSearchResults([]);
      onPickRef.current({
        latitude: Number(event.latlng.lat.toFixed(6)),
        longitude: Number(event.latlng.lng.toFixed(6)),
        source: 'map_click',
      });
    });

    mapRef.current = map;

    // Ensure proper sizing inside expandable panel on mobile & desktop
    const invalidateTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 150);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize();
          })
        : null;
    resizeObserver?.observe(containerRef.current);

    return () => {
      window.clearTimeout(invalidateTimer);
      resizeObserver?.disconnect();
      searchAbortRef.current?.abort();
      map.remove();
      mapRef.current = null;
      pickerMarkerRef.current = null;
      existingLayerRef.current = null;
      umkmLayerRef.current = null;
      serviceAreaLayerRef.current = null;
    };
    // Intentionally run once on mount; marker syncing handled in dedicated effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync draggable custom picker marker with selected coordinates
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (latitude === null || longitude === null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      if (pickerMarkerRef.current) {
        pickerMarkerRef.current.remove();
        pickerMarkerRef.current = null;
      }
      return;
    }

    const latLng: [number, number] = [latitude, longitude];
    const desiredIcon =
      customMarkerVariant === 'custom_pickup'
        ? createCustomPickupMarkerIcon()
        : createPickerMarkerIcon();

    if (!pickerMarkerRef.current) {
      const marker = L.marker(latLng, {
        draggable: true,
        icon: desiredIcon,
        zIndexOffset: 1000,
      }).addTo(map);

      marker.bindTooltip(
        customMarkerVariant === 'custom_pickup'
          ? 'Lokasi Jastip pilihan Anda (geser untuk menyesuaikan)'
          : 'Geser pin untuk menyesuaikan titik',
        {
          direction: 'top',
          offset: [0, -44],
        }
      );

      marker.on('click', () => {
        if (selectedUmkmMarkerRef.current) {
          selectedUmkmMarkerRef.current.openPopup();
        }
      });

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        setDeviceGeoError(null);
        onPickRef.current({
          latitude: Number(pos.lat.toFixed(6)),
          longitude: Number(pos.lng.toFixed(6)),
          source: 'marker_drag',
        });
      });

      pickerMarkerRef.current = marker;
    } else {
      pickerMarkerRef.current.setIcon(desiredIcon);
      const current = pickerMarkerRef.current.getLatLng();
      if (
        Math.abs(current.lat - latitude) > 1e-7 ||
        Math.abs(current.lng - longitude) > 1e-7
      ) {
        pickerMarkerRef.current.setLatLng(latLng);
      }
    }
  }, [latitude, longitude, customMarkerVariant]);

  // Render existing shared locations from public.locations so owners can spot and reuse them
  useEffect(() => {
    const layer = existingLayerRef.current;
    if (!layer) return;

    layer.clearLayers();

    for (const loc of existingLocations) {
      if (!Number.isFinite(loc.latitude) || !Number.isFinite(loc.longitude)) continue;

      const circle = L.circleMarker([loc.latitude, loc.longitude], {
        radius: 7,
        color: '#245C43',
        weight: 2,
        fillColor: '#E8F0E8',
        fillOpacity: 0.92,
      });

      circle.bindTooltip(loc.name, { direction: 'top', offset: [0, -6] });
      circle.bindPopup(() =>
        buildExistingLocationPopup(loc, (selected) => {
          onSelectExistingRef.current(selected);
        })
      );

      circle.addTo(layer);
    }
  }, [existingLocations]);

  // Render registered active UMKM markers grouped by coordinate so overlapping markers are all selectable
  useEffect(() => {
    const map = mapRef.current;
    const layer = umkmLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    selectedUmkmMarkerRef.current = null;
    if (!hasUmkmLayer || umkmGroups.length === 0) return;

    const wibTime = getWibTimeParts();

    for (const group of umkmGroups) {
      const hasOpenBusiness = group.items.some(
        (entry) => getOperatingStatus(entry.business.weeklySchedule, wibTime).state === 'open'
      );
      const isSelected = Boolean(
        selectedUmkmId && group.items.some((entry) => entry.business.id === selectedUmkmId)
      );

      const marker = L.marker([group.latitude, group.longitude], {
        icon: createJastipUmkmMarkerIcon({
          count: group.items.length,
          hasOpenBusiness,
          isSelected,
        }),
        zIndexOffset: isSelected ? 600 : group.items.length > 1 ? 400 : 200,
        title:
          group.items.length > 1
            ? `${group.items.length} UMKM di ${group.locationLabel}`
            : group.items[0]?.business.name ?? group.locationLabel,
      });

      marker.bindTooltip(
        group.items.length > 1
          ? `${group.items.length} UMKM di lokasi ini`
          : group.items[0]?.business.name ?? group.locationLabel,
        { direction: 'top', offset: [0, -18] }
      );

      marker.bindPopup(
        () =>
          buildUmkmGroupPopup(group, selectedUmkmId, (picked) => {
            map.closePopup();
            onSelectUmkmRef.current?.(picked);
            map.flyTo([picked.location.latitude, picked.location.longitude], Math.max(map.getZoom(), 16), {
              duration: 0.45,
            });
          }),
        { maxWidth: 280 }
      );

      marker.addTo(layer);
      if (isSelected) {
        selectedUmkmMarkerRef.current = marker;
      }
    }

    // Fit map view once to show all registered UMKM when no custom point is picked yet
    if (!hasFittedUmkmRef.current && latitude === null && longitude === null) {
      hasFittedUmkmRef.current = true;
      const bounds = L.latLngBounds(umkmGroups.map((g) => [g.latitude, g.longitude] as [number, number]));
      if (bounds.isValid()) {
        map.fitBounds(bounds, {
          padding: [40, 40],
          maxZoom: 15,
          animate: false,
        });
      }
    }
  }, [hasUmkmLayer, umkmGroups, selectedUmkmId, latitude, longitude]);

  // Render configurable active service area boundaries as subtle green circles
  useEffect(() => {
    const layer = serviceAreaLayerRef.current;
    if (!layer) return;

    layer.clearLayers();
    for (const area of serviceAreas) {
      if (
        !area.is_active ||
        !Number.isFinite(area.center_latitude) ||
        !Number.isFinite(area.center_longitude) ||
        !Number.isFinite(Number(area.radius_km)) ||
        Number(area.radius_km) <= 0
      ) {
        continue;
      }

      const circle = L.circle([area.center_latitude, area.center_longitude], {
        radius: Number(area.radius_km) * 1000,
        color: '#245C43',
        weight: 1.5,
        dashArray: '6, 6',
        fillColor: '#5B8C68',
        fillOpacity: 0.08,
        interactive: false,
      });
      circle.addTo(layer);
    }
  }, [serviceAreas]);

  const handleRecenterKotagajah = () => {
    setDeviceGeoError(null);
    if (umkmGroups.length > 0 && mapRef.current) {
      const bounds = L.latLngBounds(umkmGroups.map((g) => [g.latitude, g.longitude] as [number, number]));
      if (bounds.isValid()) {
        mapRef.current.fitBounds(bounds, {
          padding: [40, 40],
          maxZoom: 15,
          animate: true,
        });
        return;
      }
    }
    mapRef.current?.flyTo(defaultCenter, defaultZoom, {
      duration: 0.6,
    });
  };

  const handleUseDeviceLocation = () => {
    setDeviceGeoError(null);
    setSearchError(null);

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setDeviceGeoError(
        'Browser Anda tidak mendukung deteksi lokasi perangkat. Silakan klik titik langsung di peta.'
      );
      return;
    }

    setLocatingDevice(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocatingDevice(false);
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        mapRef.current?.flyTo([lat, lng], 17, { duration: 0.6 });
        onPickCoordinates({
          latitude: lat,
          longitude: lng,
          source: 'geolocation',
        });
      },
      (err) => {
        setLocatingDevice(false);
        if (err.code === err.PERMISSION_DENIED) {
          setDeviceGeoError(
            'Izin lokasi perangkat ditolak. Aktifkan izin lokasi di browser atau klik langsung pada peta.'
          );
        } else if (err.code === err.TIMEOUT) {
          setDeviceGeoError(
            'Waktu pencarian lokasi perangkat habis. Coba lagi atau pilih titik di peta.'
          );
        } else {
          setDeviceGeoError(
            'Lokasi perangkat tidak tersedia saat ini. Silakan klik titik langsung pada peta.'
          );
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 30000,
      }
    );
  };

  const runPlaceSearch = async () => {
    const trimmed = searchQuery.trim();
    setSearchError(null);
    setDeviceGeoError(null);

    if (trimmed.length < 3) {
      setSearchError('Masukkan minimal 3 karakter untuk mencari alamat atau tempat.');
      setSearchResults([]);
      return;
    }

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;

    setSearching(true);
    try {
      const results = await searchPlacesInKotagajah(trimmed, controller.signal);
      if (controller.signal.aborted) return;
      setSearchResults(results);
      if (results.length === 0) {
        setSearchError(
          'Tempat tidak ditemukan. Coba kata kunci lebih umum atau klik langsung pada peta.'
        );
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setSearchResults([]);
      setSearchError(
        err instanceof Error
          ? err.message
          : 'Gagal mencari alamat. Silakan pilih titik langsung di peta.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setSearching(false);
      }
    }
  };

  const handleSelectSearchResult = (item: PlaceSearchResult) => {
    const lat = Number(item.latitude.toFixed(6));
    const lng = Number(item.longitude.toFixed(6));
    setSearchResults([]);
    setSearchError(null);
    setSearchQuery(item.title);
    mapRef.current?.flyTo([lat, lng], 17, { duration: 0.6 });
    onPickCoordinates({
      latitude: lat,
      longitude: lng,
      source: 'search',
      prefetchedAddress: item.subtitle || item.displayName,
      prefetchedVillage: item.village,
    });
  };

  const mapHeightClass =
    heightClassName ?? (hasUmkmLayer ? 'h-[320px] sm:h-[400px] lg:h-[440px]' : 'h-[300px] sm:h-[360px]');

  return (
    <div className="space-y-3">
      {/* Visual instruction */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/75 px-3.5 py-2.5 text-xs text-[#245C43]">
        <div className="flex items-center gap-2 font-semibold">
          <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{instructionText}</span>
        </div>
        <div className="flex items-center gap-2">
          {hasUmkmLayer && !umkmLoading && !umkmError && (
            <span className="inline-flex items-center gap-1 rounded-md bg-white/90 px-2 py-0.5 text-[11px] font-semibold text-[#245C43] tabular-nums">
              <Store className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{validUmkmCount} UMKM</span>
            </span>
          )}
          {isReverseGeocoding && (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#245C43]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>Mencari alamat...</span>
            </span>
          )}
        </div>
      </div>

      {/* Explicit Nominatim search (button/Enter only, respects rate limit) */}
      <div className="space-y-2">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#788278]"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (searchError) setSearchError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void runPlaceSearch();
                }
              }}
              placeholder={searchPlaceholder}
              aria-label="Cari alamat atau nama tempat di peta"
              className="h-10 pl-9 pr-8 text-xs sm:text-sm"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResults([]);
                  setSearchError(null);
                }}
                aria-label="Hapus pencarian"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#788278] hover:text-[#26352C] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void runPlaceSearch()}
            disabled={searching}
            className="h-10 shrink-0 px-3.5"
          >
            {searching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Cari</span>
          </Button>
        </div>

        {searchError && (
          <p className="text-[11px] text-amber-800">{searchError}</p>
        )}

        {searchResults.length > 0 && (
          <ul
            role="listbox"
            aria-label="Hasil pencarian lokasi"
            className="max-h-44 overflow-y-auto rounded-xl border border-[#DCE5DC] bg-white shadow-sm divide-y divide-[#DCE5DC]/70"
          >
            {searchResults.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => handleSelectSearchResult(item)}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-[#E8F0E8]/60 transition-colors cursor-pointer"
                >
                  <p className="text-xs font-semibold text-[#26352C]">{item.title}</p>
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-[#788278]">
                    {item.subtitle}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Action toolbar */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleUseDeviceLocation}
          disabled={locatingDevice}
          className="h-9 text-xs bg-white"
        >
          {locatingDevice ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#245C43]" aria-hidden="true" />
          ) : (
            <Crosshair className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
          )}
          <span>{locatingDevice ? 'Mendeteksi Lokasi...' : 'Gunakan Lokasi Ini'}</span>
        </Button>

        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleRecenterKotagajah}
          className="h-9 text-xs bg-white"
        >
          <LocateFixed className="h-3.5 w-3.5 text-[#5B8C68]" aria-hidden="true" />
          <span>{hasUmkmLayer && umkmGroups.length > 0 ? 'Lihat Semua UMKM' : 'Pusat Area'}</span>
        </Button>
      </div>

      {deviceGeoError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{deviceGeoError}</span>
        </div>
      )}

      {umkmError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900"
        >
          <span className="flex items-center gap-1.5">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Daftar UMKM terdaftar gagal dimuat: {umkmError}</span>
          </span>
          {onRetryUmkmLoad && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onRetryUmkmLoad}
              className="h-7 bg-white px-2.5 text-[11px]"
            >
              Coba Lagi
            </Button>
          )}
        </div>
      )}

      {/* Map canvas */}
      <div className="relative overflow-hidden rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] shadow-inner">
        <div
          ref={containerRef}
          className={`jekiy-leaflet-container w-full ${mapHeightClass}`}
          aria-label="Peta interaktif pemilihan titik lokasi di Area Layanan JEKIY"
        />

        {tileError && (
          <div className="absolute left-3 right-3 top-3 z-[500] flex items-center gap-2 rounded-lg border border-amber-200 bg-white/95 px-3 py-2 text-[11px] text-amber-900 shadow">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Sebagian ubin peta OpenStreetMap gagal dimuat. Periksa koneksi internet Anda.</span>
          </div>
        )}

        {umkmLoading && (
          <div className="pointer-events-none absolute right-3 top-3 z-[500] inline-flex items-center gap-1.5 rounded-full border border-[#DCE5DC] bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#245C43] shadow-sm">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            <span>Memuat UMKM...</span>
          </div>
        )}

        {isReverseGeocoding && (
          <div className="pointer-events-none absolute bottom-8 left-3 z-[500] inline-flex items-center gap-1.5 rounded-full border border-[#DCE5DC] bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#245C43] shadow-sm">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            <span>Mengambil alamat dari peta...</span>
          </div>
        )}
      </div>

      {showUmkmLegend ? (
        <div className="space-y-1.5 text-[11px] text-[#788278]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-[#DCE5DC] bg-[#F8F5EC]/70 px-3 py-2">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#26352C]">
              <span
                className="inline-block h-3 w-3 rounded-full border-2 border-white bg-[#245C43] shadow-sm"
                aria-hidden="true"
              />
              UMKM terdaftar (buka)
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[#26352C]">
              <span
                className="inline-block h-3 w-3 rounded-full border-2 border-white bg-[#5B8C68] shadow-sm"
                aria-hidden="true"
              />
              UMKM (belum buka/tutup)
            </span>
            <span className="inline-flex items-center gap-1.5 font-medium text-[#245C43]">
              <span
                className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-white bg-[#245C43] text-[9px] font-bold text-white shadow-sm"
                aria-hidden="true"
              >
                2
              </span>
              Beberapa UMKM di satu titik
            </span>
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#C2410C]">
              <span
                className="inline-block h-3 w-3 rounded-full border-2 border-white bg-[#C2410C] shadow-sm"
                aria-hidden="true"
              />
              Lokasi pilihan Anda
            </span>
          </div>
          {!umkmLoading && !umkmError && validUmkmCount === 0 && (
            <p className="text-[11px] text-[#788278]">
              Belum ada UMKM aktif berkoordinat valid saat ini. Anda tetap bisa mengetuk lokasi mana pun di peta untuk memilih titik Jastip Custom.
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#788278]">
          <span>
            Titik hijau muda = lokasi terdaftar yang bisa dipakai bersama. Geser pin utama untuk penyesuaian akurat.
          </span>
        </div>
      )}

      {reverseGeocodeError && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900"
        >
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{reverseGeocodeError} Koordinat pilihan tetap tersimpan—silakan isi atau rapikan alamat secara manual.</span>
        </div>
      )}
    </div>
  );
}

