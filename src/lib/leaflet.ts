import L from 'leaflet';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';

let configured = false;

/**
 * Configures Leaflet default icon assets properly for Vite/production bundles.
 */
export function ensureLeafletAssetsConfigured(): void {
  if (configured) return;
  delete (L.Icon.Default.prototype as unknown as Record<string, unknown>)._getIconUrl;
  L.Icon.Default.mergeOptions({
    iconRetinaUrl: markerIcon2x,
    iconUrl: markerIcon,
    shadowUrl: markerShadow,
  });
  configured = true;
}

export interface MarkerVisualOptions {
  count: number;
  hasOpenBusiness: boolean;
  hasNotYetOpenOnly: boolean;
  isSelected: boolean;
}

/**
 * Builds crisp custom HTML markers that clearly distinguish:
 * - Single-business pins vs shared-coordinate multi-business pins (showing exact count)
 * - Active/selected state on the map
 * - Open vs not-yet-open vs closed state
 */
export function createUmkmLocationIcon(options: MarkerVisualOptions): L.DivIcon {
  const { count, hasOpenBusiness, hasNotYetOpenOnly, isSelected } = options;
  const isShared = count > 1;

  const bgColor = hasOpenBusiness
    ? '#245C43'
    : hasNotYetOpenOnly
      ? '#9A6700'
      : '#647068';

  const ringColor = isSelected ? '#F8F5EC' : '#FFFFFF';
  const scaleClass = isSelected ? 'transform: scale(1.12);' : '';
  const borderWidth = isSelected ? '3px' : '2.5px';

  const innerBadge = isShared
    ? `<span style="font-weight:700;font-size:13px;line-height:1;color:#FFFFFF;font-variant-numeric:tabular-nums;">${count}</span>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>`;

  const size = isShared ? 40 : 34;

  const html = `
    <div style="position:relative;width:${size}px;height:${size + 8}px;display:flex;flex-direction:column;align-items:center;${scaleClass}transition:transform 150ms cubic-bezier(0.16,1,0.3,1);">
      <div style="width:${size}px;height:${size}px;border-radius:9999px;background:${bgColor};border:${borderWidth} solid ${ringColor};box-shadow:0 6px 14px rgba(36,92,67,0.28);display:flex;align-items:center;justify-content:center;">
        ${innerBadge}
      </div>
      <div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:7px solid ${bgColor};margin-top:-2px;"></div>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'jekiy-custom-marker',
    iconSize: [size, size + 8],
    iconAnchor: [size / 2, size + 6],
    popupAnchor: [0, -(size + 2)],
  });
}

/**
 * Distinct JEKIY pin icon used on the UMKM owner location picker form.
 */
export function createPickerMarkerIcon(): L.DivIcon {
  const html = `
    <div style="position:relative;width:40px;height:48px;display:flex;flex-direction:column;align-items:center;">
      <div style="width:36px;height:36px;border-radius:9999px;background:#245C43;border:3px solid #F8F5EC;box-shadow:0 8px 18px rgba(36,92,67,0.34);display:flex;align-items:center;justify-content:center;">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
      </div>
      <div style="width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-top:10px solid #245C43;margin-top:-2px;"></div>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'jekiy-custom-marker',
    iconSize: [40, 48],
    iconAnchor: [20, 46],
    popupAnchor: [0, -40],
  });
}
