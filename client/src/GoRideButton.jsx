// ---------------------------------------------------------------------------
// GoRide button — cross-promotion link out to the GoRide SG app on Google
// Play. Opens the Play Store page in a new tab. It is a link out only:
// it does not book rides and does not change anything in this app.
// NOTE: the GoRide SG Play page is still a draft in review, so the link
// only opens for users once Google publishes GoRide SG.
// ---------------------------------------------------------------------------

const GORIDE_PLAY_URL =
  'https://play.google.com/store/apps/details?id=com.goridesg.customer'

function CarIcon() {
  return (
    <svg viewBox="0 0 24 24" className="w-5 h-5 shrink-0" fill="currentColor" aria-hidden="true">
      <path d="M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11v6h-2v-1.5H7V17H5v-6z" />
      <circle cx="7.5" cy="17.5" r="1.6" />
      <circle cx="16.5" cy="17.5" r="1.6" />
    </svg>
  )
}

export default function GoRideButton({ className = '' }) {
  return (
    <a
      href={GORIDE_PLAY_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={`flex items-center justify-center gap-2 rounded-full py-3 px-4 text-base font-semibold text-white ${className}`}
      style={{ backgroundColor: '#ff6b35' }}
    >
      <CarIcon />
      Need a ride? Try GoRide SG
    </a>
  )
}
