// API client for the standalone SG Delivery Customer server.
// Same-origin calls: POST /api/<camelCaseActionName> with a JSON body.
// Responses are {ok:true, ...data} or {ok:false, error:"..."}.
// Display error.error plainly; never invent data.

const API_BASE = '/api'

export async function apiCall(action, body = {}) {
  let res
  try {
    res = await fetch(`${API_BASE}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.')
  }
  let data
  try {
    data = await res.json()
  } catch {
    throw new Error('The server returned an invalid response.')
  }
  if (!data || data.ok !== true) {
    throw new Error((data && data.error) || 'Something went wrong. Please try again.')
  }
  return data
}

// ---- session (localStorage) ----
const TOKEN_KEY = 'sgdc_token'
const CUSTOMER_KEY = 'sgdc_customer'

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || ''
}
export function getStoredCustomer() {
  try {
    return JSON.parse(localStorage.getItem(CUSTOMER_KEY) || 'null')
  } catch {
    return null
  }
}
export function saveSession(token, customer) {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  if (customer) localStorage.setItem(CUSTOMER_KEY, JSON.stringify(customer))
}
export function clearSession() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(CUSTOMER_KEY)
}

// ---- normalisers (defensive: accept the spec's field names and close aliases) ----

export function normQuote(d) {
  if (!d) return null
  return {
    fareCents: d.fareCents ?? d.fare_cents ?? 0,
    discountCents: d.discountCents ?? 0,
    discountedFareCents: d.discountedFareCents ?? d.fareCents ?? d.fare_cents ?? 0,
    promoCode: d.promoCode ?? '',
    promoMessage: d.promoMessage ?? '',
    promoValid: Boolean(d.promoValid),
    cardFeeCents: d.cardFeeCents ?? d.card_fee_cents ?? 0,
    totalCents: d.totalCents ?? d.total_cents ?? 0,
    totalCashCents: d.totalCashCents ?? d.discountedFareCents ?? d.fareCents ?? 0,
    distanceKm: d.distanceKm ?? d.distance_km ?? 0,
  }
}

export function normSgNumber(o) {
  const n = o?.sgNumber ?? o?.orderNumber ?? o?.sg ?? o?.number ?? o?.displayNumber
  if (n === undefined || n === null) return ''
  const num = Number(n)
  if (Number.isFinite(num)) return `SG-${String(num).padStart(5, '0')}`
  return String(n).startsWith('SG-') ? String(n) : `SG-${n}`
}

export function normOrder(o) {
  if (!o) return null
  // The server stores the "arrived at pickup" stage as 'at_pickup' in the
  // database; the client calls that stage 'arrived' everywhere, so map it
  // here and every status check below works as designed.
  const status = o.status === 'at_pickup' ? 'arrived' : o.status || ''
  const fareCents = o.fare_cents ?? o.fareCents ?? 0
  const price = o.price ?? null // dollars actually paid
  // Card fee = price*100 - fare_cents for card orders (SPEC §5 item 13).
  let cardFeeCents = o.card_fee_cents ?? o.cardFeeCents
  if (cardFeeCents === undefined || cardFeeCents === null) {
    const isCard = o.payment_method === 'Card' || o.paymentMethod === 'Card'
    cardFeeCents =
      isCard && price !== null && price !== undefined
        ? Math.max(0, Math.round(price * 100) - (fareCents - (o.discountCents ?? 0)))
        : 0
  }
  const lat = o.driver_lat ?? o.driverLat ?? o.driver?.lat ?? null
  const lng = o.driver_lng ?? o.driverLng ?? o.driver?.lng ?? null
  return {
    raw: o,
    id: o.id,
    sgId: o.sgId ?? o.sg_id ?? null,
    sgNumber: normSgNumber(o),
    status,
    createdAt: o.created_at ?? o.createdAt ?? '',
    pickupAddress: o.pickup_address ?? o.pickupAddress ?? '',
    dropoffAddress: o.dropoff_address ?? o.dropoffAddress ?? '',
    pickupLevel: o.pickup_level ?? o.pickupLevel ?? '',
    pickupUnit: o.pickup_unit ?? o.pickupUnit ?? '',
    dropoffLevel: o.dropoff_level ?? o.dropoffLevel ?? '',
    dropoffUnit: o.dropoff_unit ?? o.dropoffUnit ?? '',
    pickupLat: o.pickup_lat ?? o.pickupLat ?? null,
    pickupLng: o.pickup_lng ?? o.pickupLng ?? null,
    dropoffLat: o.dropoff_lat ?? o.dropoffLat ?? null,
    dropoffLng: o.dropoff_lng ?? o.dropoffLng ?? null,
    stops: Array.isArray(o.stops) ? o.stops : [],
    vehicle: o.vehicle ?? '',
    speed: o.delivery_speed ?? o.speed ?? 'regular',
    fareCents,
    discountCents: o.discountCents ?? 0,
    discountedFareCents: o.discountedFareCents ?? fareCents - (o.discountCents ?? 0),
    promoCode: o.promoCode ?? '',
    collectCents: o.collectCents ?? null,
    price,
    cardFeeCents,
    paymentMethod: o.payment_method ?? o.paymentMethod ?? '',
    paymentReference: o.payment_reference ?? o.paymentReference ?? '',
    paymentGateway: o.payment_gateway ?? o.paymentGateway ?? '',
    cardBrand: o.card_brand ?? o.cardBrand ?? '',
    cardLast4: o.card_last4 ?? o.cardLast4 ?? '',
    driverName: o.driver_name ?? o.driverName ?? '',
    driverPhone: o.driver_phone ?? o.driverPhone ?? '',
    driverVehicle: o.driver_vehicle ?? o.driverVehicle ?? '',
    driverPlate: o.driver_plate ?? o.driverPlate ?? '',
    driverLat: lat,
    driverLng: lng,
    driverLocUpdatedAt: o.driver_loc_updated_at ?? o.driverLocUpdatedAt ?? null,
    trackingRoute: o.trackingRoute ?? o.tracking_route ?? null,
    // ERP pass-through. The columns may not exist in the live database yet
    // (SQL not run) — the server then omits them and we default to [] / 0,
    // so the app never breaks and shows nothing extra until charges exist.
    erpCharges: Array.isArray(o.erp_charges)
      ? o.erp_charges
      : Array.isArray(o.erpCharges)
        ? o.erpCharges
        : [],
    erpTotalCents: o.erp_total_cents ?? o.erpTotalCents ?? 0,
    pickupPhotoUrl: o.pickup_photo_url ?? o.pickupPhotoUrl ?? o.proof_pickup_photo ?? '',
    dropoffPhotoUrl: o.dropoff_photo_url ?? o.dropoffPhotoUrl ?? o.proof_dropoff_photo ?? '',
    scheduledAt: o.scheduled_at ?? o.scheduledAt ?? o.pickup_at ?? '',
    cancelledBy: o.cancelled_by ?? o.cancelledBy ?? '',
    cancelReason: o.cancel_reason ?? o.cancelReason ?? '',
    refundNeeded: o.refundNeeded ?? o.paymentStatus === 'refund_needed',
    senderName: o.sender_name ?? o.senderName ?? '',
    recipientName: o.recipient_name ?? o.receiver_name ?? o.recipientName ?? '',
    distanceKm: o.distance_km ?? o.distanceKm ?? null,
  }
}

export function normMessage(m) {
  if (!m) return null
  const rawSender = m.sender ?? m.sender_role ?? m.senderRole ?? ''
  const sender =
    rawSender === 'assistant' || rawSender === 'ai'
      ? 'ai'
      : rawSender === 'admin'
        ? 'admin'
        : rawSender === 'driver'
          ? 'driver'
          : 'customer'
  return {
    id: m.id,
    sender,
    body: m.body ?? m.message ?? '',
    createdAt: m.created_at ?? m.createdAt ?? '',
  }
}

export function normAddressResult(r) {
  if (!r) return null
  const lat = r.lat ?? r.latitude ?? r.LATITUDE
  const lng = r.lng ?? r.lon ?? r.longitude ?? r.LONGITUDE
  return {
    title: r.title ?? r.name ?? r.address ?? r.ADDRESS ?? '',
    detail: r.detail ?? r.subtitle ?? r.road ?? r.ROAD ?? r.postal ?? '',
    lat: lat !== undefined && lat !== null ? Number(lat) : null,
    lng: lng !== undefined && lng !== null ? Number(lng) : null,
  }
}

// ---- action wrappers ----

export const getSupabaseSettings = () => apiCall('getSupabaseSettings', {})
export const saveSupabaseKey = (key) => apiCall('saveSupabaseKey', { key })
export const getPaymentGatewayStatus = () => apiCall('getPaymentGatewayStatus', {})
export const loginCustomer = (loginId, password) => apiCall('loginCustomer', { loginId, password })
export const registerCustomer = (name, phone, email, password) =>
  apiCall('registerCustomer', { name, phone, email, password })
export const requestPasswordReset = (loginId) =>
  apiCall('requestPasswordReset', { loginId })
export const completePasswordReset = (token, newPassword) =>
  apiCall('completePasswordReset', { token, newPassword })
export const logoutCustomer = (token) => apiCall('logoutCustomer', { token })
export const deleteCustomerAccount = (token, password) =>
  apiCall('deleteCustomerAccount', { token, password })
export const getQuote = (body) => apiCall('getQuote', body)
export const createOrder = (body) => apiCall('createOrder', body)
export const startHitPayPayment = (body) => apiCall('startHitPayPayment', body)
export const completeHitPayPayment = (paymentRequestId, customerToken) =>
  apiCall('completeHitPayPayment', { paymentRequestId, customerToken })
export const listCustomerOrders = (token, limit = 50) =>
  apiCall('listCustomerOrders', { token, limit })
export const listNearbyDrivers = (token) => apiCall('listNearbyDrivers', { token })

// Nearby driver: positions only — no names, phones or plates. Returns
// null for a row without usable coordinates.
export function normNearbyDriver(d) {
  if (!d) return null
  const lat = d.lat ?? null
  const lng = d.lng ?? null
  if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return {
    id: d.id ?? `${lat},${lng}`,
    lat,
    lng,
    updatedAt: d.updatedAt ?? d.updated_at ?? null,
    vehicle: d.vehicle ?? null,
  }
}
// Full order reference for the server: exact database id + SG rank +
// display number together, so the server never has to guess whether a
// bare number is an id or a rank (mirrors the driver app, 2026-12-23).
export function orderRef(orderOrId) {
  if (orderOrId && typeof orderOrId === 'object') {
    return {
      id: orderOrId.id ?? null,
      sgId: orderOrId.sgId ?? null,
      sgNumber: orderOrId.sgNumber || null,
    }
  }
  return { id: orderOrId ?? null, sgId: null, sgNumber: null }
}

export const cancelOrder = (token, order) =>
  apiCall('cancelOrder', { token, ...orderRef(order) })
export const listSavedAddresses = (token) => apiCall('listSavedAddresses', { token })
export const saveSavedAddress = (token, address) =>
  apiCall('saveSavedAddress', { token, ...address })
export const deleteSavedAddress = (token, id) => apiCall('deleteSavedAddress', { token, id })
export const submitCustomerFeedback = (token, { rating, message, orderId }) =>
  apiCall('submitCustomerFeedback', { token, rating, message, orderId })
export const listMessages = (token, order) =>
  apiCall('listMessages', { token, orderId: orderRef(order).id, ...orderRef(order) })
export const sendMessage = (token, order, body) =>
  apiCall('sendMessage', { token, orderId: orderRef(order).id, ...orderRef(order), sender: 'customer', body })
export const getCustomerAdminChat = (token) => apiCall('getCustomerAdminChat', { token })
export const sendCustomerAdminMessage = (token, body) =>
  apiCall('sendCustomerAdminMessage', { token, body })
export const searchAddress = (query) => apiCall('searchAddress', { query })
export const reverseGeocode = (lat, lng) => apiCall('reverseGeocode', { lat, lng })

// ---- direct geocoding from the browser ----
// The hosting server's datacenter IP is blocked by Photon/Nominatim, so the
// server search usually comes back empty. The phone asks them directly
// instead — a normal browser request from a real user IP. Only used when
// the server returns no results; never throws, returns [] / null on failure.
const SG_BBOX = '103.59,1.21,104.06,1.49' // minLon,minLat,maxLon,maxLat

export async function photonSearchDirect(query) {
  const q = String(query || '').trim()
  if (q.length < 2) return []
  try {
    const res = await fetch(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&bbox=${SG_BBOX}`,
    )
    if (!res.ok) return []
    const data = await res.json()
    if (!data || !Array.isArray(data.features)) return []
    return data.features
      .map((f) => {
        const p = f.properties || {}
        const parts = [p.name, p.street, p.district, p.city].filter(Boolean)
        const title =
          p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.street || ''
        const postcode = p.postcode ? `SINGAPORE ${p.postcode}` : 'SINGAPORE'
        const detail = [...parts.slice(1), postcode].filter(Boolean).join(', ')
        const address = [...parts, postcode].filter(Boolean).join(' ')
        const coords = f.geometry ? f.geometry.coordinates : []
        return { title, detail, address, lat: coords[1], lng: coords[0] }
      })
      .filter((r) => r.address && Number.isFinite(r.lat) && Number.isFinite(r.lng))
  } catch {
    return []
  }
}

export async function nominatimReverseDirect(lat, lng) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&addressdetails=1`,
    )
    if (!res.ok) return null
    const data = await res.json()
    const a = (data && data.address) || {}
    const house = [a.house_number, a.road].filter(Boolean).join(' ')
    const road = a.road || a.suburb || a.neighbourhood || ''
    const postcode = a.postcode ? `SINGAPORE ${a.postcode}` : 'SINGAPORE'
    const address = [house || road, postcode].filter(Boolean).join(' ')
    return { address: address || data.display_name || '', detail: data.display_name || '', lat, lng }
  } catch {
    return null
  }
}

// HitPay credential settings — NEW endpoint names (not in the live artifact).
// The server builder must expose these two actions; see the build report.
// getHitPaySettings {} -> {hitpayConfigured, keyHint}
// saveHitPayCredentials {apiKey, salt} -> {hitpayConnected, keyHint} (tested on save, masked after)
export const getHitPaySettings = () => apiCall('getHitPaySettings', {})
export const saveHitPayCredentials = (apiKey, salt) =>
  apiCall('saveHitPayCredentials', { apiKey, salt })
