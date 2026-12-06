import { useEffect, useState } from 'react'
import {
  getToken,
  listCustomerOrders,
  normOrder,
  submitCustomerFeedback,
} from './api'
import { composeAddress, formatDateTime } from './utils'

// Customer feedback form: optional 1–5 star rating, a message (required),
// and an optional order picker listing the customer's delivered orders.
// On success the form clears and shows a plain confirmation. On failure
// the error is shown plainly and the message is kept so it can be retried.
export default function Feedback() {
  const [rating, setRating] = useState(null) // 1–5, or null (not rated)
  const [message, setMessage] = useState('')
  const [orderId, setOrderId] = useState('')
  const [deliveredOrders, setDeliveredOrders] = useState([])
  const [ordersError, setOrdersError] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Load the customer's delivered orders for the optional order picker.
  // A failure here never blocks the form — the picker just stays empty.
  useEffect(() => {
    let alive = true
    listCustomerOrders(getToken(), 50)
      .then((data) => {
        if (!alive) return
        const raw = Array.isArray(data.orders) ? data.orders : Array.isArray(data) ? data : []
        setDeliveredOrders(raw.map(normOrder).filter(Boolean).filter((o) => o.status === 'delivered'))
      })
      .catch((err) => {
        if (!alive) return
        setOrdersError(err.message)
      })
    return () => {
      alive = false
    }
  }, [])

  const submit = async (e) => {
    e.preventDefault()
    if (submitting) return
    if (!message.trim()) {
      setError('Please write your feedback first.')
      return
    }
    setError('')
    setSubmitting(true)
    try {
      await submitCustomerFeedback(getToken(), {
        rating,
        message: message.trim(),
        orderId: orderId || null,
      })
      // Success: clear the form and show the confirmation.
      setRating(null)
      setMessage('')
      setOrderId('')
      setSent(true)
    } catch (err) {
      // Failed: say so plainly and keep the message (and rating / order)
      // so the customer can retry without retyping.
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-5 pb-24">
      <h1 className="text-xl font-bold mb-3">Feedback</h1>
      <p className="text-sm text-gray-600 mb-4">
        Tell us how your delivery went. Your feedback goes straight to our team.
      </p>

      {sent && (
        <div className="rounded-2xl bg-green-50 border border-green-200 p-4 mb-4">
          <div className="font-bold text-green-700">Thanks — your feedback is sent.</div>
          <button
            type="button"
            onClick={() => setSent(false)}
            className="mt-2 text-sm font-semibold text-green-700 underline"
          >
            Send more feedback
          </button>
        </div>
      )}

      <form onSubmit={submit} className="rounded-2xl bg-white border border-gray-200 shadow-sm p-4 space-y-4">
        {error && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}

        <div>
          <div className="text-sm font-semibold mb-1">How was your delivery?</div>
          <div className="flex gap-1" role="group" aria-label="Star rating">
            {[1, 2, 3, 4, 5].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setRating(rating === n ? null : n)}
                aria-label={`${n} star${n > 1 ? 's' : ''}`}
                aria-pressed={rating === n}
                className={`text-3xl leading-none px-1 py-1 ${
                  rating !== null && n <= rating ? 'text-amber-500' : 'text-gray-300'
                }`}
              >
                ★
              </button>
            ))}
          </div>
          <div className="text-xs text-gray-500 mt-1">
            {rating ? `${rating} out of 5 stars` : 'Tap a star to rate — optional. Tap again to clear.'}
          </div>
        </div>

        <div>
          <label htmlFor="feedback-order" className="block text-sm font-semibold mb-1">
            About an order (optional)
          </label>
          <select
            id="feedback-order"
            value={orderId}
            onChange={(e) => setOrderId(e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-sm bg-white outline-none focus:border-brand-500"
          >
            <option value="">No specific order</option>
            {deliveredOrders.map((o) => (
              <option key={o.id || o.sgNumber} value={o.id}>
                {o.sgNumber} · {composeAddress(o.pickupAddress, o.pickupLevel, o.pickupUnit)} →{' '}
                {composeAddress(o.dropoffAddress, o.dropoffLevel, o.dropoffUnit)}
                {o.createdAt ? ` · ${formatDateTime(o.createdAt)}` : ''}
              </option>
            ))}
          </select>
          {ordersError && (
            <div className="text-xs text-gray-500 mt-1">
              Your delivered orders could not be loaded — you can still send feedback without one.
            </div>
          )}
          {deliveredOrders.length === 0 && !ordersError && (
            <div className="text-xs text-gray-500 mt-1">No delivered orders to attach yet.</div>
          )}
        </div>

        <div>
          <label htmlFor="feedback-message" className="block text-sm font-semibold mb-1">
            Your feedback
          </label>
          <textarea
            id="feedback-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Tell us what went well, or what we can do better…"
            rows={4}
            maxLength={1000}
            className="w-full rounded-lg border border-gray-300 px-3 py-2.5 text-base outline-none focus:border-brand-500"
          />
          <div className="text-xs text-gray-400 text-right">{message.length}/1000</div>
        </div>

        <button
          type="submit"
          disabled={submitting || !message.trim()}
          className="w-full rounded-lg bg-brand-600 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {submitting ? 'Sending…' : 'Send feedback'}
        </button>
      </form>
    </div>
  )
}
