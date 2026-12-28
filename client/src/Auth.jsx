import { useEffect, useRef, useState } from 'react'
import PasswordField from './PasswordField'
import ServiceTiles from './ServiceTiles'
import {
  getSupabaseSettings,
  saveSupabaseKey,
  getHitPaySettings,
  saveHitPayCredentials,
} from './api'
import { normalizeLoginId, loginIdError } from './utils'

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function ErrorBox({ error }) {
  if (!error) return null
  return (
    <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
      {error}
    </div>
  )
}

function NoticeBox({ notice }) {
  if (!notice) return null
  return (
    <div className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
      {notice}
    </div>
  )
}

const inputCls =
  'w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:bg-gray-100'
const primaryBtn =
  'w-full rounded-lg bg-brand-600 py-3 text-base font-semibold text-white hover:bg-brand-700 disabled:opacity-50'
const secondaryBtn =
  'w-full rounded-lg border border-gray-300 bg-white py-3 text-base font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50'

// ---------------------------------------------------------------------------
// Sign-in presentation: vertical gradient (deep navy #071426 at the top
// flowing into sky blue #87cefa at the bottom), a brand header ("SG DELIVERY"
// in gold with a thin orange band above it), and the form wrapped in a white
// rounded card with a soft shadow. Fixed full-height panel while signed out
// — the page itself cannot scroll, bounce or slide; only the form area
// inside scrolls, and only when a form is taller than the screen.
// Regular sizes: text-2xl heading, normal inputs/buttons; the whole login
// form fits one phone screen.
// ---------------------------------------------------------------------------

function AuthShell({ children }) {
  return (
    <div
      className="h-[100dvh] overflow-hidden flex flex-col items-center"
      style={{ background: 'linear-gradient(180deg, #071426 0%, #0f2a4a 45%, #87cefa 100%)' }}
    >
      <div className="w-full h-1.5 shrink-0" style={{ backgroundColor: '#ff6b35' }} />
      <div className="w-full max-w-md shrink-0 px-5 pt-5 pb-4 text-center">
        <div
          className="text-2xl font-extrabold tracking-wide"
          style={{ color: '#e6b93d' }}
        >
          SG DELIVERY
        </div>
        <div className="text-sm text-white mt-1">Ride + Delivery in one app</div>
      </div>
      <div className="w-full max-w-md flex-1 min-h-0 flex flex-col px-5 pb-6 overflow-y-auto nice-scroll">
        <div className="flex-1 flex flex-col rounded-2xl bg-white px-5 py-6 shadow-[0_10px_30px_rgba(0,0,0,0.35)]">
          {children}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

export function LoginScreen({ onLogin, onGoSignup, onGoForgot, notice }) {
  const [loginId, setLoginId] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const loginIdRef = useRef(null)

  // Delivery tile on the login screen: you are already in the sign-in
  // flow, so it focuses the phone/email field.
  const focusLogin = () => loginIdRef.current?.focus()

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!loginId.trim() || !password) {
      setError('Enter your phone number or email and your password.')
      return
    }
    const idError = loginIdError(loginId)
    if (idError) {
      setError(idError)
      return
    }
    setBusy(true)
    try {
      await onLogin(normalizeLoginId(loginId), password)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col justify-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Log in</h1>
        <p className="text-sm text-gray-700 mb-6">Welcome back to SG Delivery.</p>
        <form onSubmit={submit} className="space-y-4">
          <NoticeBox notice={notice} />
          <ErrorBox error={error} />
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">
              Phone number or email
            </label>
            <input
              type="text"
              ref={loginIdRef}
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              placeholder="Phone number or email"
              autoComplete="username"
              className={inputCls}
            />
            <p className="mt-1 text-xs text-gray-600">
              Use your 8-digit SG mobile number (with or without +65) or the email on your
              account.
            </p>
          </div>
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            placeholder="Password"
            autoComplete="current-password"
          />
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Logging in…' : 'Log in'}
          </button>
          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={onGoForgot}
              className="text-sm font-medium text-brand-700 hover:text-brand-600"
            >
              Forgot password?
            </button>
            <button
              type="button"
              onClick={onGoSignup}
              className="text-sm font-medium text-brand-700 hover:text-brand-600"
            >
              Sign up new customer
            </button>
          </div>
        </form>
        {/* Delivery + GoRide tiles side by side. Delivery focuses the
            sign-in form (you sign in to book); GoRide links out to
            GoRide SG on Google Play. Visible without logging in. */}
        <div className="mt-6 border-t border-gray-200 pt-5">
          <ServiceTiles onDelivery={focusLogin} />
        </div>
      </div>
    </AuthShell>
  )
}

// ---------------------------------------------------------------------------
// Sign-up
// ---------------------------------------------------------------------------

export function SignupScreen({ onSignup, onGoLogin, notice }) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!name.trim() || !phone.trim() || !email.trim() || !password) {
      setError('Fill in your name, phone, email and password.')
      return
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.')
      return
    }
    setBusy(true)
    try {
      await onSignup(name.trim(), phone.trim(), email.trim(), password)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col justify-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Sign up</h1>
        <p className="text-sm text-gray-700 mb-6">Create your customer account.</p>
        <form onSubmit={submit} className="space-y-4">
          <NoticeBox notice={notice} />
          <ErrorBox error={error} />
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">Full name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              autoComplete="name"
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">Phone number</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Phone number"
              autoComplete="tel"
              className={inputCls}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-700 mb-1">Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email"
              autoComplete="email"
              className={inputCls}
            />
          </div>
          <PasswordField
            label="Password"
            value={password}
            onChange={setPassword}
            placeholder="At least 6 characters"
            autoComplete="new-password"
          />
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Creating account…' : 'Sign up'}
          </button>
          <button type="button" onClick={onGoLogin} className={secondaryBtn}>
            Back to log in
          </button>
        </form>
      </div>
    </AuthShell>
  )
}

