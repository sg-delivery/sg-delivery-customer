import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AddressField from './AddressField'
import RouteMap from './RouteMap'
import NearbyDriversMap from './NearbyDriversMap'
import {
  getQuote,
  createOrder,
  startHitPayPayment,
  getPaymentGatewayStatus,
  getToken,
  normQuote,
  normSgNumber,
  searchAddress,
  normAddressResult,
  listSavedAddresses,
  saveSavedAddress,
  deleteSavedAddress,
  listNearbyDrivers,
  normNearbyDriver,
} from './api'
import {
  ADDONS,
  SPEED_DESCRIPTIONS,
  SPEED_LABELS,
  SPEED_MULTIPLIERS,
  VEHICLES,
  composeUnit,
  expiryValid,
  fmtCents,
  formatCardNumber,
  formatExpiry,
  luhnCheck,
  roundTo10,
} from './utils'

const EMPTY_ADDR = () => ({ address: '', lat: null, lng: null, level: '', unit: '' })
// Singapore centre — last-resort coordinates when a typed address cannot be
// located at all, so a booking entered exactly as typed can still be placed.
const SG_CENTRE = { lat: 1.3521, lng: 103.8198 }

function toApiAddress(a) {
  return {
    address: a.address,
    lat: a.lat,
    lng: a.lng,
    unit: composeUnit(a.level, a.unit),
  }
}

// One-shot geocode attempt for a typed address with no coordinates yet.
// Returns {lat, lng} from the first suggestion, or null.
async function tryGeocode(address) {
  try {
    const data = await searchAddress(address)
    const raw = Array.isArray(data.results) ? data.results : Array.isArray(data) ? data : []
    const first = raw.map(normAddressResult).find((r) => r && r.lat !== null && r.lng !== null)
    return first ? { lat: first.lat, lng: first.lng } : null
  } catch {
    return null
  }
}

