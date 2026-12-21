import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertCircle,
  Crosshair,
  Loader2,
  LocateFixed,
  MapPin,
  Search,
  X,
} from 'lucide-react';
import {
  createPickerMarkerIcon,
  ensureLeafletAssetsConfigured,
} from '@/src/lib/leaflet';
import {
  PICKER_KOTAGAJAH_CENTER,
  PICKER_KOTAGAJAH_ZOOM,
  searchPlacesInKotagajah,
  type PlaceSearchResult,
} from '@/src/services/geocodingService';
import type { LocationRow, ServiceAreaRow } from '@/src/types';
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
}: LocationPickerMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pickerMarkerRef = useRef<L.Marker | null>(null);
  const existingLayerRef = useRef<L.LayerGroup | null>(null);
  const serviceAreaLayerRef = useRef<L.LayerGroup | null>(null);
  const onPickRef = useRef(onPickCoordinates);
  const onSelectExistingRef = useRef(onSelectExistingLocation);
  const searchAbortRef = useRef<AbortController | null>(null);

  const [tileError, setTileError] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<PlaceSearchResult[]>([]);
  const [locatingDevice, setLocatingDevice] = useState(false);
  const [deviceGeoError, setDeviceGeoError] = useState<string | null>(null);

  useEffect(() => {
    onPickRef.current = onPickCoordinates;
  }, [onPickCoordinates]);

  useEffect(() => {
    onSelectExistingRef.current = onSelectExistingLocation;
  }, [onSelectExistingLocation]);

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
      serviceAreaLayerRef.current = null;
    };
    // Intentionally run once on mount; marker syncing handled in dedicated effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync draggable picker marker with selected coordinates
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

    if (!pickerMarkerRef.current) {
      const marker = L.marker(latLng, {
        draggable: true,
        icon: createPickerMarkerIcon(),
        zIndexOffset: 1000,
      }).addTo(map);

      marker.bindTooltip('Geser pin untuk menyesuaikan titik', {
        direction: 'top',
        offset: [0, -40],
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
      const current = pickerMarkerRef.current.getLatLng();
      if (
        Math.abs(current.lat - latitude) > 1e-7 ||
        Math.abs(current.lng - longitude) > 1e-7
      ) {
        pickerMarkerRef.current.setLatLng(latLng);
      }
    }
  }, [latitude, longitude]);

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

  return (
    <div className="space-y-3">
      {/* Visual instruction */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8]/75 px-3.5 py-2.5 text-xs text-[#245C43]">
        <div className="flex items-center gap-2 font-semibold">
          <MapPin className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{instructionText}</span>
        </div>
        {isReverseGeocoding && (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#245C43]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            <span>Mencari alamat...</span>
          </span>
        )}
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
          <span>Pusat Area</span>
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

      {/* Map canvas */}
      <div className="relative overflow-hidden rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] shadow-inner">
        <div
          ref={containerRef}
          className="jekiy-leaflet-container h-[300px] w-full sm:h-[360px]"
          aria-label="Peta interaktif pemilihan titik lokasi usaha di Area Layanan JEKIY"
        />

        {tileError && (
          <div className="absolute left-3 right-3 top-3 z-[500] flex items-center gap-2 rounded-lg border border-amber-200 bg-white/95 px-3 py-2 text-[11px] text-amber-900 shadow">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Sebagian ubin peta OpenStreetMap gagal dimuat. Periksa koneksi internet Anda.</span>
          </div>
        )}

        {isReverseGeocoding && (
          <div className="pointer-events-none absolute bottom-8 left-3 z-[500] inline-flex items-center gap-1.5 rounded-full border border-[#DCE5DC] bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#245C43] shadow-sm">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
            <span>Mengambil alamat dari peta...</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#788278]">
        <span>
          Titik hijau muda = lokasi terdaftar yang bisa dipakai bersama. Geser pin utama untuk penyesuaian akurat.
        </span>
      </div>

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