// ---------------------------------------------------------------------------
// Forgot password — secure email link (2026-12-23). The server always
// answers with the same generic message; the single-use reset link is
// emailed to the account's registered email and lands on
// /reset-password (ResetPasswordScreen below).
// ---------------------------------------------------------------------------

export function ForgotScreen({ onRequestReset, onGoLogin }) {
  const [loginId, setLoginId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!loginId.trim()) {
      setError('Enter your phone number or email.')
      return
    }
    const idError = loginIdError(loginId)
    if (idError) {
      setError(idError)
      return
    }
    setBusy(true)
    try {
      await onRequestReset(normalizeLoginId(loginId))
      setSent(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col justify-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Reset password</h1>
        <p className="text-sm text-gray-700 mb-6">
          Enter your phone number or email. We will email a reset link to the
          email address on your account.
        </p>
        {sent ? (
          <div className="space-y-4">
            <p className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              If an account matches, we have emailed a password reset link.
              Please check your email (including spam). The link expires in
              30 minutes.
            </p>
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Back to log in
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <ErrorBox error={error} />
            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Phone number or email
              </label>
              <input
                type="text"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                placeholder="Phone number or email"
                autoComplete="username"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-gray-600">
                Use your 8-digit SG mobile number (with or without +65) or the email on your
                account. The reset link is sent to your registered email.
              </p>
            </div>
            <button type="submit" disabled={busy} className={primaryBtn}>
              {busy ? 'Sending…' : 'Email me a reset link'}
            </button>
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Back to log in
            </button>
          </form>
        )}
      </div>
    </AuthShell>
  )
}

// Public reset page: opened from the emailed link
// (/reset-password?token=...). The token is single-use and expires in
// 30 minutes; after a successful reset every signed-in session for the
// account is revoked, so the user logs in again with the new password.
export function ResetPasswordScreen({ token, onCompleteReset, onGoLogin }) {
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('The two passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await onCompleteReset(token, newPassword)
      setDone(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell>
      <div className="flex-1 flex flex-col justify-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Choose a new password</h1>
        <p className="text-sm text-gray-700 mb-6">
          This link can be used once. After resetting, you will be signed out
          everywhere and can log in with your new password.
        </p>
        {done ? (
          <div className="space-y-4">
            <p className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-800">
              Your password has been reset. Please log in with your new password.
            </p>
            <button type="button" onClick={onGoLogin} className={primaryBtn}>
              Go to log in
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <ErrorBox error={error} />
            <PasswordField
              label="New password"
              value={newPassword}
              onChange={setNewPassword}
              placeholder="At least 6 characters"
              autoComplete="new-password"
            />
            <PasswordField
              label="Confirm new password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              placeholder="Type it again"
              autoComplete="new-password"
            />
            <button type="submit" disabled={busy} className={primaryBtn}>
              {busy ? 'Resetting…' : 'Reset password'}
            </button>
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Back to log in
            </button>
          </form>
        )}
      </div>
    </AuthShell>
  )
}

// ---------------------------------------------------------------------------
// Setup screen (first run, no key saved) + settings area.
// Supabase Publishable key: Save tests it first (server-side).
// HitPay API key + salt: tested on save, masked thereafter.
// ---------------------------------------------------------------------------

export function SetupScreen({ settings, onSaved, onGoLogin }) {
  const [key, setKey] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!key.trim()) {
      setError('Paste the Supabase Publishable key.')
      return
    }
    setBusy(true)
    try {
      await saveSupabaseKey(key.trim())
      setSaved(true)
      onSaved()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-h-[100dvh] bg-gray-100 flex flex-col items-center px-5 py-8">
      <div className="w-full max-w-md space-y-5">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Set up SG Delivery</h1>
          <p className="text-sm text-gray-600 mt-1">
            Before you can sign in, connect this app to its Supabase database. Paste the
            Supabase <strong>Publishable</strong> key for the paylater-sg project. The key is
            tested before it is saved, and only the last 4 characters are ever shown again.
            Never paste a Secret / service_role key here — the setup will refuse it.
          </p>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-gray-500">Key saved</span>
            <span className="font-semibold">{settings?.configured ? 'Yes' : 'No'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Connected to Supabase</span>
            <span className="font-semibold">{settings?.connected ? 'Yes' : 'No'}</span>
          </div>
          {settings?.keyHint && (
            <div className="flex justify-between">
              <span className="text-gray-500">Saved key ends with</span>
              <span className="font-mono font-semibold">…{settings.keyHint}</span>
            </div>
          )}
          {settings?.projectUrl && (
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">Project</span>
              <span className="font-mono text-xs break-all text-right">{settings.projectUrl}</span>
            </div>
          )}
        </div>

        <form onSubmit={submit} className="rounded-lg border border-gray-200 bg-white p-4 space-y-3">
          <ErrorBox error={error} />
          {saved && (
            <NoticeBox notice="Key saved and connected. You can now sign in." />
          )}
          <div>
            <label className="block text-xs font-semibold text-gray-500 mb-1">
              Supabase Publishable key
            </label>
            <input
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder="sb_publishable_… or eyJ…"
              autoComplete="off"
              className={inputCls}
            />
          </div>
          <button type="submit" disabled={busy} className={primaryBtn}>
            {busy ? 'Testing key…' : 'Save key'}
          </button>
          {settings?.configured && settings?.connected && (
            <button type="button" onClick={onGoLogin} className={secondaryBtn}>
              Continue to sign in
            </button>
          )}
        </form>

        <HitPaySettings />
      </div>
    </div>
  )
}

// HitPay key + salt settings. Reachable from setup and from the sign-in page.
export function HitPaySettings() {
  const [status, setStatus] = useState(null)
  const [apiKey, setApiKey] = useState('')
  const [salt, setSalt] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    getHitPaySettings()
      .then((d) => {
        if (alive) setStatus(d)
      })
      .catch(() => {
        if (alive) setStatus(null)
      })
    return () => {
      alive = false
    }
  }, [])

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    setNotice('')
    if (!apiKey.trim() || !salt.trim()) {
      setError('Enter both the HitPay API key and the salt.')
      return
    }
    setBusy(true)
    try {
      const d = await saveHitPayCredentials(apiKey.trim(), salt.trim())
      setNotice('HitPay connected. Card payments will now go through HitPay checkout.')
      setApiKey('')
      setSalt('')
      setStatus(d)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 space-y-3">
      <h2 className="text-base font-bold text-gray-900">HitPay payments</h2>
      <p className="text-sm text-gray-600">
        Paste the HitPay API key and salt to take real card payments through HitPay hosted
        checkout. The key is tested against HitPay before it is saved and is masked
        afterwards. Until a key is saved, card payments are recorded in the app only.
      </p>
      <div className="text-sm flex justify-between">
        <span className="text-gray-500">HitPay connected</span>
        <span className="font-semibold">
          {status?.hitpayConfigured || status?.hitpayConnected ? 'Yes' : 'No'}
        </span>
      </div>
      {status?.keyHint && (
        <div className="text-sm flex justify-between">
          <span className="text-gray-500">Saved key ends with</span>
          <span className="font-mono font-semibold">…{status.keyHint}</span>
        </div>
      )}
      <form onSubmit={submit} className="space-y-3">
        <ErrorBox error={error} />
        <NoticeBox notice={notice} />
        <div>
          <label className="block text-xs font-semibold text-gray-500 mb-1">HitPay API key</label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="HitPay API key"
            autoComplete="off"
            className={inputCls}
          />
        </div>
        <div>
          <label className="block text-xs font-semibold text-gray-500 mb-1">HitPay salt</label>
          <input
            type="password"
            value={salt}
            onChange={(e) => setSalt(e.target.value)}
            placeholder="HitPay salt"
            autoComplete="off"
            className={inputCls}
          />
        </div>
        <button type="submit" disabled={busy} className={primaryBtn}>
          {busy ? 'Testing with HitPay…' : 'Save HitPay credentials'}
        </button>
      </form>
    </div>
  )
}

