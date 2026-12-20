import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import L from 'leaflet';
import { AlertCircle, LocateFixed } from 'lucide-react';
import { KOTAGAJAH_CENTER, KOTAGAJAH_DEFAULT_ZOOM } from '@/src/data/locations';
import type { EnrichedUmkm } from '@/src/hooks/useUmkmFilter';
import {
  createUmkmLocationIcon,
  ensureLeafletAssetsConfigured,
} from '@/src/lib/leaflet';
import type { BusinessLocation } from '@/src/types';
import { cn } from '@/src/lib/utils';

export interface MapLocationGroup {
  location: BusinessLocation;
  items: EnrichedUmkm[];
}

interface KotagajahMapProps {
  locationGroups: MapLocationGroup[];
  selectedLocationId: string | null;
  onSelectLocation: (locationId: string | null) => void;
  heightClassName?: string;
  interactivePopups?: boolean;
}

function buildPopupElement(
  group: MapLocationGroup,
  onNavigateToUmkm: (slug: string) => void
): HTMLElement {
  const container = document.createElement('div');
  container.className = 'p-3.5 text-[#26352C] bg-white';

  const isShared = group.items.length > 1;

  if (isShared) {
    const header = document.createElement('div');
    header.className = 'mb-2.5 border-b border-[#DCE5DC] pb-2';

    const title = document.createElement('p');
    title.className = 'text-xs font-bold text-[#245C43]';
    title.textContent = `${group.items.length} UMKM di Lokasi Ini`;
    header.appendChild(title);

    const locLabel = document.createElement('p');
    locLabel.className = 'mt-0.5 text-[11px] text-[#788278]';
    locLabel.textContent = group.location.label;
    header.appendChild(locLabel);

    container.appendChild(header);

    const list = document.createElement('div');
    list.className = 'space-y-2.5 max-h-56 overflow-y-auto pr-0.5';

    for (const entry of group.items) {
      const row = document.createElement('div');
      row.className = 'rounded-lg bg-[#F8F5EC] p-2.5 border border-[#DCE5DC]';

      const nameEl = document.createElement('p');
      nameEl.className = 'text-xs font-bold text-[#26352C]';
      nameEl.textContent = entry.business.name;
      row.appendChild(nameEl);

      const metaEl = document.createElement('p');
      metaEl.className = 'mt-0.5 text-[11px] text-[#788278]';
      metaEl.textContent = `${entry.business.category} · ${entry.status.todayHours}`;
      row.appendChild(metaEl);

      const footer = document.createElement('div');
      footer.className = 'mt-1.5 flex items-center justify-between gap-2';

      const statusEl = document.createElement('span');
      statusEl.className =
        entry.status.state === 'open'
          ? 'text-[11px] font-semibold text-[#245C43]'
          : entry.status.state === 'not_yet_open'
            ? 'text-[11px] font-semibold text-[#8F5B00]'
            : 'text-[11px] font-medium text-[#788278]';
      statusEl.textContent = entry.status.label;
      footer.appendChild(statusEl);

      const detailBtn = document.createElement('button');
      detailBtn.type = 'button';
      detailBtn.className =
        'text-[11px] font-semibold text-[#245C43] underline underline-offset-2 hover:text-[#1D4B36] cursor-pointer';
      detailBtn.textContent = 'Detail →';
      detailBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onNavigateToUmkm(entry.business.slug);
      });
      footer.appendChild(detailBtn);

      row.appendChild(footer);
      list.appendChild(row);
    }

    container.appendChild(list);
    return container;
  }

  const single = group.items[0];
  if (!single) return container;

  const catEl = document.createElement('p');
  catEl.className = 'text-[11px] font-medium text-[#5B8C68]';
  catEl.textContent = single.business.category;
  container.appendChild(catEl);

  const nameEl = document.createElement('p');
  nameEl.className = 'mt-0.5 text-sm font-bold text-[#26352C] leading-snug';
  nameEl.textContent = single.business.name;
  container.appendChild(nameEl);

  const statusEl = document.createElement('p');
  statusEl.className =
    single.status.state === 'open'
      ? 'mt-1.5 text-xs font-semibold text-[#245C43]'
      : single.status.state === 'not_yet_open'
        ? 'mt-1.5 text-xs font-semibold text-[#8F5B00]'
        : 'mt-1.5 text-xs font-medium text-[#788278]';
  statusEl.textContent = `${single.status.label} · ${single.status.detail}`;
  container.appendChild(statusEl);

  const addrEl = document.createElement('p');
  addrEl.className = 'mt-1 text-[11px] text-[#788278]';
  addrEl.textContent = group.location.label;
  container.appendChild(addrEl);

  const detailBtn = document.createElement('button');
  detailBtn.type = 'button';
  detailBtn.className =
    'mt-2.5 inline-flex w-full items-center justify-center rounded-lg bg-[#245C43] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1D4B36] transition-colors cursor-pointer';
  detailBtn.textContent = 'Lihat Detail UMKM';
  detailBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    onNavigateToUmkm(single.business.slug);
  });
  container.appendChild(detailBtn);

  return container;
}

