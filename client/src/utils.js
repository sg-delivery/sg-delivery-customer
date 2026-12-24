// Small shared helpers: money, cards, units, labels.

export const fmtCents = (cents) => `S$${(Number(cents || 0) / 100).toFixed(2)}`
export const fmtDollars = (dollars) => `S$${Number(dollars || 0).toFixed(2)}`

// Speed adjustment rounds to the nearest 10 cents (SPEC §6).
export const roundTo10 = (cents) => Math.round(cents / 10) * 10

export const SPEED_MULTIPLIERS = { priority: 1.4, regular: 1.0, pooling: 0.775 }
export const SPEED_LABELS = {
  priority: 'Priority',
  regular: 'Regular',
  pooling: 'Pooling',
}
export const SPEED_DESCRIPTIONS = {
  priority: 'Match faster for quick deliveries',
  regular: 'Standard delivery',
  pooling: 'Pick up within 2h, deliver within 4h',
}

export function composeUnit(level, unit) {
  const l = String(level || '').trim()
  const u = String(unit || '').trim()
  if (l && u) return `#${l}-${u}`
  if (u) return `#${u}`
  if (l) return `Level ${l}`
  return ''
}

export function composeAddress(address, level, unit) {
  const u = composeUnit(level, unit)
  return u ? `${address} ${u}` : address
}

export function luhnCheck(num) {
  const digits = String(num || '').replace(/\D/g, '')
  if (digits.length < 13 || digits.length > 19) return false
  let sum = 0
  let dbl = false
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i])
    if (dbl) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
    dbl = !dbl
  }
  return sum % 10 === 0
}

export function detectCardBrand(num) {
  const d = String(num || '').replace(/\D/g, '')
  if (/^4/.test(d)) return 'Visa'
  if (/^(5[1-5]|2[2-7])/.test(d)) return 'Mastercard'
  if (/^3[47]/.test(d)) return 'Amex'
  if (/^6/.test(d)) return 'Discover'
  return 'Card'
}

export function expiryValid(expiry) {
  const m = String(expiry || '').trim().match(/^(\d{2})\/(\d{2})$/)
  if (!m) return false
  const month = Number(m[1])
  const year = 2000 + Number(m[2])
  if (month < 1 || month > 12) return false
  const now = new Date()
  const end = new Date(year, month, 0, 23, 59, 59)
  return end >= now
}

export function formatExpiry(value) {
  const d = String(value || '').replace(/\D/g, '').slice(0, 4)
  if (d.length <= 2) return d
  return `${d.slice(0, 2)}/${d.slice(2)}`
}

export function formatCardNumber(value) {
  return String(value || '')
    .replace(/\D/g, '')
    .slice(0, 16)
    .replace(/(.{4})/g, '$1 ')
    .trim()
}

export const VEHICLES = [
  { key: 'ebike', label: 'E-bike', base: 800, note: 'Small parcel only' },
  { key: 'courier', label: 'Courier', base: 800, note: '' },
  { key: 'car', label: 'Car', base: 1300, note: '' },
  { key: 'mpv', label: 'MPV', base: 1800, note: 'Weight < 25 kg' },
  { key: 'van17', label: 'Van 1.7m', base: 2800, note: '' },
  { key: 'van24', label: 'Van 2.4m', base: 3800, note: '' },
  { key: 'lorry10', label: 'Lorry 10ft', base: 4500, note: '' },
  { key: 'lorry14', label: 'Lorry 14ft', base: 6500, note: '' },
  { key: 'lorry24', label: 'Lorry 24ft', base: 9500, note: '' },
  { key: 'bike_towing', label: 'Bike Towing', base: 5000, note: '' },
  { key: 'car_towing', label: 'Car Towing', base: 8000, note: '' },
]

export const ADDONS = [
  { key: 'helper', label: 'Helper', feeCents: 2500 },
  { key: 'door_to_door', label: 'Door-to-door', feeCents: 1200 },
  { key: 'trolley', label: 'Trolley', feeCents: 800 },
  { key: 'wrapping', label: 'Wrapping', feeCents: 1000 },
]

export const STATUS_LABELS = {
  searching: 'Searching for driver',
  accepted: 'Driver assigned',
  arrived: 'Arrived at pickup',
  picked_up: 'Picked up — on the way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
}

export function statusLabel(status) {
  return STATUS_LABELS[status] || status || '—'
}

export function formatDateTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-SG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}

// ---------------------------------------------------------------------------
// Login id: one field accepts an email address OR an SG phone number.
// Phones may be typed with the +65 / 65 country code and spaces or dashes
// ("6585499327", "+65 8549 9327") — those are stripped to the 8-digit
// number the account was registered with. The server already looks an
// account up by phone OR email; this just makes sure the phone arrives
// in the form the server stores.
// ---------------------------------------------------------------------------

export function isEmailLoginId(value) {
  return /^\S+@\S+\.\S+$/.test(String(value || '').trim())
}

export function normalizeLoginId(value) {
  const raw = String(value || '').trim()
  if (isEmailLoginId(raw)) return raw
  let digits = raw.replace(/[\s-]/g, '')
  if (digits.startsWith('+65')) digits = digits.slice(3)
  else if (digits.startsWith('65') && digits.length > 8) digits = digits.slice(2)
  return digits
}

// '' when the input is a usable login id, otherwise the error to show.
export function loginIdError(value) {
  const raw = String(value || '').trim()
  if (!raw) return 'Enter your phone number or email.'
  if (isEmailLoginId(raw)) return ''
  if (/^[89]\d{7}$/.test(normalizeLoginId(raw))) return ''
  return 'Enter a valid phone number (8 digits, starting with 8 or 9) or an email address.'
}
