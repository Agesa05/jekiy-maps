import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { AlertCircle, LocateFixed } from 'lucide-react';
import { ensureLeafletAssetsConfigured } from '@/src/lib/leaflet';
import { PICKER_KOTAGAJAH_CENTER, PICKER_KOTAGAJAH_ZOOM } from '@/src/services/geocodingService';

export interface RouteMapStop {
  id: string;
  label: string;
  address: string;
  latitude: number | null | undefined;
  longitude: number | null | undefined;
  orderNumber: number;
}

interface ShippingRouteMapProps {
  stops: RouteMapStop[];
  buyerLat: number | null;
  buyerLng: number | null;
  routeGeometry: Array<[number, number]>;
  onPickBuyerLocation: (lat: number, lng: number) => void;
}

function createStopPinIcon(orderNumber: number): L.DivIcon {
  const html = `
    <div style="position:relative;width:36px;height:44px;display:flex;flex-direction:column;align-items:center;">
      <div style="width:32px;height:32px;border-radius:9999px;background:#245C43;border:2.5px solid #FFFFFF;box-shadow:0 6px 14px rgba(36,92,67,0.3);display:flex;align-items:center;justify-content:center;color:#FFFFFF;font-size:13px;font-weight:700;">
        ${orderNumber}
      </div>
      <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:8px solid #245C43;margin-top:-1px;"></div>
    </div>
  `;
  return L.divIcon({
    html,
    className: 'jekiy-custom-marker',
    iconSize: [36, 44],
    iconAnchor: [18, 42],
    popupAnchor: [0, -36],
  });
}

function createBuyerPinIcon(): L.DivIcon {
  const html = `
    <div style="position:relative;width:38px;height:46px;display:flex;flex-direction:column;align-items:center;">
      <div style="width:34px;height:34px;border-radius:9999px;background:#9A6700;border:2.5px solid #F8F5EC;box-shadow:0 6px 14px rgba(154,103,0,0.32);display:flex;align-items:center;justify-content:center;">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/></svg>
      </div>
      <div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:8px solid #9A6700;margin-top:-1px;"></div>
    </div>
  `;
  return L.divIcon({
    html,
    className: 'jekiy-custom-marker',
    iconSize: [38, 46],
    iconAnchor: [19, 44],
    popupAnchor: [0, -38],
  });
}

