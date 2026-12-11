// ---------------------------------------------------------------------------
// Service tiles — Delivery and GoRide side by side on the home screen.
// Two equal tiles in one row:
//   - Delivery tile: SG Delivery / Book a delivery. Tapping it runs the
//     onDelivery action the screen passes in (sign-up / sign-in flow while
//     signed out, scroll to the booking form while signed in).
//   - GoRide tile: GoRide SG / Need a ride? Link out ONLY to the GoRide SG
//     app on Google Play (new tab). It does not book rides and does not
//     change anything in this app.
// NOTE: the GoRide SG Play page is still a draft in review, so the link
// only opens for users once Google publishes GoRide SG.
// ---------------------------------------------------------------------------

const GORIDE_PLAY_URL =
  'https://play.google.com/store/apps/details?id=com.goridesg.customer'

function ParcelIcon() {
  return (
    <svg viewBox="0 0 64 64" className="w-12 h-12" aria-hidden="true">
      <rect x="10" y="18" width="44" height="36" rx="3" fill="#ff6b35" />
      <rect x="10" y="18" width="44" height="10" fill="#e6b93d" />
      <rect x="28" y="18" width="8" height="36" fill="#e6b93d" />
      <path d="M32 18 L26 10 Q32 4 38 10 L32 18 Z" fill="#071426" />
    </svg>
  )
}

function CarIcon() {
  return (
    <svg viewBox="0 0 24 24" className="w-12 h-12" fill="#ff6b35" aria-hidden="true">
      <path d="M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11v6h-2v-1.5H7V17H5v-6z" />
      <circle cx="7.5" cy="17.5" r="1.6" />
      <circle cx="16.5" cy="17.5" r="1.6" />
    </svg>
  )
}

export default function ServiceTiles({ onDelivery, className = '' }) {
  return (
    <div className={`grid grid-cols-2 gap-3 ${className}`}>
      <button
        type="button"
        onClick={onDelivery}
        className="rounded-2xl bg-[#eef4fb] px-3 py-4 flex flex-col items-center gap-1"
      >
        <ParcelIcon />
        <span className="text-base font-bold text-gray-900">SG Delivery</span>
        <span className="text-xs text-gray-500">Book a delivery</span>
      </button>
      <a
        href={GORIDE_PLAY_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-2xl bg-[#eef4fb] px-3 py-4 flex flex-col items-center gap-1"
      >
        <CarIcon />
        <span className="text-base font-bold text-gray-900">GoRide SG</span>
        <span className="text-xs text-gray-500">Need a ride?</span>
      </a>
    </div>
  )
}
