import { useEffect, useRef } from 'react'
import L from 'leaflet'

// Leaflet route map (OpenStreetMap tiles) with numbered pins.
// Points: [{lat, lng, label, kind: 'pickup'|'stop'|'dropoff'}]
// driverPos: {lat, lng} | null — live driver position while in progress.
// driverStale: true when the driver position is older than 2 minutes —
// the dot renders dimmed/grey and the popup says when it was last seen.
// driverUpdatedLabel: short freshness label, e.g. 'just now' / '3 min ago'.

const KIND_COLORS = {
  pickup: '#16a34a',
  stop: '#f97316',
  dropoff: '#dc2626',
}

function pinIcon(number, kind) {
  const color = KIND_COLORS[kind] || '#f97316'
  return L.divIcon({
    className: '',
    html: `<div style="width:28px;height:28px;border-radius:50%;background:${color};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)">${number}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  })
}

function driverIcon(stale) {
  if (stale) {
    return L.divIcon({
      className: '',
      html: `<div style="width:20px;height:20px;border-radius:50%;background:#6b7280;border:3px solid #fff;box-shadow:0 0 0 4px rgba(107,114,128,.3),0 1px 4px rgba(0,0,0,.4);opacity:.75"></div>`,
      iconSize: [20, 20],
      iconAnchor: [10, 10],
    })
  }
  return L.divIcon({
    className: '',
    html: `<div style="width:20px;height:20px;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 4px rgba(37,99,235,.3),0 1px 4px rgba(0,0,0,.4)"></div>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  })
}

export default function RouteMap({ points = [], driverPos = null, driverStale = false, driverUpdatedLabel = null, height = 220 }) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layerRef = useRef(null)

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom: true,
    })
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map)
    map.setView([1.3521, 103.8198], 11) // Singapore
    mapRef.current = map
    layerRef.current = L.layerGroup().addTo(map)
    // The map can mount inside a hidden tab; re-check size once laid out.
    const t = setTimeout(() => map.invalidateSize(), 150)
    return () => {
      clearTimeout(t)
      map.remove()
      mapRef.current = null
      layerRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    const valid = points.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng))
    if (valid.length === 0) {
      map.setView([1.3521, 103.8198], 11)
      return
    }
    const latlngs = valid.map((p) => [p.lat, p.lng])
    valid.forEach((p, i) => {
      L.marker([p.lat, p.lng], { icon: pinIcon(i + 1, p.kind || 'stop') })
        .bindPopup(p.label || `Stop ${i + 1}`)
        .addTo(layer)
    })
    if (latlngs.length > 1) {
      L.polyline(latlngs, { color: '#f97316', weight: 4, opacity: 0.85 }).addTo(layer)
    }
    if (driverPos && Number.isFinite(driverPos.lat) && Number.isFinite(driverPos.lng)) {
      L.marker([driverPos.lat, driverPos.lng], { icon: driverIcon(driverStale) })
        .bindPopup(
          driverStale && driverUpdatedLabel
            ? `Your driver — last seen ${driverUpdatedLabel}`
            : 'Your driver',
        )
        .addTo(layer)
      latlngs.push([driverPos.lat, driverPos.lng])
    }
    map.fitBounds(L.latLngBounds(latlngs), { padding: [24, 24] })
  }, [points, driverPos, driverStale, driverUpdatedLabel])

  return (
    <div
      ref={containerRef}
      style={{ height, width: '100%', borderRadius: 12, overflow: 'hidden' }}
      className="border border-gray-200 bg-gray-100"
    />
  )
}
