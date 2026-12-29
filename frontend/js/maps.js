/**
 * Interactive Map Renderer for MangoFlow.
 * - Loads live Google Maps JavaScript API when GOOGLE_MAPS_API_KEY is configured in backend/.env.
 * - Otherwise renders an interactive coordinate-accurate SVG regional preview map clearly labeled
 *   as fallback so farmers can visualize farm origin, facilities, and route distances without paid keys.
 */

import { loadPublicConfig } from "./config.js";
import { escapeHtml } from "./ui.js";

let googleMapsPromise = null;

function loadGoogleMapsScript(apiKey) {
  if (window.google?.maps) return Promise.resolve(window.google.maps);
  if (googleMapsPromise) return googleMapsPromise;
  googleMapsPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.google.maps);
    script.onerror = () => reject(new Error("Failed to load Google Maps JS API."));
    document.head.appendChild(script);
  });
  return googleMapsPromise;
}

const TYPE_COLOR = {
  processing_factory: "#d97706",
  cold_storage: "#0284c7",
  warehouse: "#1b5e3c",
  procurement_centre: "#7c3aed",
};

export async function renderRouteMap(container, origin, recommendations, selectedFacilityId = null) {
  if (!container) return;
  const cfg = await loadPublicConfig().catch(() => ({ google_maps_configured: false }));

  const points = (recommendations || []).filter((r) => r.location?.lat && r.location?.lng);
  const hasOrigin = Boolean(origin?.lat && origin?.lng);

  // Try live Google Maps JS API if user configured GOOGLE_MAPS_API_KEY
  if (cfg.google_maps_configured && cfg.google_maps_api_key) {
    try {
      const maps = await loadGoogleMapsScript(cfg.google_maps_api_key);
      container.innerHTML = `<div id="gmap-canvas" style="width:100%;height:290px;"></div>
        <div class="map-caption"><span>Google Maps Platform Live View</span><span>Road distance via Routes API</span></div>`;
      const center = hasOrigin
        ? { lat: Number(origin.lat), lng: Number(origin.lng) }
        : points.length
        ? { lat: Number(points[0].location.lat), lng: Number(points[0].location.lng) }
        : { lat: 12.7485, lng: 78.3422 };
      const map = new maps.Map(container.querySelector("#gmap-canvas"), { center, zoom: 9 });
      const bounds = new maps.LatLngBounds();

      if (hasOrigin) {
        new maps.Marker({
          position: center,
          map,
          title: "Farmer Pickup Location",
          label: "F",
        });
        bounds.extend(center);
      }

      points.forEach((p, idx) => {
        const pos = { lat: Number(p.location.lat), lng: Number(p.location.lng) };
        const m = new maps.Marker({
          position: pos,
          map,
          title: `${p.facility_name} (~${p.distance?.distance_km} km)`,
          label: String(idx + 1),
        });
        bounds.extend(pos);
        if (hasOrigin && (p.facility_id === selectedFacilityId || (!selectedFacilityId && idx === 0))) {
          new maps.Polyline({
            path: [center, pos],
            geodesic: true,
            strokeColor: "#1b5e3c",
            strokeOpacity: 0.85,
            strokeWeight: 4,
            map,
          });
        }
        const info = new maps.InfoWindow({
          content: `<strong>${escapeHtml(p.facility_name)}</strong><br/>${escapeHtml(p.distance?.distance_km)} km · ~${escapeHtml(p.avg_waiting_time_mins)}m wait`,
        });
        m.addListener("click", () => info.open(map, m));
      });
      if (points.length) map.fitBounds(bounds);
      return;
    } catch {
      // Fall through cleanly to interactive SVG regional map
    }
  }

  // Fallback: Interactive Regional Coordinate SVG Map (zero external dependency)
  const allCoords = [];
  if (hasOrigin) allCoords.push({ lat: Number(origin.lat), lng: Number(origin.lng) });
  points.forEach((p) => allCoords.push({ lat: Number(p.location.lat), lng: Number(p.location.lng) }));

  if (!allCoords.length) {
    container.innerHTML = `<div style="padding:28px;text-align:center;color:var(--slate-500);">Add GPS coordinates on your Farm Profile to visualize facilities and routes.</div>`;
    return;
  }

  const minLat = Math.min(...allCoords.map((c) => c.lat)) - 0.08;
  const maxLat = Math.max(...allCoords.map((c) => c.lat)) + 0.08;
  const minLng = Math.min(...allCoords.map((c) => c.lng)) - 0.08;
  const maxLng = Math.max(...allCoords.map((c) => c.lng)) + 0.08;

  const W = 640;
  const H = 290;
  const pad = 34;

  const project = (lat, lng) => {
    const x = pad + ((lng - minLng) / Math.max(0.01, maxLng - minLng)) * (W - 2 * pad);
    const y = H - pad - ((lat - minLat) / Math.max(0.01, maxLat - minLat)) * (H - 2 * pad);
    return { x: Math.round(x), y: Math.round(y) };
  };

  const oPt = hasOrigin ? project(origin.lat, origin.lng) : null;
  const activeId = selectedFacilityId || points[0]?.facility_id;

  const routesSvg = oPt
    ? points
        .map((p) => {
          const dPt = project(p.location.lat, p.location.lng);
          const isActive = p.facility_id === activeId;
          return `<line x1="${oPt.x}" y1="${oPt.y}" x2="${dPt.x}" y2="${dPt.y}"
            stroke="${isActive ? "#1b5e3c" : "#94a3b8"}"
            stroke-width="${isActive ? 3.5 : 1.5}"
            stroke-dasharray="${isActive ? "" : "5,5"}" />`;
        })
        .join("")
    : "";

  const markersSvg = points
    .map((p, idx) => {
      const pt = project(p.location.lat, p.location.lng);
      const color = TYPE_COLOR[p.facility_type] || "#1b5e3c";
      const isActive = p.facility_id === activeId;
      return `
      <g class="map-marker" data-fac-id="${escapeHtml(p.facility_id)}" style="cursor:pointer;">
        <circle cx="${pt.x}" cy="${pt.y}" r="${isActive ? 14 : 11}" fill="${color}" stroke="#ffffff" stroke-width="2.5" />
        <text x="${pt.x}" y="${pt.y + 4}" text-anchor="middle" fill="#fff" font-size="11" font-weight="700">${idx + 1}</text>
        <text x="${pt.x}" y="${pt.y - 17}" text-anchor="middle" fill="#14201a" font-size="10.5" font-weight="700">${escapeHtml(p.facility_name.slice(0, 22))}</text>
        <text x="${pt.x}" y="${pt.y + 25}" text-anchor="middle" fill="#33423a" font-size="9.5">~${escapeHtml(p.distance?.distance_km)} km</text>
      </g>`;
    })
    .join("");

  const originSvg = oPt
    ? `<g>
         <circle cx="${oPt.x}" cy="${oPt.y}" r="13" fill="#f59e0b" stroke="#0d2b1d" stroke-width="2.5" />
         <text x="${oPt.x}" y="${oPt.y + 4}" text-anchor="middle" fill="#0d2b1d" font-size="11" font-weight="800">F</text>
         <text x="${oPt.x}" y="${oPt.y + 26}" text-anchor="middle" fill="#0d2b1d" font-size="10" font-weight="700">Farm Pickup</text>
       </g>`
    : "";

  container.innerHTML = `
    <div class="map-shell">
      <svg class="svg-map" viewBox="0 0 ${W} ${H}" role="img" aria-label="Facility route map">
        <defs>
          <pattern id="gridPattern" width="32" height="32" patternUnits="userSpaceOnUse">
            <path d="M 32 0 L 0 0 0 32" fill="none" stroke="#d4e6da" stroke-width="0.8" />
          </pattern>
        </defs>
        <rect width="${W}" height="${H}" fill="url(#gridPattern)" />
        ${routesSvg}
        ${originSvg}
        ${markersSvg}
      </svg>
      <div class="map-caption">
        <span>Interactive Coordinate Map Preview (Estimated Road Factor ×1.28)</span>
        <span>Add GOOGLE_MAPS_API_KEY in backend/.env for live Google Maps &amp; Routes API</span>
      </div>
    </div>`;
}
