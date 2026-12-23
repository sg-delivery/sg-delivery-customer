import { useEffect, useMemo, useRef } from 'react'
import L from 'leaflet'

// "Drivers near you" map (OneMap tiles) for the booking screen.
// drivers: [{id, lat, lng, vehicle}] — positions + vehicle type only,
// no names, phones or plates.
// pickup: {lat, lng} | null — the customer's pickup point, when typed.
// When there are no drivers to show, renders nothing — the caller shows
// the quiet line instead.

function driverIcon() {
  return L.divIcon({
    className: '',
    html: `<div style="width:20px;height:20px;border-radius:50%;background:#2563eb;border:3px solid #fff;box-shadow:0 0 0 4px rgba(37,99,235,.3),0 1px 4px rgba(0,0,0,.4)"></div>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
  })
}

function pickupIcon() {
  return L.divIcon({
    className: '',
    html: `<div style="width:24px;height:24px;border-radius:50%;background:#16a34a;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)">1</div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  })
}

export default function NearbyDriversMap({ drivers = [], pickup = null, height = 220 }) {
  const containerRef = useRef(null)
  const mapRef = useRef(null)
  const layerRef = useRef(null)

  const valid = useMemo(
    () => (Array.isArray(drivers) ? drivers : []).filter((d) => d && Number.isFinite(d.lat) && Number.isFinite(d.lng)),
    [drivers],
  )

  // Creates the map the first time there is a container to mount it in.
  // The dependency is "has drivers" (not []): the component renders
  // nothing while the list is empty, so the container only appears once
  // drivers arrive — the effect must re-run at that moment, not just
  // on mount.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    const map = L.map(containerRef.current, {
      zoomControl: true,
      attributionControl: true,
      scrollWheelZoom: true,
    })
    L.tileLayer('https://www.onemap.gov.sg/maps/tiles/Original/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '<a href="https://www.onemap.gov.sg/" target="_blank" rel="noreferrer">OneMap</a> &copy; Singapore Land Authority',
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
  }, [valid.length > 0])

  useEffect(() => {
    const map = mapRef.current
    const layer = layerRef.current
    if (!map || !layer) return
    layer.clearLayers()
    if (valid.length === 0 && !(pickup && Number.isFinite(pickup.lat) && Number.isFinite(pickup.lng))) {
      map.setView([1.3521, 103.8198], 11)
      return
    }
    const latlngs = valid.map((d) => [d.lat, d.lng])
    valid.forEach((d) => {
      L.marker([d.lat, d.lng], { icon: driverIcon() })
        .bindPopup(d.vehicle ? `${d.vehicle} driver nearby` : 'Driver nearby')
        .addTo(layer)
    })
    if (pickup && Number.isFinite(pickup.lat) && Number.isFinite(pickup.lng)) {
      L.marker([pickup.lat, pickup.lng], { icon: pickupIcon() })
        .bindPopup('Pickup')
        .addTo(layer)
      latlngs.push([pickup.lat, pickup.lng])
    }
    map.fitBounds(L.latLngBounds(latlngs), { padding: [24, 24] })
  }, [valid, pickup])

  if (valid.length === 0) return null

  return (
    <div
      ref={containerRef}
      style={{ height, width: '100%', borderRadius: 12, overflow: 'hidden' }}
      className="border border-gray-200 bg-gray-100"
    />
  )
}
