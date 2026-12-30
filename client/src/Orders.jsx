import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import RouteMap from './RouteMap'
import { etaLine } from './tracking'
import {
  cancelOrder,
  getToken,
  listCustomerOrders,
  listMessages,
  normMessage,
  normOrder,
  sendMessage,
} from './api'
import { composeAddress, fmtCents, fmtDollars, formatDateTime, statusLabel, SPEED_LABELS, VEHICLES } from './utils'

const ACTIVE_STATUSES = ['searching', 'accepted', 'arrived', 'picked_up']

// Where the driver is heading next: pickup while accepted/arrived,
// drop-off once picked up. Null for other statuses / missing coords.
function nextTargetFor(o) {
  if (o.status === 'accepted' || o.status === 'arrived') {
    return o.pickupLat !== null && o.pickupLat !== undefined
      ? { lat: o.pickupLat, lng: o.pickupLng }
      : null
  }
  if (o.status === 'picked_up') {
    return o.dropoffLat !== null && o.dropoffLat !== undefined
      ? { lat: o.dropoffLat, lng: o.dropoffLng }
      : null
  }
  return null
}

// Build the RouteMap points for an order. Memoised by the caller so the
// array keeps its identity across polls (see RouteMap's no-jump rule).
function buildRoutePoints(o) {
  return [
    o.pickupLat !== null
      ? { lat: o.pickupLat, lng: o.pickupLng, label: o.pickupAddress, kind: 'pickup' }
      : null,
    ...(o.stops || []).map((s) =>
      s && s.lat !== null && s.lat !== undefined
        ? { lat: s.lat, lng: s.lng, label: s.address || '', kind: 'stop' }
        : null,
    ),
    o.dropoffLat !== null
      ? { lat: o.dropoffLat, lng: o.dropoffLng, label: o.dropoffAddress, kind: 'dropoff' }
      : null,
  ].filter(Boolean)
}

// Stage-aware tracking line for an order card that has a driver.
// Delivered / cancelled orders are done, so they get no tracking line.
function trackingLineFor(status) {
  if (status === 'searching') return 'Finding your driver…'
  if (status === 'accepted' || status === 'arrived') return 'Your driver is on the way to pickup'
  if (status === 'picked_up') return 'Your driver picked up — on the way to your drop-off'
  return null
}