export function KotagajahMap({
  locationGroups,
  selectedLocationId,
  onSelectLocation,
  heightClassName = 'h-[420px] sm:h-[480px] lg:h-[540px]',
  interactivePopups = true,
}: KotagajahMapProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const markerByLocationRef = useRef<Map<string, L.Marker>>(new Map());

  const [tileError, setTileError] = useState(false);
  const navigate = useNavigate();

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapContainerRef.current || mapInstanceRef.current) return;

    ensureLeafletAssetsConfigured();

    const map = L.map(mapContainerRef.current, {
      center: KOTAGAJAH_CENTER,
      zoom: KOTAGAJAH_DEFAULT_ZOOM,
      zoomControl: true,
      scrollWheelZoom: true,
    });

    const tileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
      maxZoom: 19,
    });

    tileLayer.on('tileerror', () => {
      setTileError(true);
    });

    tileLayer.addTo(map);

    const markersLayer = L.layerGroup().addTo(map);

    mapInstanceRef.current = map;
    markersLayerRef.current = markersLayer;

    return () => {
      map.remove();
      mapInstanceRef.current = null;
      markersLayerRef.current = null;
      markerByLocationRef.current.clear();
    };
  }, []);

  // Sync markers whenever filtered location groups or selected location change
  useEffect(() => {
    const map = mapInstanceRef.current;
    const markersLayer = markersLayerRef.current;
    if (!map || !markersLayer) return;

    markersLayer.clearLayers();
    markerByLocationRef.current.clear();

    for (const group of locationGroups) {
      const hasOpenBusiness = group.items.some((i) => i.status.state === 'open');
      const hasNotYetOpenOnly =
        !hasOpenBusiness && group.items.some((i) => i.status.state === 'not_yet_open');

      const icon = createUmkmLocationIcon({
        count: group.items.length,
        hasOpenBusiness,
        hasNotYetOpenOnly,
        isSelected: group.location.id === selectedLocationId,
      });

      const marker = L.marker([group.location.latitude, group.location.longitude], {
        icon,
        title:
          group.items.length > 1
            ? `${group.items.length} UMKM di ${group.location.label}`
            : group.items[0]?.business.name ?? group.location.label,
      });

      if (interactivePopups) {
        const popupEl = buildPopupElement(group, (slug) => {
          navigate(`/umkm/${slug}`);
        });
        marker.bindPopup(popupEl, { maxWidth: 290 });
      }

      marker.on('click', () => {
        onSelectLocation(group.location.id);
      });

      marker.addTo(markersLayer);
      markerByLocationRef.current.set(group.location.id, marker);
    }
  }, [locationGroups, selectedLocationId, interactivePopups, navigate, onSelectLocation]);

  // Pan smoothly and open popup when selectedLocationId changes externally
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !selectedLocationId) return;

    const marker = markerByLocationRef.current.get(selectedLocationId);
    if (marker) {
      const latLng = marker.getLatLng();
      map.panTo(latLng, { animate: true });
      if (interactivePopups && !marker.isPopupOpen()) {
        marker.openPopup();
      }
    }
  }, [selectedLocationId, interactivePopups]);

  const handleResetView = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    map.setView(KOTAGAJAH_CENTER, KOTAGAJAH_DEFAULT_ZOOM, { animate: true });
    onSelectLocation(null);
  };

  const activeAreaLabel = useMemo(() => {
    const districts = Array.from(
      new Set(
        locationGroups
          .map((g) => g.location.district?.trim())
          .filter((d): d is string => Boolean(d))
      )
    );
    if (districts.length === 1) return districts[0];
    if (districts.length > 1) return `${districts.length} Area Layanan JEKIY`;
    return 'Area Layanan JEKIY';
  }, [locationGroups]);

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#DCE5DC] bg-[#E8F0E8] shadow-[0_6px_24px_-8px_rgba(36,92,67,0.12)]">
      <div
        ref={mapContainerRef}
        className={cn('jekiy-leaflet-container w-full', heightClassName)}
        aria-label="Peta UMKM interaktif Area Layanan JEKIY"
      />

      {/* Recenter button */}
      <button
        type="button"
        onClick={handleResetView}
        aria-label="Pusatkan peta ke Area Layanan JEKIY"
        title="Pusatkan ke Area Layanan JEKIY"
        className="absolute right-3 top-3 z-[400] inline-flex items-center gap-1.5 rounded-xl border border-[#DCE5DC] bg-white/95 px-3 py-2 text-xs font-semibold text-[#26352C] shadow-sm hover:bg-[#E8F0E8] hover:text-[#245C43] transition-colors cursor-pointer"
      >
        <LocateFixed className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
        <span className="hidden sm:inline">Pusat Area</span>
      </button>

      {/* Subtle legend bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#DCE5DC] bg-white px-4 py-2.5 text-xs text-[#788278]">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#245C43]" aria-hidden="true" />
            Ada yang buka
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#9A6700]" aria-hidden="true" />
            Belum buka
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#647068]" aria-hidden="true" />
            Tutup
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-[#245C43]">
            Pin bernomor = titik bersama beberapa UMKM
          </span>
        </div>
        <span className="text-[11px]">{activeAreaLabel}</span>
      </div>

      {tileError && (
        <div
          role="status"
          className="flex items-center gap-2 border-t border-[#DCE5DC] bg-[#F8F5EC] px-4 py-2 text-xs text-[#8F5B00]"
        >
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Sebagian ubin peta OpenStreetMap gagal dimuat. Penanda lokasi UMKM tetap aktif digunakan.
          </span>
        </div>
      )}
    </div>
  );
}