// Settings view (no link from the sign-in page): Supabase status + HitPay.
export function SettingsScreen({ settings, onBack }) {
  return (
    <div className="min-h-[100dvh] bg-gray-100 flex flex-col items-center px-5 py-8">
      <div className="w-full max-w-md space-y-5">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
          <button
            type="button"
            onClick={onBack}
            className="text-sm font-medium text-brand-600"
          >
            Back to sign in
          </button>
        </div>
        <div className="rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-gray-500">Supabase key saved</span>
            <span className="font-semibold">{settings?.configured ? 'Yes' : 'No'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">Connected to Supabase</span>
            <span className="font-semibold">{settings?.connected ? 'Yes' : 'No'}</span>
          </div>
          {settings?.keyHint && (
            <div className="flex justify-between">
              <span className="text-gray-500">Saved key ends with</span>
              <span className="font-mono font-semibold">…{settings.keyHint}</span>
            </div>
          )}
          {settings?.projectUrl && (
            <div className="flex justify-between gap-2">
              <span className="text-gray-500">Project</span>
              <span className="font-mono text-xs break-all text-right">{settings.projectUrl}</span>
            </div>
          )}
          <p className="text-xs text-gray-500 pt-1">
            To replace the saved Supabase key, use the setup screen on first run or set the
            SUPABASE_PUBLISHABLE_KEY environment variable on the server.
          </p>
        </div>
        <HitPaySettings />
      </div>
    </div>
  )
}