// Short freshness label for a driver location timestamp, e.g. 'just now',
// '3 min ago', 'over an hour ago'. Null when the timestamp is unusable.
function driverFreshnessLabel(updatedAt) {
  if (!updatedAt) return null
  const t = new Date(updatedAt).getTime()
  if (!Number.isFinite(t)) return null
  const mins = Math.floor((Date.now() - t) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  return 'over an hour ago'
}

// Full freshness line shown under the driver card on an active order.
function driverUpdatedLine(updatedAt) {
  const label = driverFreshnessLabel(updatedAt)
  return label ? `Driver location updated ${label}` : null
}

// A driver position is stale once it is older than 2 minutes — the driver
// may have gone into the background, so the pin stays but renders dimmed.
function isDriverStale(updatedAt) {
  if (!updatedAt) return false
  const t = new Date(updatedAt).getTime()
  if (!Number.isFinite(t)) return false
  return Date.now() - t > 2 * 60 * 1000
}

function vehicleLabel(key) {
  return VEHICLES.find((v) => v.key === key)?.label || key || '—'
}

export default function Orders({ onOpenAdminChat, onBookAgain, onOpenFeedback }) {
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [expandedChat, setExpandedChat] = useState(null) // sg numeric id
  const [cancelling, setCancelling] = useState(null)
  const [trackingSgNumber, setTrackingSgNumber] = useState(null) // full-screen tracking view
  // Cold start guard: Render's free tier can take ~90s to wake and the
  // first call may come back empty/timed-out. Retry the first load once
  // after a short pause instead of showing a blank screen.
  const initialRetryRef = useRef(false)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const data = await listCustomerOrders(getToken(), 50)
      const raw = Array.isArray(data.orders) ? data.orders : Array.isArray(data) ? data : []
      setOrders(raw.map(normOrder).filter(Boolean))
      setError('')
      return raw
    } catch (err) {
      setError(err.message)
      throw err
    } finally {
      setLoading(false)
    }
  }, [])

  // First load: one automatic retry when the call fails or comes back
  // empty (cold start), so the user sees orders instead of a blank list.
  const loadInitial = useCallback(async () => {
    try {
      const raw = await load()
      if ((!raw || raw.length === 0) && !initialRetryRef.current) {
        initialRetryRef.current = true
        await new Promise((r) => setTimeout(r, 1500))
        await load()
      }
    } catch {
      if (!initialRetryRef.current) {
        initialRetryRef.current = true
        await new Promise((r) => setTimeout(r, 1500))
        try {
          await load()
        } catch {
          // Second failure stands — the error banner shows it.
        }
      }
    }
  }, [load])

  useEffect(() => {
    loadInitial()
  }, [loadInitial])

  // Route points per order, cached by coordinate values so the array keeps
  // its identity across polls (RouteMap also compares by value — this is
  // the second half of the no-jump fix).
  const pointsCacheRef = useRef(new Map())
  const getRoutePoints = useCallback((o) => {
    const key = JSON.stringify([
      o.pickupLat, o.pickupLng,
      (o.stops || []).map((s) => [s?.lat, s?.lng]),
      o.dropoffLat, o.dropoffLng,
    ])
    const cached = pointsCacheRef.current.get(o.sgNumber)
    if (cached && cached.key === key) return cached.points
    const points = buildRoutePoints(o)
    pointsCacheRef.current.set(o.sgNumber, { key, points })
    return points
  }, [])

  // Poll for updates while any order is active.
  const hasActive = orders.some((o) => ACTIVE_STATUSES.includes(o.status))
  useEffect(() => {
    if (!hasActive) return
    const t = setInterval(() => load(true).catch(() => {}), 15000)
    return () => clearInterval(t)
  }, [hasActive, load])

  const cancel = async (order) => {
    if (!window.confirm(`Cancel order ${order.sgNumber}?`)) return
    setCancelling(order.sgNumber)
    try {
      await cancelOrder(getToken(), order)
      setNotice(`Order ${order.sgNumber} cancelled.`)
      await load(true).catch(() => {})
    } catch (err) {
      setError(err.message)
    } finally {
      setCancelling(null)
    }
  }

  // The order shown in the full-screen tracking view, re-derived from the
  // live list on every poll so the pin, status and ERP all stay fresh.
  const trackedOrder = trackingSgNumber
    ? orders.find((o) => o.sgNumber === trackingSgNumber) || null
    : null

  return (
    <div className="max-w-2xl mx-auto px-4 py-5 pb-24">
      {trackedOrder && (
        <TrackingView order={trackedOrder} onClose={() => setTrackingSgNumber(null)} onRefresh={load} />
      )}
      <button
        type="button"
        onClick={onOpenAdminChat}
        className="w-full rounded-2xl bg-white border border-gray-200 shadow-sm p-4 flex items-center justify-between text-left mb-4"
      >
        <div>
          <div className="font-bold">Message Admin</div>
          <div className="text-sm text-gray-500">Questions about an order or payment? Chat with us.</div>
        </div>
        <span className="text-brand-600 font-bold">›</span>
      </button>

      <button
        type="button"
        onClick={onOpenFeedback}
        className="w-full rounded-2xl bg-white border border-gray-200 shadow-sm p-4 flex items-center justify-between text-left mb-4"
      >
        <div>
          <div className="font-bold">Give feedback</div>
          <div className="text-sm text-gray-500">Tell us how your delivery went — rate it and leave a message.</div>
        </div>
        <span className="text-brand-600 font-bold">›</span>
      </button>

      <h1 className="text-xl font-bold mb-3">My Orders</h1>
      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700 mb-3">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700 mb-3">
          {notice}
        </div>
      )}
      {loading && orders.length === 0 && (
        <div className="space-y-4" aria-label="Loading your orders">
          {[0, 1].map((i) => (
            <div key={i} className="rounded-2xl bg-white border border-gray-200 shadow-sm p-4 animate-pulse">
              <div className="h-4 w-24 bg-gray-200 rounded" />
              <div className="h-3 w-40 bg-gray-100 rounded mt-3" />
              <div className="h-3 w-56 bg-gray-100 rounded mt-2" />
              <div className="h-24 bg-gray-100 rounded-xl mt-3" />
            </div>
          ))}
          <div className="text-gray-500 text-sm text-center">Loading your orders…</div>
        </div>
      )}
      {!loading && orders.length === 0 && (
        <div className="rounded-2xl bg-white border border-gray-200 p-6 text-center text-sm text-gray-500">
          You have no orders yet. Book your first delivery from the Book tab.
        </div>
      )}

      <div className="space-y-4">
        {orders.map((o) => {
          const isActive = ACTIVE_STATUSES.includes(o.status)
          const hasDriverPos = o.driverLat !== null && o.driverLat !== undefined
          const trackingLine = trackingLineFor(o.status)
          const freshnessLine = isActive && hasDriverPos ? driverUpdatedLine(o.driverLocUpdatedAt) : null
          const driverStale = isActive && hasDriverPos ? isDriverStale(o.driverLocUpdatedAt) : false
          const driverLabel = isActive && hasDriverPos ? driverFreshnessLabel(o.driverLocUpdatedAt) : null
          return (
          <article key={o.id || o.sgNumber} className="rounded-2xl bg-white border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold">{o.sgNumber}</span>
                <span
                  className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
                    o.status === 'delivered'
                      ? 'bg-green-100 text-green-700'
                      : o.status === 'cancelled'
                        ? 'bg-gray-100 text-gray-600'
                        : 'bg-orange-100 text-orange-700'
                  }`}
                >
                  {statusLabel(o.status)}
                </span>
              </div>
              <div className="text-xs text-gray-400 mt-0.5">{formatDateTime(o.createdAt)}</div>

              <div className="mt-3 space-y-1.5 text-sm">
                <div className="flex gap-2">
                  <span className="text-green-600 font-bold">●</span>
                  <span className="min-w-0">
                    {composeAddress(o.pickupAddress, o.pickupLevel, o.pickupUnit)}
                  </span>
                </div>
                {o.stops.map((s, i) => (
                  <div key={i} className="flex gap-2">
                    <span className="text-brand-500 font-bold">●</span>
                    <span className="min-w-0">
                      {typeof s === 'string'
                        ? s
                        : composeAddress(s.address || '', s.level || '', s.unit || '')}
                    </span>
                  </div>
                ))}
                <div className="flex gap-2">
                  <span className="text-red-600 font-bold">●</span>
                  <span className="min-w-0">
                    {composeAddress(o.dropoffAddress, o.dropoffLevel, o.dropoffUnit)}
                  </span>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-gray-600">
                <span>
                  {vehicleLabel(o.vehicle)} · {SPEED_LABELS[o.speed] || o.speed}
                </span>
                <span>{o.paymentMethod || ''}</span>
                {o.scheduledAt && <span>Scheduled: {formatDateTime(o.scheduledAt)}</span>}
              </div>

              {o.driverName && (
                <div className="mt-3 rounded-lg bg-gray-50 px-3 py-2 text-sm">
                  <div className="font-semibold">Driver: {o.driverName}</div>
                  <div className="text-gray-600">
                    {[o.driverVehicle, o.driverPlate].filter(Boolean).join(' · ')}
                    {o.driverPhone ? ` · ${o.driverPhone}` : ''}
                  </div>
                  {trackingLine && (
                    <div className="mt-1 font-semibold text-orange-700">{trackingLine}</div>
                  )}
                  {etaLine(o.trackingRoute, o.trackingRoute?.targetKind) && (
                    <div className="mt-0.5 font-bold text-blue-700">{etaLine(o.trackingRoute, o.trackingRoute?.targetKind)}</div>
                  )}
                  {isActive && hasDriverPos && freshnessLine && (
                    <div className="text-xs text-gray-500 mt-1">{freshnessLine}</div>
                  )}
                  {isActive && !hasDriverPos && (
                    <div className="text-xs text-gray-500 mt-1">
                      Live tracking will appear once the driver starts sharing their location.
                    </div>
                  )}
                </div>
              )}

              {/* No driver yet: say so plainly instead of a bare map. */}
              {o.status === 'searching' && !o.driverName && (
                <div className="mt-3 rounded-lg bg-orange-50 border border-orange-100 px-3 py-2 text-sm">
                  <div className="font-semibold text-orange-700">Waiting for a driver…</div>
                  <div className="text-gray-600 text-xs mt-0.5">
                    We&rsquo;re finding a driver for your delivery. Live tracking will appear here once one accepts.
                  </div>
                </div>
              )}

              {/* Route map + live driver position while in progress */}
              {(o.pickupLat !== null || o.dropoffLat !== null) && (
                <div className="mt-3">
                  <RouteMap
                    points={getRoutePoints(o)}
                    driverPos={
                      isActive && hasDriverPos
                        ? { lat: o.driverLat, lng: o.driverLng }
                        : null
                    }
                    driverStale={driverStale}
                    driverUpdatedLabel={driverLabel}
                    nextTarget={nextTargetFor(o)}
                    route={o.trackingRoute}
                    driverLabel="Your driver"
                    height={180}
                  />
                </div>
              )}

              {/* Photos */}
              {(o.pickupPhotoUrl || o.dropoffPhotoUrl) && (
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {o.pickupPhotoUrl && (
                    <figure>
                      <img src={o.pickupPhotoUrl} alt="Item at pickup" className="w-full rounded-lg border border-gray-200" />
                      <figcaption className="text-xs text-gray-500 mt-1">Pickup photo</figcaption>
                    </figure>
                  )}
                  {o.dropoffPhotoUrl && (
                    <figure>
                      <img src={o.dropoffPhotoUrl} alt="Proof of delivery" className="w-full rounded-lg border border-gray-200" />
                      <figcaption className="text-xs text-gray-500 mt-1">Proof of delivery</figcaption>
                    </figure>
                  )}
                </div>
              )}

              {/* Fare breakdown */}
              <div className="mt-3 space-y-0.5 text-sm border-t border-gray-100 pt-3">
                <div className="flex justify-between">
                  <span className="text-gray-500">Delivery fare</span>
                  <span>{fmtCents(o.fareCents)}</span>
                </div>
                {(o.discountCents || 0) > 0 && (
                  <div className="flex justify-between text-green-700">
                    <span>{o.promoCode || 'SG15'} (-15%)</span>
                    <span>-{fmtCents(o.discountCents)}</span>
                  </div>
                )}
                {o.paymentMethod === 'Card' && o.cardFeeCents > 0 && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Card payment fee</span>
                    <span>{fmtCents(o.cardFeeCents)}</span>
                  </div>
                )}
                {/* ERP: pass-through on top of the fare, 100% to the driver,
                    never part of the fare split. Shown only when charges exist. */}
                {(o.erpTotalCents || 0) > 0 && (
                  <>
                    <div className="flex justify-between">
                      <span className="text-gray-500">
                        ERP
                        {(o.erpCharges || []).map((c) => c.gantry_name).filter(Boolean).length > 0
                          ? ` (${[...new Set((o.erpCharges || []).map((c) => c.gantry_name).filter(Boolean))].join(', ')})`
                          : ''}
                      </span>
                      <span>+{fmtCents(o.erpTotalCents)}</span>
                    </div>
                    {(o.erpCharges || []).map((c, i) => (
                      <div key={i} className="flex justify-between text-xs text-gray-500 pl-3">
                        <span>
                          {c.gantry_name || 'ERP gantry'}
                          {c.crossed_at ? ` · ${formatDateTime(c.crossed_at)}` : ''}
                        </span>
                        <span>{fmtCents(c.amount_cents)}</span>
                      </div>
                    ))}
                  </>
                )}
                <div className="flex justify-between font-semibold">
                  <span>
                    {o.paymentMethod === 'Card'
                      ? 'Total paid'
                      : (o.erpTotalCents || 0) > 0 && isActive
                        ? 'Total due on delivery'
                        : 'Total paid'}
                  </span>
                  <span>
                    {o.paymentMethod === 'Card'
                      ? o.price !== null && o.price !== undefined
                        ? fmtDollars(o.price)
                        : fmtCents((o.discountedFareCents ?? o.fareCents) + (o.cardFeeCents || 0))
                      : o.price !== null && o.price !== undefined && (o.erpTotalCents || 0) === 0
                        ? fmtDollars(o.price)
                        : fmtCents((o.discountedFareCents ?? o.fareCents) + (o.cardFeeCents || 0) + (o.erpTotalCents || 0))}
                  </span>
                </div>
                {(o.erpTotalCents || 0) > 0 && (
                  <div className="text-xs text-gray-600 pt-1">
                    {o.paymentMethod === 'Card'
                      ? `Fare paid by card; ERP ${fmtCents(o.erpTotalCents)} due on delivery (cash).`
                      : `Pay ${fmtCents((o.discountedFareCents ?? o.fareCents) + (o.erpTotalCents || 0))} in cash on delivery (fare after discount ${fmtCents(o.discountedFareCents ?? o.fareCents)} + ERP ${fmtCents(o.erpTotalCents)}).`}
                  </div>
                )}
                {o.paymentMethod === 'Card' && (o.erpTotalCents || 0) > 0 && (
                  <div className="flex justify-between text-xs text-gray-600">
                    <span>ERP due on delivery (cash)</span>
                    <span>{fmtCents(o.erpTotalCents)}</span>
                  </div>
                )}
                {o.paymentMethod === 'Card' && (
                  <div className="text-xs text-gray-500 pt-1">
                    {o.cardBrand ? `Card · ${o.cardBrand}` : 'Card'}
                    {o.cardLast4 ? ` •••• ${o.cardLast4}` : ''}
                    {o.paymentReference ? ` · ${o.paymentReference}` : ''}
                  </div>
                )}
                {o.paymentMethod !== 'Card' && o.paymentReference && (
                  <div className="text-xs text-gray-500 pt-1">Ref: {o.paymentReference}</div>
                )}
                {o.status === 'cancelled' && (
                  <div className="text-xs text-gray-500 pt-1">
                    Cancelled{o.cancelledBy ? ` by ${o.cancelledBy}` : ''}
                    {o.cancelReason ? ` — ${o.cancelReason}` : ''}
                    {o.refundNeeded ? ' · Card refund needed' : ''}
                  </div>
                )}
              </div>

              <div className="mt-3 flex gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => onBookAgain?.(o)}
                  className="rounded-lg border border-brand-600 text-brand-700 px-3 py-2 text-sm font-semibold"
                >
                  Book again
                </button>
                {isActive && o.driverName && (
                  <button
                    type="button"
                    onClick={() => setTrackingSgNumber(o.sgNumber)}
                    className="rounded-lg bg-brand-600 text-white px-3 py-2 text-sm font-semibold"
                  >
                    Track driver
                  </button>
                )}
                {ACTIVE_STATUSES.includes(o.status) && o.status !== 'picked_up' && (
                  <button
                    type="button"
                    onClick={() => cancel(o)}
                    disabled={cancelling === o.sgNumber}
                    className="rounded-lg border border-red-300 text-red-600 px-3 py-2 text-sm font-semibold disabled:opacity-50"
                  >
                    {cancelling === o.sgNumber ? 'Cancelling…' : 'Cancel order'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setExpandedChat(expandedChat === o.sgNumber ? null : o.sgNumber)
                  }
                  className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700"
                >
                  {expandedChat === o.sgNumber ? 'Close chat' : 'Live Chat'}
                </button>
              </div>
            </div>

            {expandedChat === o.sgNumber && (
              <OrderChat order={o} onClose={() => setExpandedChat(null)} />
            )}
          </article>
          )
        })}
      </div>
    </div>
  )
}

// Full-screen live tracking view for one active order: large map, moving
// driver pin, dashed line to the next target, status + freshness lines.
// Polls every 5s while open (the list polls at 15s).
function TrackingView({ order: o, onClose, onRefresh }) {
  const isActive = ACTIVE_STATUSES.includes(o.status)
  const hasDriverPos = o.driverLat !== null && o.driverLat !== undefined
  const trackingLine = trackingLineFor(o.status)
  const freshnessLine = isActive && hasDriverPos ? driverUpdatedLine(o.driverLocUpdatedAt) : null
  const driverStale = isActive && hasDriverPos ? isDriverStale(o.driverLocUpdatedAt) : false
  const driverLabel = isActive && hasDriverPos ? driverFreshnessLabel(o.driverLocUpdatedAt) : null
  const points = useMemo(() => buildRoutePoints(o), [
    o.pickupLat, o.pickupLng, o.pickupAddress,
    o.dropoffLat, o.dropoffLng, o.dropoffAddress,
    JSON.stringify(o.stops || []),
  ])

  useEffect(() => {
    const t = setInterval(() => onRefresh(true).catch(() => {}), 5000)
    return () => clearInterval(t)
  }, [onRefresh])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50 bg-white overflow-y-auto">
      <div className="max-w-2xl mx-auto px-4 py-4 pb-10">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700"
          >
            ‹ Back
          </button>
          <div className="min-w-0">
            <div className="font-bold truncate">
              {o.sgNumber} · {statusLabel(o.status)}
            </div>
            {trackingLine && <div className="text-sm font-semibold text-orange-700">{trackingLine}</div>}
            {etaLine(o.trackingRoute, o.trackingRoute?.targetKind) && (
              <div className="text-sm font-bold text-blue-700">{etaLine(o.trackingRoute, o.trackingRoute?.targetKind)}</div>
            )}
          </div>
        </div>

        <div className="mt-3 rounded-xl bg-gray-50 px-3 py-2 text-sm">
          {o.driverName ? (
            <>
              <div className="font-semibold">Driver: {o.driverName}</div>
              <div className="text-gray-600">
                {[o.driverVehicle, o.driverPlate].filter(Boolean).join(' · ')}
                {o.driverPhone ? ` · ${o.driverPhone}` : ''}
              </div>
            </>
          ) : (
            <div className="font-semibold text-orange-700">Waiting for a driver…</div>
          )}
          {freshnessLine && <div className="text-xs text-gray-500 mt-1">{freshnessLine}</div>}
          {isActive && !hasDriverPos && (
            <div className="text-xs text-gray-500 mt-1">
              Live tracking will appear once the driver starts sharing their location.
            </div>
          )}
          <div className="text-xs text-gray-500 mt-1">Updates every 5 seconds while tracking.</div>
        </div>

        {(o.pickupLat !== null || o.dropoffLat !== null) && (
          <div className="mt-3">
            <RouteMap
              points={points}
              driverPos={isActive && hasDriverPos ? { lat: o.driverLat, lng: o.driverLng } : null}
              driverStale={driverStale}
              driverUpdatedLabel={driverLabel}
              nextTarget={nextTargetFor(o)}
              route={o.trackingRoute}
              driverLabel="Your driver"
              height={420}
            />
          </div>
        )}

        <div className="mt-3 space-y-1.5 text-sm">
          <div className="flex gap-2">
            <span className="text-green-600 font-bold">●</span>
            <span className="min-w-0">{composeAddress(o.pickupAddress, o.pickupLevel, o.pickupUnit)}</span>
          </div>
          <div className="flex gap-2">
            <span className="text-red-600 font-bold">●</span>
            <span className="min-w-0">{composeAddress(o.dropoffAddress, o.dropoffLevel, o.dropoffUnit)}</span>
          </div>
        </div>

        {(o.erpTotalCents || 0) > 0 && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-100 px-3 py-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-600">ERP</span>
              <span className="font-semibold">+{fmtCents(o.erpTotalCents)}</span>
            </div>
            <div className="text-xs text-gray-600 mt-1">
              {o.paymentMethod === 'Card'
                ? `Fare paid by card; ERP ${fmtCents(o.erpTotalCents)} due on delivery (cash).`
                : `Pay ${fmtCents((o.discountedFareCents ?? o.fareCents) + (o.erpTotalCents || 0))} in cash on delivery (fare after discount ${fmtCents(o.discountedFareCents ?? o.fareCents)} + ERP ${fmtCents(o.erpTotalCents)}).`}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function OrderChat({ order, onClose }) {
  const { sgNumber, status } = order
  // Stable reference fields (the order object itself is replaced on
  // every poll, so depend on these, not on the object identity).
  const orderId = order.id
  const sgId = order.sgId ?? null
  const [messages, setMessages] = useState([])
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [loading, setLoading] = useState(true)
  const bottomRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const data = await listMessages(getToken(), { id: orderId, sgId, sgNumber })
      const raw = Array.isArray(data.messages) ? data.messages : Array.isArray(data) ? data : []
      setMessages(raw.map(normMessage).filter(Boolean))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [orderId, sgId, sgNumber])

  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  const send = async (e) => {
    e.preventDefault()
    if (!body.trim() || sending) return
    setSending(true)
    setError('')
    try {
      await sendMessage(getToken(), { id: orderId, sgId, sgNumber }, body.trim())
      setBody('')
      await load()
    } catch (err) {
      setError(err.message)
    } finally {
      setSending(false)
    }
  }

  const isCancelled = status === 'cancelled'

  return (
    <div className="border-t border-gray-100 bg-gray-50 px-4 py-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-semibold">Live Chat — {sgNumber}</span>
        <button type="button" onClick={onClose} className="text-xs font-medium text-gray-500">
          Close
        </button>
      </div>
      <div className="max-h-64 overflow-y-auto nice-scroll space-y-2 pr-1">
        {loading && <div className="text-sm text-gray-500">Loading messages…</div>}
        {!loading && messages.length === 0 && (
          <div className="text-sm text-gray-500">No messages yet. Say hello to your driver.</div>
        )}
        {messages.map((m, i) => (
          <div
            key={m.id || i}
            className={`flex ${m.sender === 'customer' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                m.sender === 'customer'
                  ? 'bg-brand-600 text-white'
                  : 'bg-white border border-gray-200 text-gray-900'
              }`}
            >
              {m.body}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>
      {error && <div className="text-sm text-red-600 mt-2">{error}</div>}
      {isCancelled ? (
        <div className="text-sm text-gray-500 mt-2">This order is cancelled — chat is closed.</div>
      ) : (
        <form onSubmit={send} className="mt-2 flex gap-2">
          <input
            type="text"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Message the driver…"
            maxLength={500}
            className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
          />
          <button
            type="submit"
            disabled={sending || !body.trim()}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            Send
          </button>
        </form>
      )}
    </div>
  )
}
