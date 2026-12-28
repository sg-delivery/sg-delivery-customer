import { useCallback, useEffect, useState } from 'react'
import {
  clearSession,
  completeHitPayPayment,
  deleteCustomerAccount,
  getStoredCustomer,
  getSupabaseSettings,
  getToken,
  loginCustomer,
  logoutCustomer,
  normSgNumber,
  registerCustomer,
  completePasswordReset,
  requestPasswordReset,
  saveSession,
} from './api'
import { fmtCents } from './utils'
import PasswordField from './PasswordField'
import Booking from './Booking'
import Orders from './Orders'
import AdminChat from './AdminChat'
import Feedback from './Feedback'
import ServiceTiles from './ServiceTiles'
import {
  ForgotScreen,
  ResetPasswordScreen,
  LoginScreen,
  SettingsScreen,
  SetupScreen,
  SignupScreen,
} from './Auth'

// Booking prefill link (2026-12-21, Jayson): a supplier tapping
// "Book delivery" in PayLater lands here with the recipient, drop-off
// address, item and payment note already written in — they only fill in
// their pickup address. Params are captured on first load and parked in
// sessionStorage so they survive the login / sign-up screens (and a
// refresh) until the booking form applies them once.
const PREFILL_KEY = 'sgdc_booking_prefill'
function captureBookingPrefill() {
  try {
    const q = new URLSearchParams(window.location.search)
    if (q.get('prefill') === '1') {
      const clip = (v, n) => (v || '').trim().slice(0, n)
      const prefill = {
        pickup: {
          address: clip(q.get('pickup'), 300),
          lat: null,
          lng: null,
          level: clip(q.get('pickupLevel'), 20),
          unit: clip(q.get('pickupUnit'), 20),
        },
        dropoff: {
          address: clip(q.get('dropoff'), 300),
          lat: null,
          lng: null,
          level: clip(q.get('dropoffLevel'), 20),
          unit: clip(q.get('dropoffUnit'), 20),
        },
        senderName: clip(q.get('senderName'), 100),
        senderPhone: clip(q.get('senderPhone'), 30),
        recipientName: clip(q.get('recipientName'), 100),
        recipientPhone: clip(q.get('recipientPhone'), 30),
        item: clip(q.get('item'), 300),
        notes: clip(q.get('notes'), 500),
        // Pay by Supplier (PayLater): one-time order token, parked with
        // the prefill so it survives login; URL is cleaned below.
        paylaterOrderId: clip(q.get('paylaterOrderId'), 80),
        paylaterToken: clip(q.get('paylaterToken'), 120),
      }
      if (prefill.dropoff.address || prefill.recipientName || prefill.item) {
        sessionStorage.setItem(PREFILL_KEY, JSON.stringify(prefill))
        // Clean the URL so recipient details do not sit in the address
        // bar / history; the parked copy above survives login.
        window.history.replaceState({}, '', window.location.pathname)
        return prefill
      }
    }
    const parked = sessionStorage.getItem(PREFILL_KEY)
    return parked ? JSON.parse(parked) : null
  } catch {
    return null
  }
}

