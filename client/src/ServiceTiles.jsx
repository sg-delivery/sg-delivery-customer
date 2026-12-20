// ---------------------------------------------------------------------------
// Service tiles — Delivery and GoRide side by side on the home screen,
// with a Buy Now Pay Later card below (added 2026-12-20).
//   - Delivery tile: SG Delivery / Book a delivery. Tapping it runs the
//     onDelivery action the screen passes in (sign-up / sign-in flow while
//     signed out, scroll to the booking form while signed in).
//   - GoRide tile: GoRide SG / Need a ride? Link out ONLY to the GoRide SG
//     app on Google Play (new tab). It does not book rides and does not
//     change anything in this app.
//   - PayLater card: link out ONLY to paylater-sg.onrender.com.
// ---------------------------------------------------------------------------

const GORIDE_PLAY_URL =
  'https://play.google.com/store/apps/details?id=com.goridesg.customer'

const PAYLATER_URL = 'https://paylater-sg.onrender.com'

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
  // Generic sedan silhouette, side view: orange body and cabin, white
  // windows, two dark wheels. Plain generic shape — no brand logo.
  return (
    <svg viewBox="0 0 96 44" className="w-24 h-11" aria-hidden="true">
      {/* lower body */}
      <rect x="6" y="22" width="84" height="11" rx="4" fill="#ff6b35" />
      {/* cabin / roof */}
      <path d="M32 23 L42 12 Q43 11 45 11 H60 Q62 11 63 12 L72 23 Z" fill="#ff6b35" />
      {/* windows */}
      <path d="M37 21 L45 14.5 L52 14.5 L52 21 Z" fill="#ffffff" />
      <path d="M55 14.5 L59 14.5 L67 21 L55 21 Z" fill="#ffffff" />
      {/* headlight */}
      <rect x="85" y="25" width="4" height="2.5" rx="1" fill="#ffe08a" />
      {/* wheels */}
      <circle cx="26" cy="33" r="7" fill="#071426" />
      <circle cx="26" cy="33" r="2.8" fill="#eef4fb" />
      <circle cx="70" cy="33" r="7" fill="#071426" />
      <circle cx="70" cy="33" r="2.8" fill="#eef4fb" />
    </svg>
  )
}

function PremiumCard({ label, title, text, href = GORIDE_PLAY_URL, cardClass = 'bg-black border-[#e6b93d]', labelClass = 'bg-[#e6b93d] text-black', titleClass = 'text-[#e6b93d]' }) {
  // Black/gold card matching Jayson's GoRide app photo. Link out only.
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`block rounded-2xl border px-4 py-3 text-left ${cardClass}`}
    >
      <span className={`inline-block rounded-full px-2.5 py-0.5 text-[10px] font-bold tracking-wide ${labelClass}`}>
        {label}
      </span>
      <span className={`mt-1.5 block text-base font-bold ${titleClass}`}>{title}</span>
      <span className="mt-0.5 block text-xs leading-snug text-white">{text}</span>
    </a>
  )
}

export default function ServiceTiles({ onDelivery, className = '' }) {
  return (
    <div className={`space-y-3 ${className}`}>
      <div className="grid grid-cols-2 gap-3">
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
      <PremiumCard
        label="BUY NOW PAY LATER"
        title="📱 PayLater SG"
        text="Phones on weekly payments. Tap to shop ›"
        href={PAYLATER_URL}
        cardClass="bg-[#1b1035] border-[#8b5cf6]"
        labelClass="bg-[#8b5cf6] text-white"
        titleClass="text-[#c4b5fd]"
      />
    </div>
  )
}