export function ShippingRouteMap({
  stops,
  buyerLat,
  buyerLng,
  routeGeometry,
  onPickBuyerLocation,
}: ShippingRouteMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.Polyline | null>(null);
  const onPickRef = useRef(onPickBuyerLocation);
  const [tileError, setTileError] = useState(false);

  useEffect(() => {
    onPickRef.current = onPickBuyerLocation;
  }, [onPickBuyerLocation]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    ensureLeafletAssetsConfigured();

    const map = L.map(containerRef.current, {
      center: PICKER_KOTAGAJAH_CENTER,
      zoom: PICKER_KOTAGAJAH_ZOOM,
      scrollWheelZoom: true,
    });

    const tile = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
    });

    let errCount = 0;
    tile.on('tileerror', () => {
      errCount += 1;
      if (errCount >= 3) setTileError(true);
    });
    tile.on('tileload', () => setTileError(false));
    tile.addTo(map);

    markersLayerRef.current = L.layerGroup().addTo(map);

    map.on('click', (event: L.LeafletMouseEvent) => {
      onPickRef.current(
        Number(event.latlng.lat.toFixed(6)),
        Number(event.latlng.lng.toFixed(6))
      );
    });

    mapRef.current = map;

    const timer = window.setTimeout(() => map.invalidateSize(), 150);
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => map.invalidateSize())
        : null;
    observer?.observe(containerRef.current);

    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
      map.remove();
      mapRef.current = null;
      markersLayerRef.current = null;
      routeLayerRef.current = null;
    };
  }, []);

  // Sync pickup stop markers, buyer marker, and route polyline
  useEffect(() => {
    const map = mapRef.current;
    const markersLayer = markersLayerRef.current;
    if (!map || !markersLayer) return;

    markersLayer.clearLayers();
    if (routeLayerRef.current) {
      routeLayerRef.current.remove();
      routeLayerRef.current = null;
    }

    const boundPoints: Array<[number, number]> = [];

    for (const stop of stops) {
      if (
        typeof stop.latitude === 'number' &&
        typeof stop.longitude === 'number' &&
        Number.isFinite(stop.latitude) &&
        Number.isFinite(stop.longitude)
      ) {
        const pt: [number, number] = [stop.latitude, stop.longitude];
        boundPoints.push(pt);
        const marker = L.marker(pt, {
          icon: createStopPinIcon(stop.orderNumber),
          zIndexOffset: 500,
        }).addTo(markersLayer);

        marker.bindTooltip(`Jemput ${stop.orderNumber}: ${stop.label}`, {
          direction: 'top',
          offset: [0, -36],
        });
      }
    }

    if (
      buyerLat !== null &&
      buyerLng !== null &&
      Number.isFinite(buyerLat) &&
      Number.isFinite(buyerLng)
    ) {
      const buyerPt: [number, number] = [buyerLat, buyerLng];
      boundPoints.push(buyerPt);
      const buyerMarker = L.marker(buyerPt, {
        draggable: true,
        icon: createBuyerPinIcon(),
        zIndexOffset: 900,
      }).addTo(markersLayer);

      buyerMarker.bindTooltip('Alamat Pembeli (geser untuk menyesuaikan)', {
        direction: 'top',
        offset: [0, -38],
      });

      buyerMarker.on('dragend', () => {
        const pos = buyerMarker.getLatLng();
        onPickRef.current(
          Number(pos.lat.toFixed(6)),
          Number(pos.lng.toFixed(6))
        );
      });
    }

    if (routeGeometry.length > 1) {
      const polyline = L.polyline(routeGeometry, {
        color: '#245C43',
        weight: 5,
        opacity: 0.85,
      }).addTo(map);
      routeLayerRef.current = polyline;
      map.fitBounds(polyline.getBounds(), { padding: [36, 36], maxZoom: 16 });
    } else if (boundPoints.length >= 2) {
      map.fitBounds(L.latLngBounds(boundPoints), { padding: [40, 40], maxZoom: 16 });
    } else if (boundPoints.length === 1) {
      map.setView(boundPoints[0], 15, { animate: true });
    }
  }, [stops, buyerLat, buyerLng, routeGeometry]);

  const handleRecenter = () => {
    const map = mapRef.current;
    if (!map) return;
    if (routeLayerRef.current) {
      map.fitBounds(routeLayerRef.current.getBounds(), { padding: [36, 36], maxZoom: 16 });
    } else {
      map.setView(PICKER_KOTAGAJAH_CENTER, PICKER_KOTAGAJAH_ZOOM, { animate: true });
    }
  };

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#DCE5DC] bg-[#E8F0E8]">
      <div
        ref={containerRef}
        className="jekiy-leaflet-container h-[300px] w-full sm:h-[360px]"
        aria-label="Peta estimasi rute pengantaran UMKM ke alamat pembeli"
      />

      <button
        type="button"
        onClick={handleRecenter}
        className="absolute right-3 top-3 z-[400] inline-flex items-center gap-1.5 rounded-xl border border-[#DCE5DC] bg-white/95 px-3 py-1.5 text-xs font-semibold text-[#26352C] shadow-sm hover:bg-[#E8F0E8] cursor-pointer"
      >
        <LocateFixed className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
        <span className="hidden sm:inline">Pusat Rute</span>
      </button>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DCE5DC] bg-white px-3.5 py-2 text-[11px] text-[#788278]">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#245C43]" aria-hidden="true" />
            Pin bernomor = Urutan jemput UMKM
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#9A6700]" aria-hidden="true" />
            Alamat pembeli
          </span>
        </div>
        <span>Klik peta untuk menentukan titik pengantaran</span>
      </div>

      {tileError && (
        <div
          role="status"
          className="flex items-center gap-2 border-t border-[#DCE5DC] bg-amber-50 px-3.5 py-2 text-[11px] text-amber-900"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Sebagian ubin peta OpenStreetMap gagal dimuat. Perhitungan rute tetap berjalan.</span>
        </div>
      )}
    </div>
  );
}