export default function Booking({ customer, onOrderPlaced, prefill, onPrefillApplied }) {
  const [pickup, setPickup] = useState(EMPTY_ADDR())
  const [stops, setStops] = useState([])
  const [dropoff, setDropoff] = useState(EMPTY_ADDR())
  const [senderName, setSenderName] = useState('')
  const [senderPhone, setSenderPhone] = useState('')
  const [recipientName, setRecipientName] = useState('')
  const [recipientPhone, setRecipientPhone] = useState('')
  const [itemNotes, setItemNotes] = useState('')
  const [itemCategory, setItemCategory] = useState('non_food')
  const [vehicle, setVehicle] = useState('car')
  const [speed, setSpeed] = useState('regular')
  const [addons, setAddons] = useState([])
  const [payment, setPayment] = useState('Cash')
  const [promoCode, setPromoCode] = useState('')
  const [supplierPay, setSupplierPay] = useState(null) // {orderId, token} Pay by Supplier
  const [scheduleType, setScheduleType] = useState('now')
  const [scheduledAt, setScheduledAt] = useState('')
  const [itemLengthCm, setItemLengthCm] = useState('')
  const [itemWidthCm, setItemWidthCm] = useState('')
  const [itemHeightCm, setItemHeightCm] = useState('')
  const [itemWeightKg, setItemWeightKg] = useState('')
  const [pickupWindowStart, setPickupWindowStart] = useState('')
  const [pickupWindowEnd, setPickupWindowEnd] = useState('')
  const [deliveryWindowStart, setDeliveryWindowStart] = useState('')
  const [deliveryWindowEnd, setDeliveryWindowEnd] = useState('')
  const [cardNumber, setCardNumber] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardName, setCardName] = useState('')
  const [cardCvc, setCardCvc] = useState('')
  const [quote, setQuote] = useState(null)
  const [quoteLoading, setQuoteLoading] = useState(false)
  const [quoteError, setQuoteError] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [hitpayConnected, setHitpayConnected] = useState(false)
  const [confirmation, setConfirmation] = useState(null)
  const [savedAddresses, setSavedAddresses] = useState([])
  const [nearbyDrivers, setNearbyDrivers] = useState([])
  const geocodedRef = useRef({})

  // Saved addresses (Home / Office / regular drop-offs), loaded once.
  // A failed load never blocks booking — the chips simply stay hidden.
  const loadSavedAddresses = useCallback(async () => {
    try {
      const d = await listSavedAddresses(getToken())
      setSavedAddresses(Array.isArray(d.addresses) ? d.addresses : [])
    } catch {
      // Leave the list as it is.
    }
  }, [])

  useEffect(() => {
    loadSavedAddresses()
  }, [loadSavedAddresses])

  // Drivers near you — on-duty drivers with a fresh position, refreshed
  // every 15s while the booking tab is open. A failed load is swallowed
  // silently: booking never blocks on it.
  const loadNearbyDrivers = useCallback(async () => {
    try {
      const d = await listNearbyDrivers(getToken())
      const rows = Array.isArray(d.drivers) ? d.drivers : []
      setNearbyDrivers(rows.map(normNearbyDriver).filter(Boolean))
    } catch {
      // Leave the list as it is.
    }
  }, [])

  useEffect(() => {
    loadNearbyDrivers()
    const t = setInterval(loadNearbyDrivers, 15000)
    return () => clearInterval(t)
  }, [loadNearbyDrivers])

  // Prefill sender from the signed-in account (editable).
  useEffect(() => {
    if (customer) {
      setSenderName((v) => v || customer.name || '')
      setSenderPhone((v) => v || customer.phone || '')
    }
  }, [customer])

  useEffect(() => {
    let alive = true
    getPaymentGatewayStatus()
      .then((d) => {
        if (alive) setHitpayConnected(Boolean(d.hitpayConnected))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  // Resolve typed addresses (no coords yet) to coordinates once, so the
  // fare can be quoted for an address entered exactly as typed.
  const resolveCoords = useCallback(async (addr, key) => {
    if (!addr.address?.trim() || (addr.lat !== null && addr.lng !== null)) return addr
    const cacheKey = `${key}:${addr.address.trim().toLowerCase()}`
    if (geocodedRef.current[cacheKey] !== undefined) {
      const hit = geocodedRef.current[cacheKey]
      return hit ? { ...addr, ...hit } : addr
    }
    const found = await tryGeocode(addr.address.trim())
    geocodedRef.current[cacheKey] = found
    return found ? { ...addr, ...found } : addr
  }, [])

  const routeReady = useMemo(
    () => pickup.address.trim().length > 0 && dropoff.address.trim().length > 0,
    [pickup.address, dropoff.address],
  )

  // Live quote whenever the route / vehicle / speed / add-ons change.
  useEffect(() => {
    if (!routeReady) {
      setQuote(null)
      setQuoteError('')
      return
    }
    let alive = true
    const t = setTimeout(async () => {
      setQuoteLoading(true)
      setQuoteError('')
      try {
        const [p, d] = await Promise.all([
          resolveCoords(pickup, 'pickup'),
          resolveCoords(dropoff, 'dropoff'),
        ])
        const resolvedStops = []
        for (let i = 0; i < stops.length; i++) {
          resolvedStops.push(await resolveCoords(stops[i], `stop${i}`))
        }
        const withFallback = (a) =>
          a.lat !== null && a.lng !== null ? a : { ...a, ...SG_CENTRE }
        const body = {
          pickup: toApiAddress(withFallback(p)),
          stops: resolvedStops.map((s) => toApiAddress(withFallback(s))),
          dropoff: toApiAddress(withFallback(d)),
          vehicle,
          addons,
          speed,
          promoCode: promoCode.trim(),
        }
        const data = await getQuote(body)
        if (alive) setQuote(normQuote(data))
      } catch (err) {
        if (alive) {
          setQuote(null)
          setQuoteError(err.message)
        }
      } finally {
        if (alive) setQuoteLoading(false)
      }
    }, 400)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [routeReady, pickup, dropoff, stops, vehicle, addons, speed, promoCode, resolveCoords])

  // Speed-picker live prices, derived from the quoted fare for the selected
  // speed (SPEC §6 multipliers; the server recomputes the real fare on book).
  const speedPrices = useMemo(() => {
    if (!quote) return null
    const selectedMult = SPEED_MULTIPLIERS[speed] || 1
    const regularFare = Math.round(quote.fareCents / selectedMult)
    const out = {}
    for (const [k, mult] of Object.entries(SPEED_MULTIPLIERS)) {
      const full = k === 'regular' ? regularFare : roundTo10(regularFare * mult)
      out[k] = quote.discountCents > 0 ? full - Math.round(full * 0.15) : full
    }
    return out
  }, [quote, speed])

  const cardFeeCents = useMemo(() => {
    if (payment !== 'Card' || !quote) return 0
    // Authoritative when the quote was fetched for a card order; otherwise
    // derive from the fare: round(2.8% x fare) + S$0.50.
    if (quote.cardFeeCents) return quote.cardFeeCents
    return Math.round((quote.discountedFareCents ?? quote.fareCents) * 0.028) + 50
  }, [payment, quote])

  const totalCents = useMemo(() => {
    if (!quote) return 0
    if (payment === 'Card') return quote.totalCents
    return quote.totalCashCents ?? quote.discountedFareCents ?? quote.fareCents
  }, [quote, payment, cardFeeCents])

  const mapPoints = useMemo(() => {
    const pts = []
    if (pickup.lat !== null && pickup.lng !== null)
      pts.push({ lat: pickup.lat, lng: pickup.lng, label: pickup.address, kind: 'pickup' })
    stops.forEach((s, i) => {
      if (s.lat !== null && s.lng !== null)
        pts.push({ lat: s.lat, lng: s.lng, label: s.address, kind: 'stop' })
    })
    if (dropoff.lat !== null && dropoff.lng !== null)
      pts.push({ lat: dropoff.lat, lng: dropoff.lng, label: dropoff.address, kind: 'dropoff' })
    return pts
  }, [pickup, stops, dropoff])

  const swap = () => {
    setPickup(dropoff)
    setDropoff(pickup)
  }

  const addStop = () => {
    if (stops.length < 3) setStops([...stops, EMPTY_ADDR()])
  }

  const removeStop = (i) => setStops(stops.filter((_, idx) => idx !== i))

  const updateStop = (i, value) =>
    setStops(stops.map((s, idx) => (idx === i ? value : s)))

  const toggleAddon = (key) =>
    setAddons(addons.includes(key) ? addons.filter((a) => a !== key) : [...addons, key])

  const resetForm = () => {
    setPickup(EMPTY_ADDR())
    setStops([])
    setDropoff(EMPTY_ADDR())
    setRecipientName('')
    setRecipientPhone('')
    setItemNotes('')
    setVehicle('car')
    setSpeed('regular')
    setAddons([])
    setPayment('Cash')
    setSupplierPay(null)
    setScheduleType('now')
    setScheduledAt('')
    setCardNumber('')
    setCardExpiry('')
    setCardName('')
    setCardCvc('')
    setQuote(null)
    setConfirmation(null)
  }

  // "Book again": fill the form from a past order, once per prefill.
  // The order is only created when the customer confirms the booking as
  // normal. Notes are never prefilled — booking notes do not round-trip.
  useEffect(() => {
    if (!prefill) return
    resetForm()
    if (prefill.pickup) setPickup({ ...EMPTY_ADDR(), ...prefill.pickup })
    if (prefill.dropoff) setDropoff({ ...EMPTY_ADDR(), ...prefill.dropoff })
    if (Array.isArray(prefill.stops)) {
      setStops(prefill.stops.map((s) => ({ ...EMPTY_ADDR(), ...s })))
    }
    if (prefill.vehicle && VEHICLES.some((v) => v.key === prefill.vehicle)) {
      setVehicle(prefill.vehicle)
    }
    if (prefill.speed && SPEED_MULTIPLIERS[prefill.speed] !== undefined) {
      setSpeed(prefill.speed)
    }
    // Supplier prefill link: recipient + item/payment note auto-written.
    if (prefill.senderName) setSenderName(prefill.senderName)
    if (prefill.senderPhone) setSenderPhone(prefill.senderPhone)
    if (prefill.recipientName) setRecipientName(prefill.recipientName)
    if (prefill.recipientPhone) setRecipientPhone(prefill.recipientPhone)
    if (prefill.item || prefill.notes) {
      setItemNotes([prefill.item, prefill.notes].filter(Boolean).join(' — '))
    }
    // Pay by Supplier: only from a PayLater Book-delivery link carrying
    // the one-time order token. Auto-select it; fare auto-deducts from
    // the supplier's PayLater payout after booking is confirmed.
    if (prefill.paylaterOrderId && prefill.paylaterToken) {
      setSupplierPay({ orderId: prefill.paylaterOrderId, token: prefill.paylaterToken })
      setPayment('Supplier')
    }
    onPrefillApplied?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill])

  const buildBookingBody = async () => {
    const [p, d] = await Promise.all([
      resolveCoords(pickup, 'pickup'),
      resolveCoords(dropoff, 'dropoff'),
    ])
    const resolvedStops = []
    for (let i = 0; i < stops.length; i++) {
      resolvedStops.push(await resolveCoords(stops[i], `stop${i}`))
    }
    const withFallback = (a) =>
      a.lat !== null && a.lng !== null ? a : { ...a, ...SG_CENTRE }
    const body = {
      pickup: toApiAddress(withFallback(p)),
      stops: resolvedStops.map((s) => toApiAddress(withFallback(s))),
      dropoff: toApiAddress(withFallback(d)),
      vehicle,
      addons,
      senderName: senderName.trim(),
      senderPhone: senderPhone.trim(),
      recipientName: recipientName.trim(),
      recipientPhone: recipientPhone.trim(),
      paymentMethod: payment,
      promoCode: promoCode.trim(),
      ...(payment === 'Supplier' && supplierPay
        ? { paylaterOrderId: supplierPay.orderId, paylaterToken: supplierPay.token }
        : {}),
      scheduleType,
      scheduledAt:
        scheduleType === 'later' && scheduledAt ? new Date(scheduledAt).toISOString() : '',
      itemType: itemNotes.trim().slice(0, 500) || 'Parcel',
      itemCategory,
      itemLengthCm: itemLengthCm.trim(),
      itemWidthCm: itemWidthCm.trim(),
      itemHeightCm: itemHeightCm.trim(),
      itemWeightKg: itemWeightKg.trim(),
      pickupWindowStart: pickupWindowStart ? new Date(pickupWindowStart).toISOString() : '',
      pickupWindowEnd: pickupWindowEnd ? new Date(pickupWindowEnd).toISOString() : '',
      deliveryWindowStart: deliveryWindowStart ? new Date(deliveryWindowStart).toISOString() : '',
      deliveryWindowEnd: deliveryWindowEnd ? new Date(deliveryWindowEnd).toISOString() : '',
      speed,
      customerToken: getToken(),
    }
    // Level/unit are part of the address objects in the artifact's schema;
    // also send them flat for servers that read them that way.
    body.pickupLevel = p.level || ''
    body.pickupUnit = p.unit || ''
    body.dropoffLevel = d.level || ''
    body.dropoffUnit = d.unit || ''
    return body
  }

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!pickup.address.trim()) return setError('Enter a pickup address.')
    if (!dropoff.address.trim()) return setError('Enter a drop-off address.')
    if (!senderName.trim() || !senderPhone.trim())
      return setError('Sender name and contact number are required.')
    if (!recipientName.trim() || !recipientPhone.trim())
      return setError('Recipient name and contact number are required.')
    if (scheduleType === 'later' && !scheduledAt)
      return setError('Choose a pick-up date and time for a scheduled booking.')
    if (scheduleType === 'later' && new Date(scheduledAt) <= new Date())
      return setError('The scheduled pick-up time must be in the future.')
    for (const [value, label, max] of [[itemLengthCm,'length',1000],[itemWidthCm,'width',1000],[itemHeightCm,'height',1000],[itemWeightKg,'weight',10000]]) {
      if (value.trim() && (!Number.isFinite(Number(value)) || Number(value) <= 0 || Number(value) > max))
        return setError(`Enter a valid item ${label}, or leave it blank.`)
    }
    for (const [start,end,label] of [[pickupWindowStart,pickupWindowEnd,'pickup'],[deliveryWindowStart,deliveryWindowEnd,'delivery']]) {
      if (Boolean(start) !== Boolean(end)) return setError(`Choose both ${label} window times, or leave both blank.`)
      if (start && new Date(end) <= new Date(start)) return setError(`The ${label} window end must be after its start.`)
    }
    if (pickupWindowStart && deliveryWindowEnd && new Date(deliveryWindowEnd) < new Date(pickupWindowStart))
      return setError('The delivery window cannot end before the pickup window starts.')
    if (promoCode.trim() && quote?.promoMessage) return setError(quote.promoMessage + ' Remove the code to book without discount.')
    let card = null
    if (payment === 'Card' && !hitpayConnected) {
      const digits = cardNumber.replace(/\D/g, '')
      if (!luhnCheck(digits)) return setError('Enter a valid card number.')
      if (!expiryValid(cardExpiry)) return setError('Enter a valid card expiry (MM/YY).')
      if (!cardName.trim()) return setError('Enter the name on the card.')
      if (!/^\d{3,4}$/.test(cardCvc.trim())) return setError('Enter the 3–4 digit CVC.')
      card = {
        cardNumber: digits,
        cardExpiry: cardExpiry.trim(),
        cardName: cardName.trim(),
        cardCvc: cardCvc.trim(),
      }
    }

    setBusy(true)
    try {
      const body = await buildBookingBody()
      if (payment === 'Card' && hitpayConnected) {
        // HitPay hosted checkout: park the booking server-side and redirect.
        const redirectUrl = `${window.location.origin}${window.location.pathname}?hitpay_return=1`
        const data = await startHitPayPayment({ ...body, redirectUrl })
        if (!data.checkoutUrl || !data.paymentRequestId) {
          throw new Error('HitPay did not return a checkout link. Please try again.')
        }
        sessionStorage.setItem('sgdc_hitpay', data.paymentRequestId)
        window.location.href = data.checkoutUrl
        return
      }
      const data = await createOrder(card ? { ...body, ...card } : body)
      const sg = normSgNumber(data)
      const total =
        data.totalCents ?? data.total_cents ?? (data.price !== undefined && data.price !== null
          ? Math.round(data.price * 100)
          : totalCents)
      setConfirmation({ sgNumber: sg, totalCents: total })
      onOrderPlaced?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (confirmation) {
    return (
      <div className="max-w-md mx-auto px-4 py-10">
        <div className="rounded-2xl bg-white border border-gray-200 p-6 text-center shadow-sm">
          <div className="mx-auto w-14 h-14 rounded-full bg-green-100 flex items-center justify-center text-2xl text-green-600 font-bold">
            ✓
          </div>
          <h2 className="text-xl font-bold mt-4">Booking confirmed</h2>
          <p className="text-gray-600 mt-1">
            Your delivery is booked and searching for a driver.
          </p>
          <div className="mt-5 rounded-lg bg-gray-50 px-4 py-3 text-left space-y-1">
            <div className="flex justify-between">
              <span className="text-gray-500 text-sm">Order</span>
              <span className="font-bold">{confirmation.sgNumber || '—'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500 text-sm">Total paid</span>
              <span className="font-bold">{fmtCents(confirmation.totalCents)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500 text-sm">Payment</span>
              <span className="font-semibold">{payment === 'Supplier' ? 'Pay by Supplier' : payment}</span>
            </div>
          </div>
          <div className="mt-6 space-y-2">
            <button
              type="button"
              onClick={() => {
                resetForm()
                onOrderPlaced?.('orders')
              }}
              className="w-full rounded-lg bg-brand-600 py-3 font-semibold text-white"
            >
              View My Orders
            </button>
            <button
              type="button"
              onClick={resetForm}
              className="w-full rounded-lg border border-gray-300 bg-white py-3 font-semibold text-gray-700"
            >
              Book another delivery
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="pb-24">
      {/* Orange band with white route card overlapping */}
      <div className="bg-brand-600 px-4 pt-5 pb-16">
        <h1 className="text-white text-lg font-bold">Book a delivery</h1>
        <p className="text-orange-100 text-sm">Fast, reliable delivery across Singapore.</p>
      </div>

      <div className="px-4 -mt-12 max-w-2xl mx-auto">
        <div className="rounded-2xl bg-white shadow-md border border-gray-100 p-4">
          {/* Route: pickup ring / dashed connector / drop-off pin */}
          <div className="flex gap-3">
            <div className="flex flex-col items-center pt-2">
              <div className="w-4 h-4 rounded-full border-[3px] border-green-600 bg-white" />
              <div className="w-px flex-1 border-l-2 border-dashed border-gray-300 my-1 min-h-[24px]" />
              {stops.map((_, i) => (
                <div key={i} className="flex flex-col items-center">
                  <div className="w-3 h-3 rounded-full bg-brand-500" />
                  <div className="w-px flex-1 border-l-2 border-dashed border-gray-300 my-1 min-h-[16px]" />
                </div>
              ))}
              <div className="w-4 h-4 rounded-full bg-red-600 border-2 border-white shadow" />
            </div>
            <div className="flex-1 space-y-3 min-w-0">
              <AddressField
                label="Pickup"
                value={pickup}
                onChange={setPickup}
                placeholder="Where to pick up"
              />
              <SavedAddressPicker
                value={pickup}
                onChange={setPickup}
                saved={savedAddresses}
                onSaved={loadSavedAddresses}
              />
              <LevelUnitRow value={pickup} onChange={setPickup} />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">Sender name</label>
                  <input
                    type="text"
                    value={senderName}
                    onChange={(e) => setSenderName(e.target.value)}
                    placeholder="Sender name"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">Sender contact</label>
                  <input
                    type="tel"
                    value={senderPhone}
                    onChange={(e) => setSenderPhone(e.target.value)}
                    placeholder="Contact number"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
                  />
                </div>
              </div>

              {stops.map((s, i) => (
                <div key={i} className="rounded-lg border border-dashed border-gray-300 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-gray-500">Stop {i + 1}</span>
                    <button
                      type="button"
                      onClick={() => removeStop(i)}
                      className="text-xs font-medium text-red-600"
                    >
                      Remove
                    </button>
                  </div>
                  <AddressField
                    label={`Stop ${i + 1}`}
                    value={s}
                    onChange={(v) => updateStop(i, v)}
                    placeholder="Stop address"
                  />
                  <LevelUnitRow value={s} onChange={(v) => updateStop(i, v)} />
                </div>
              ))}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={swap}
                  className="text-xs font-semibold text-brand-600 border border-brand-600 rounded-full px-3 py-1.5"
                >
                  Swap
                </button>
                {stops.length < 3 && (
                  <button
                    type="button"
                    onClick={addStop}
                    className="text-xs font-semibold text-brand-600 border border-brand-600 rounded-full px-3 py-1.5"
                  >
                    + Add a stop
                  </button>
                )}
              </div>

              <AddressField
                label="Drop-off"
                value={dropoff}
                onChange={setDropoff}
                placeholder="Where to drop off"
                alwaysOfferTyped
              />
              <SavedAddressPicker
                value={dropoff}
                onChange={setDropoff}
                saved={savedAddresses}
                onSaved={loadSavedAddresses}
              />
              <LevelUnitRow value={dropoff} onChange={setDropoff} />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">Recipient name</label>
                  <input
                    type="text"
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    placeholder="Recipient name"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">Recipient contact</label>
                  <input
                    type="tel"
                    value={recipientPhone}
                    onChange={(e) => setRecipientPhone(e.target.value)}
                    placeholder="Contact number"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Food / Non-Food category — driver filter (2026-12-23) */}
          <div>
            <div className="text-sm font-bold mb-1.5">Item category</div>
            <div className="grid grid-cols-2 gap-2">
              {[['non_food', '📦 Non-Food'], ['food', '🍔 Food']].map(([v, label]) => (
                <button key={v} type="button" onClick={() => setItemCategory(v)}
                  className={`rounded-xl border-2 py-2.5 text-sm font-bold ${itemCategory === v ? 'border-amber-400 bg-amber-50 text-amber-800' : 'border-gray-200 bg-white text-gray-600'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {/* Item / driver note — auto-filled from a supplier order link */}
          <div className="mt-4">
            <label className="block text-xs font-semibold text-gray-500 mb-1">
              Item / note for driver
            </label>
            <textarea
              value={itemNotes}
              onChange={(e) => setItemNotes(e.target.value)}
              placeholder="e.g. 10 bottles liquor — collect cash / check ID 18+"
              rows={2}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
            />
          </div>


          {/* Optional parcel size / weight / time windows */}
          <div className="mt-4 rounded-xl border border-gray-200 p-3">
            <div className="text-sm font-bold">Item size, weight & time window <span className="font-normal text-gray-500">(optional)</span></div>
            <div className="mt-2 grid grid-cols-4 gap-2">
              {[['Length cm',itemLengthCm,setItemLengthCm],['Width cm',itemWidthCm,setItemWidthCm],['Height cm',itemHeightCm,setItemHeightCm],['Weight kg',itemWeightKg,setItemWeightKg]].map(([label,value,setter]) => (
                <div key={label}>
                  <label className="block text-xs font-semibold text-gray-500 mb-1">{label}</label>
                  <input type="number" min="0" step="0.01" inputMode="decimal" value={value} onChange={(e)=>setter(e.target.value)} placeholder="—" className="w-full rounded-lg border border-gray-300 px-2 py-2 text-sm outline-none focus:border-brand-500" />
                </div>
              ))}
            </div>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-1">Pickup window</label>
                <div className="grid grid-cols-2 gap-2">
                  <input aria-label="Pickup window start" type="datetime-local" value={pickupWindowStart} onChange={(e)=>setPickupWindowStart(e.target.value)} className="w-full rounded-lg border border-gray-300 px-2 py-2 text-sm outline-none focus:border-brand-500" />
                  <input aria-label="Pickup window end" type="datetime-local" value={pickupWindowEnd} onChange={(e)=>setPickupWindowEnd(e.target.value)} className="w-full rounded-lg border border-gray-300 px-2 py-2 text-sm outline-none focus:border-brand-500" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 mb-1">Delivery window</label>
                <div className="grid grid-cols-2 gap-2">
                  <input aria-label="Delivery window start" type="datetime-local" value={deliveryWindowStart} onChange={(e)=>setDeliveryWindowStart(e.target.value)} className="w-full rounded-lg border border-gray-300 px-2 py-2 text-sm outline-none focus:border-brand-500" />
                  <input aria-label="Delivery window end" type="datetime-local" value={deliveryWindowEnd} onChange={(e)=>setDeliveryWindowEnd(e.target.value)} className="w-full rounded-lg border border-gray-300 px-2 py-2 text-sm outline-none focus:border-brand-500" />
                </div>
              </div>
            </div>
            <p className="mt-1 text-xs text-gray-500">Leave blank if not sure. Driver will see what you enter.</p>
          </div>

          {/* Schedule */}
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setScheduleType('now')}
              className={`rounded-full px-4 py-2 text-sm font-semibold ${
                scheduleType === 'now'
                  ? 'bg-brand-600 text-white'
                  : 'bg-gray-100 text-gray-700'
              }`}
            >
              Pick-up now
            </button>
            <button
              type="button"
              onClick={() => setScheduleType('later')}
              className={`rounded-full px-4 py-2 text-sm font-semibold ${
                scheduleType === 'later'
                  ? 'bg-brand-600 text-white'
                  : 'bg-gray-100 text-gray-700'
              }`}
            >
              Schedule for later
            </button>
          </div>
          {scheduleType === 'later' && (
            <input
              type="datetime-local"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
              className="mt-2 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
            />
          )}

          {/* Route map */}
          {mapPoints.length > 0 && (
            <div className="mt-4">
              <RouteMap points={mapPoints} height={220} />
            </div>
          )}

          {/* Drivers near you */}
          <div className="mt-4">
            <h3 className="text-sm font-bold mb-2">Drivers near you</h3>
            {nearbyDrivers.length > 0 ? (
              <NearbyDriversMap
                drivers={nearbyDrivers}
                pickup={
                  pickup.lat !== null && pickup.lng !== null
                    ? { lat: pickup.lat, lng: pickup.lng }
                    : null
                }
                height={220}
              />
            ) : (
              <div className="text-sm text-gray-500">
                No drivers nearby right now — your order will still go out to drivers when you book.
              </div>
            )}
          </div>
        </div>

        {/* Available vehicles */}
        <div className="mt-5">
          <h2 className="text-base font-bold mb-2">Available vehicles</h2>
          <div className="grid grid-cols-2 gap-2">
            {VEHICLES.map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => setVehicle(v.key)}
                className={`rounded-xl border p-3 text-left ${
                  vehicle === v.key
                    ? 'border-brand-600 bg-orange-50 ring-1 ring-brand-600'
                    : 'border-gray-200 bg-white'
                }`}
              >
                <div className="font-semibold text-sm">{v.label}</div>
                {v.note && <div className="text-xs text-gray-500">{v.note}</div>}
                <div className="text-xs text-gray-500 mt-1">from {fmtCents(v.base)}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Delivery speed — directly under Available vehicles, with live prices */}
        <div className="mt-5">
          <h2 className="text-base font-bold mb-2">Delivery speed</h2>
          <div className="space-y-2">
            {['priority', 'regular', 'pooling'].map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setSpeed(k)}
                className={`w-full rounded-xl border p-3 flex items-center justify-between text-left ${
                  speed === k
                    ? 'border-brand-600 bg-orange-50 ring-1 ring-brand-600'
                    : 'border-gray-200 bg-white'
                }`}
              >
                <div>
                  <div className="font-semibold text-sm">
                    {SPEED_LABELS[k]} · {SPEED_MULTIPLIERS[k].toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0')}×
                  </div>
                  <div className="text-xs text-gray-500">{SPEED_DESCRIPTIONS[k]}</div>
                </div>
                <div className="font-bold text-sm">
                  {speedPrices ? fmtCents(speedPrices[k]) : quoteLoading ? '…' : '—'}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Add-ons */}
        <div className="mt-5">
          <h2 className="text-base font-bold mb-2">Add-ons</h2>
          <div className="grid grid-cols-2 gap-2">
            {ADDONS.map((a) => (
              <button
                key={a.key}
                type="button"
                onClick={() => toggleAddon(a.key)}
                className={`rounded-xl border p-3 text-left text-sm ${
                  addons.includes(a.key)
                    ? 'border-brand-600 bg-orange-50 ring-1 ring-brand-600'
                    : 'border-gray-200 bg-white'
                }`}
              >
                <span className="font-semibold">{a.label}</span>
                <span className="text-gray-500"> · +{fmtCents(a.feeCents)}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Payment */}
        <div className="mt-5 rounded-2xl bg-white border border-gray-200 p-4">
          <h2 className="text-base font-bold mb-2">Payment</h2>
          <div className={`grid gap-2 ${supplierPay ? 'grid-cols-2' : 'grid-cols-3'}`}>
            {(supplierPay ? ['Cash', 'Card', 'Wallet', 'Supplier'] : ['Cash', 'Card', 'Wallet']).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setPayment(m)}
                className={`rounded-lg border py-2.5 text-sm font-semibold ${
                  payment === m
                    ? 'border-brand-600 bg-orange-50 text-brand-700'
                    : 'border-gray-200 text-gray-700'
                }`}
              >
                {m === 'Supplier' ? 'Pay by Supplier' : m}
              </button>
            ))}
          </div>

          {payment === 'Supplier' && supplierPay && (
            <p className="text-xs text-gray-600 mt-3">
              Pay by Supplier: no cash/card now — the delivery fare is automatically
              deducted from the supplier&apos;s PayLater payout.
            </p>
          )}
          {payment === 'Card' && hitpayConnected && (
            <p className="text-xs text-gray-600 mt-3">
              You will be redirected to HitPay secure checkout to pay by card.
            </p>
          )}
          {payment === 'Card' && !hitpayConnected && (
            <div className="mt-3 space-y-2">
              <input
                type="text"
                inputMode="numeric"
                value={cardNumber}
                onChange={(e) => setCardNumber(formatCardNumber(e.target.value))}
                placeholder="Card number"
                autoComplete="cc-number"
                className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm outline-none focus:border-brand-500"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  value={cardExpiry}
                  onChange={(e) => setCardExpiry(formatExpiry(e.target.value))}
                  placeholder="MM/YY"
                  autoComplete="cc-exp"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm outline-none focus:border-brand-500"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  value={cardCvc}
                  onChange={(e) => setCardCvc(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="CVC"
                  autoComplete="cc-csc"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm outline-none focus:border-brand-500"
                />
              </div>
              <input
                type="text"
                value={cardName}
                onChange={(e) => setCardName(e.target.value)}
                placeholder="Name on card"
                autoComplete="cc-name"
                className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm outline-none focus:border-brand-500"
              />
              <p className="text-xs text-gray-500">
                Only the card brand and last 4 digits are recorded. The full number and CVC are
                never stored.
              </p>
            </div>
          )}

          <div className="mt-4">
            <label className="block text-xs font-semibold text-gray-500 mb-1">Promotion code</label>
            <input type="text" value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} placeholder="SG15" autoCapitalize="characters" className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm uppercase outline-none focus:border-brand-500" />
            {quote?.promoMessage && <div className="mt-1 text-xs font-semibold text-red-600">{quote.promoMessage}</div>}
            {quote?.discountCents > 0 && <div className="mt-1 text-xs font-semibold text-green-700">{quote.promoCode || 'SG15'} applied: 15% off delivery fare.</div>}
          </div>
          {/* Fare breakdown */}
          <div className="mt-4 space-y-1 text-sm">
            {quoteLoading && <div className="text-gray-500">Calculating fare…</div>}
            {quoteError && <div className="text-red-600">{quoteError}</div>}
            {quote && (
              <>
                <div className="flex justify-between">
                  <span className="text-gray-500">Delivery fare</span>
                  <span className="font-semibold">{fmtCents(quote.fareCents)}</span>
                </div>
                {quote.discountCents > 0 && (
                  <div className="flex justify-between text-green-700">
                    <span>{quote.promoCode || 'SG15'} (-15%)</span>
                    <span className="font-semibold">-{fmtCents(quote.discountCents)}</span>
                  </div>
                )}
                {payment === 'Card' && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Card payment fee (2.8% + $0.50)</span>
                    <span className="font-semibold">{fmtCents(cardFeeCents)}</span>
                  </div>
                )}
                {quote.distanceKm > 0 && (
                  <div className="flex justify-between">
                    <span className="text-gray-500">Distance</span>
                    <span className="font-semibold">{quote.distanceKm.toFixed(1)} km</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-gray-100 pt-1">
                  <span className="font-semibold">Total</span>
                  <span className="font-bold text-base">{fmtCents(totalCents)}</span>
                </div>
              </>
            )}
            {!quote && !quoteLoading && !quoteError && (
              <div className="text-gray-500">Enter pickup and drop-off addresses to see the fare.</div>
            )}
          </div>

          {error && (
            <div className="mt-3 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={busy || !quote}
            className="mt-4 w-full rounded-lg bg-brand-600 py-3.5 text-base font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {busy
              ? 'Booking…'
              : quote
                ? `Book delivery · ${fmtCents(totalCents)}`
                : 'Book delivery'}
          </button>
        </div>
      </div>
    </form>
  )
}

function LevelUnitRow({ value, onChange }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <div>
        <label className="block text-xs font-semibold text-gray-500 mb-1">Level</label>
        <input
          type="text"
          value={value.level || ''}
          onChange={(e) => onChange({ ...value, level: e.target.value })}
          placeholder="Level"
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
        />
      </div>
      <div>
        <label className="block text-xs font-semibold text-gray-500 mb-1">Unit number</label>
        <input
          type="text"
          value={value.unit || ''}
          onChange={(e) => onChange({ ...value, unit: e.target.value })}
          placeholder="Unit"
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
        />
      </div>
    </div>
  )
}

// Saved addresses for one address field: tap a chip to fill the field
// (address + level + unit + coordinates), or save the current address
// under a label (Home / Office / a custom label). The list is loaded once
// by Booking and shared by the pickup and drop-off fields.
function SavedAddressPicker({ value, onChange, saved, onSaved }) {
  const [showSave, setShowSave] = useState(false)
  const [labelChoice, setLabelChoice] = useState('Home')
  const [customLabel, setCustomLabel] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [deletingId, setDeletingId] = useState(null)

  const apply = (a) => {
    onChange({
      ...value,
      address: a.address || '',
      level: a.level || '',
      unit: a.unit || '',
      lat: a.lat ?? null,
      lng: a.lng ?? null,
    })
  }

  const save = async () => {
    const label = labelChoice === 'Other' ? customLabel.trim() : labelChoice
    if (!label) return setSaveError('Give the address a label.')
    if (!value.address?.trim()) return setSaveError('Enter an address first.')
    setSaveError('')
    setSaving(true)
    try {
      await saveSavedAddress(getToken(), {
        label,
        address: value.address.trim(),
        level: value.level || '',
        unit: value.unit || '',
        lat: value.lat,
        lng: value.lng,
      })
      setShowSave(false)
      setCustomLabel('')
      onSaved()
    } catch (err) {
      setSaveError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const remove = async (a) => {
    if (!window.confirm(`Delete saved address "${a.label}"?`)) return
    setDeletingId(a.id)
    try {
      await deleteSavedAddress(getToken(), a.id)
      onSaved()
    } catch {
      // A failed delete leaves the chip in place; nothing else breaks.
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div>
      {saved.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {saved.map((a) => (
            <span
              key={a.id}
              className="inline-flex items-center gap-1 rounded-full bg-orange-50 border border-orange-200 pl-2.5 pr-1 py-1 text-xs"
            >
              <button
                type="button"
                onClick={() => apply(a)}
                className="font-semibold text-brand-700 text-left"
              >
                {a.label} ·{' '}
                {a.address.length > 28 ? `${a.address.slice(0, 28)}…` : a.address}
              </button>
              <button
                type="button"
                aria-label={`Delete ${a.label}`}
                onClick={() => remove(a)}
                disabled={deletingId === a.id}
                className="w-4 h-4 rounded-full text-gray-400 font-bold leading-none disabled:opacity-50"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {!showSave ? (
        <button
          type="button"
          onClick={() => setShowSave(true)}
          className="mt-1.5 text-xs font-semibold text-brand-600"
        >
          + Save this address
        </button>
      ) : (
        <div className="mt-1.5 rounded-lg bg-orange-50 border border-orange-200 p-2.5 space-y-2">
          <div className="flex gap-1.5">
            {['Home', 'Office', 'Other'].map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => setLabelChoice(l)}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  labelChoice === l
                    ? 'bg-brand-600 text-white'
                    : 'bg-white border border-gray-300 text-gray-700'
                }`}
              >
                {l}
              </button>
            ))}
          </div>
          {labelChoice === 'Other' && (
            <input
              type="text"
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              placeholder="Label, e.g. Mum's place"
              maxLength={40}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:border-brand-500"
            />
          )}
          {saveError && <div className="text-xs text-red-600">{saveError}</div>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save address'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowSave(false)
                setSaveError('')
              }}
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