export default function App() {
  const [booted, setBooted] = useState(false)
  const [bootError, setBootError] = useState('')
  const [settings, setSettings] = useState(null)
  const [view, setView] = useState('login') // setup|settings|login|signup|forgot|booking|orders|account|adminChat|feedback
  // Emailed password-reset link (/reset-password?token=...): capture
  // the token once and strip it from the address bar/history at once.
  const [resetLink] = useState(() => {
    try {
      if (window.location.pathname !== '/reset-password') return null
      const t = new URLSearchParams(window.location.search).get('token') || ''
      window.history.replaceState({}, '', '/')
      return t
    } catch {
      return null
    }
  })
  const [showResetPage, setShowResetPage] = useState(() => resetLink !== null)
  const resetToken = resetLink || ''
  const [customer, setCustomer] = useState(() => getStoredCustomer())
  const [signedIn, setSignedIn] = useState(() => Boolean(getToken()))
  const [bookingPrefill, setBookingPrefill] = useState(() => captureBookingPrefill()) // "Book again" / supplier prefill link
  const [notice, setNotice] = useState(() =>
    bookingPrefill ? 'Delivery details received — log in and check pickup / drop-off before booking.' : '',
  )
  const [chatLocked, setChatLocked] = useState(false)
  const [hitpayResult, setHitpayResult] = useState(null) // {sgNumber, totalCents} | {error}

  const refreshSettings = useCallback(async () => {
    const d = await getSupabaseSettings()
    setSettings(d)
    return d
  }, [])

  // Boot: check Supabase setup state, then route to setup / sign-in / booking.
  useEffect(() => {
    let alive = true
    refreshSettings()
      .then((d) => {
        if (!alive) return
        if (!d.configured) {
          setView('setup')
        } else if (getToken()) {
          setView('booking')
        } else {
          setView('login')
        }
        setBooted(true)
      })
      .catch((err) => {
        if (!alive) return
        setBootError(err.message)
        setBooted(true)
      })
    return () => {
      alive = false
    }
  }, [refreshSettings])

  // HitPay return: the customer was redirected back after hosted checkout.
  useEffect(() => {
    if (!booted || !signedIn) return
    const params = new URLSearchParams(window.location.search)
    if (params.get('hitpay_return') !== '1') return
    const paymentRequestId = sessionStorage.getItem('sgdc_hitpay')
    if (!paymentRequestId) return
    sessionStorage.removeItem('sgdc_hitpay')
    // Clean the URL so a refresh does not re-complete the payment.
    window.history.replaceState({}, '', window.location.pathname)
    let alive = true
    completeHitPayPayment(paymentRequestId, getToken())
      .then((data) => {
        if (!alive) return
        const total =
          data.totalCents ?? data.total_cents ??
          (data.price !== undefined && data.price !== null ? Math.round(data.price * 100) : 0)
        setHitpayResult({ sgNumber: normSgNumber(data), totalCents: total })
        setView('booking')
      })
      .catch((err) => {
        if (!alive) return
        setHitpayResult({ error: err.message })
        setView('booking')
      })
    return () => {
      alive = false
    }
  }, [booted, signedIn])

  const enterSignedIn = (data) => {
    const token = data.token
    const cust = data.customer || null
    saveSession(token, cust)
    setCustomer(cust)
    setSignedIn(true)
    setNotice('')
    setView('booking')
  }

  const handleLogin = async (loginId, password) => {
    const data = await loginCustomer(loginId, password)
    enterSignedIn(data)
  }

  const handleSignup = async (name, phone, email, password) => {
    const data = await registerCustomer(name, phone, email, password)
    enterSignedIn(data)
  }

  const handleRequestReset = async (loginId) => {
    await requestPasswordReset(loginId)
  }

  const handleCompleteReset = async (token, newPassword) => {
    await completePasswordReset(token, newPassword)
  }

  const handleLogout = async () => {
    const token = getToken()
    try {
      if (token) await logoutCustomer(token)
    } catch {
      // Local sign-out still proceeds if the server call fails.
    }
    clearSession()
    setCustomer(null)
    setSignedIn(false)
    setView('login')
    setNotice('You have signed out.')
  }

  const handleDeleteAccount = async (password) => {
    await deleteCustomerAccount(getToken(), password)
    clearSession()
    setCustomer(null)
    setSignedIn(false)
    setView('login')
    setNotice('Your account has been deleted.')
  }

  const handleSetupSaved = async () => {
    await refreshSettings()
    setView('login')
    setNotice('Supabase key saved. Sign in to continue.')
  }

  // While signed out, in-app navigation away from sign-in does nothing:
  // the bottom nav is only rendered when signed in, and every signed-in
  // view requires a session.
  const goView = (v) => {
    if (!signedIn) return
    if (chatLocked) return
    setNotice('')
    // A plain tap on Book always opens a blank form; "Book again" sets the
    // prefill separately and does not go through here.
    if (v === 'booking') setBookingPrefill(null)
    setView(v)
  }

  // "Book again" from My Orders: prefill the booking form from the past
  // order (route, level/unit, vehicle, speed, stops). No order is created
  // until the customer confirms the booking as normal.
  const handleBookAgain = (order) => {
    if (!order) return
    setBookingPrefill({
      pickup: {
        address: order.pickupAddress || '',
        lat: order.pickupLat ?? null,
        lng: order.pickupLng ?? null,
        level: order.pickupLevel || '',
        unit: order.pickupUnit || '',
      },
      dropoff: {
        address: order.dropoffAddress || '',
        lat: order.dropoffLat ?? null,
        lng: order.dropoffLng ?? null,
        level: order.dropoffLevel || '',
        unit: order.dropoffUnit || '',
      },
      stops: (order.stops || []).map((s) =>
        typeof s === 'string'
          ? { address: s, lat: null, lng: null, level: '', unit: '' }
          : {
              address: s.address || '',
              lat: s.lat ?? null,
              lng: s.lng ?? null,
              level: '',
              unit: s.unit || '',
            },
      ),
      vehicle: order.vehicle || 'car',
      speed: order.speed || 'regular',
    })
    setNotice('')
    setView('booking')
  }

  if (!booted) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-100">
        <div className="text-gray-500 text-sm">Loading SG Delivery…</div>
      </div>
    )
  }

  if (bootError && !settings) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-gray-100 px-5">
        <div className="w-full max-w-md rounded-2xl bg-white border border-gray-200 p-6 text-center">
          <h1 className="text-lg font-bold mb-2">Could not reach the server</h1>
          <p className="text-sm text-gray-600 mb-4">{bootError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white"
          >
            Try again
          </button>
        </div>
      </div>
    )
  }

  // Admin chat is a full-screen fixed panel; it replaces the nav shell.
  if (view === 'adminChat' && signedIn) {
    return (
      <AdminChat
        onLeave={() => setView('orders')}
        onLockChange={setChatLocked}
      />
    )
  }

  if (showResetPage) {
    return (
      <ResetPasswordScreen
        token={resetToken}
        onCompleteReset={handleCompleteReset}
        onGoLogin={() => { setShowResetPage(false); setView('login') }}
      />
    )
  }

  if (view === 'setup' || (settings && !settings.configured)) {
    return (
      <SetupScreen
        settings={settings}
        onSaved={handleSetupSaved}
        onGoLogin={() => setView('login')}
      />
    )
  }

  if (view === 'settings') {
    return <SettingsScreen settings={settings} onBack={() => setView('login')} />
  }

  if (!signedIn) {
    if (view === 'signup') {
      return <SignupScreen onSignup={handleSignup} onGoLogin={() => setView('login')} notice={notice} />
    }
    if (view === 'forgot') {
      return <ForgotScreen onRequestReset={handleRequestReset} onGoLogin={() => setView('login')} />
    }
    return (
      <LoginScreen
        onLogin={handleLogin}
        onGoSignup={() => setView('signup')}
        onGoForgot={() => setView('forgot')}
        onGoSettings={() => setView('settings')}
        notice={notice}
      />
    )
  }

  return (
    <div className="min-h-[100dvh] bg-gray-100 flex flex-col">
      {/* HitPay return banner */}
      {hitpayResult && (
        <div className="px-4 pt-4 max-w-2xl mx-auto w-full">
          <div
            className={`rounded-lg border px-4 py-3 text-sm ${
              hitpayResult.error
                ? 'bg-red-50 border-red-200 text-red-700'
                : 'bg-green-50 border-green-200 text-green-700'
            }`}
          >
            {hitpayResult.error ? (
              <>
                Payment could not be confirmed: {hitpayResult.error} No order was placed.
                <button
                  type="button"
                  onClick={() => setHitpayResult(null)}
                  className="ml-2 font-semibold underline"
                >
                  Dismiss
                </button>
              </>
            ) : (
              <>
                Payment confirmed — order {hitpayResult.sgNumber || ''} booked
                {hitpayResult.totalCents ? ` · ${fmtCents(hitpayResult.totalCents)}` : ''}.
                <button
                  type="button"
                  onClick={() => {
                    setHitpayResult(null)
                    setView('orders')
                  }}
                  className="ml-2 font-semibold underline"
                >
                  View My Orders
                </button>
                <button
                  type="button"
                  onClick={() => setHitpayResult(null)}
                  className="ml-2 font-semibold underline"
                >
                  Dismiss
                </button>
              </>
            )}
          </div>
        </div>
      )}

      <main className="flex-1 min-h-0">
        {/* Delivery + GoRide tiles side by side, shown on the signed-in
            home (Book tab) only. They live in the app shell above the
            booking view; they are not part of the booking form and do not
            change booking in any way. Delivery scrolls back to the top of
            the booking form; GoRide links out to GoRide SG on Google Play. */}
        {view === 'booking' && (
          <div className="px-4 pt-3 max-w-2xl mx-auto w-full">
            <ServiceTiles
              onDelivery={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            />
          </div>
        )}
        {view === 'booking' && (
          <Booking
            customer={customer}
            prefill={bookingPrefill}
            onPrefillApplied={() => {
              setBookingPrefill(null)
              try { sessionStorage.removeItem(PREFILL_KEY) } catch {}
            }}
            onOrderPlaced={(dest) => {
              if (dest === 'orders') setView('orders')
            }}
          />
        )}
        {view === 'orders' && (
          <Orders
            onOpenAdminChat={() => goView('adminChat')}
            onBookAgain={handleBookAgain}
            onOpenFeedback={() => goView('feedback')}
          />
        )}
        {view === 'feedback' && <Feedback />}
        {view === 'account' && (
          <AccountScreen
            customer={customer}
            onLogout={handleLogout}
            onDelete={handleDeleteAccount}
          />
        )}
      </main>

      {/* Bottom navigation — signed-in only; disabled while chat is locked */}
      <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 z-20">
        <div className="max-w-2xl mx-auto grid grid-cols-4">
          {[
            { key: 'booking', label: 'Book' },
            { key: 'orders', label: 'My Orders' },
            { key: 'feedback', label: 'Feedback' },
            { key: 'account', label: 'Account' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => goView(t.key)}
              disabled={chatLocked}
              className={`py-3.5 text-sm font-semibold disabled:opacity-40 ${
                view === t.key ? 'text-brand-600' : 'text-gray-500'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Account page: "Signed in as …" with Sign out, and Delete my account
// (password confirmation).
// ---------------------------------------------------------------------------

function AccountScreen({ customer, onLogout, onDelete }) {
  const [showDelete, setShowDelete] = useState(false)
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmText, setConfirmText] = useState('')

  const submitDelete = async (e) => {
    e.preventDefault()
    setError('')
    if (!password) {
      setError('Enter your password to confirm deletion.')
      return
    }
    if (confirmText.trim().toUpperCase() !== 'DELETE') {
      setError('Type DELETE to confirm.')
      return
    }
    setBusy(true)
    try {
      await onDelete(password)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-5 pb-24">
      <h1 className="text-xl font-bold mb-3">Account</h1>
      <div className="rounded-2xl bg-white border border-gray-200 p-4">
        <div className="text-sm text-gray-500">Signed in as</div>
        <div className="font-bold text-lg">{customer?.name || 'Customer'}</div>
        <div className="text-sm text-gray-600">{customer?.phone || ''}</div>
        <div className="text-sm text-gray-600">{customer?.email || ''}</div>
        <button
          type="button"
          onClick={onLogout}
          className="mt-4 w-full rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-semibold text-gray-700"
        >
          Sign out
        </button>
      </div>

      <div className="rounded-2xl bg-white border border-red-200 p-4 mt-4">
        <h2 className="font-bold text-red-700">Delete my account</h2>
        <p className="text-sm text-gray-600 mt-1">
          This permanently deletes your account and signs you out. Your past orders stay in
          the records anonymised — your name and contact details are removed from them.
        </p>
        {!showDelete ? (
          <button
            type="button"
            onClick={() => setShowDelete(true)}
            className="mt-3 w-full rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white"
          >
            Delete my account
          </button>
        ) : (
          <form onSubmit={submitDelete} className="mt-3 space-y-3">
            {error && (
              <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
                {error}
              </div>
            )}
            <PasswordField
              label="Confirm with your password"
              value={password}
              onChange={setPassword}
              placeholder="Your password"
              autoComplete="current-password"
            />
            <div>
              <label className="block text-xs font-semibold text-gray-500 mb-1">
                Type DELETE to confirm
              </label>
              <input
                type="text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="DELETE"
                autoComplete="off"
                className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={busy}
                className="flex-1 rounded-lg bg-red-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                {busy ? 'Deleting…' : 'Delete my account'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDelete(false)
                  setPassword('')
                  setConfirmText('')
                  setError('')
                }}
                className="flex-1 rounded-lg border border-gray-300 py-2.5 text-sm font-semibold text-gray-700"
              >
                Keep my account
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
