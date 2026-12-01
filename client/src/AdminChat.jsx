import { useCallback, useEffect, useRef, useState } from 'react'
import {
  getCustomerAdminChat,
  getToken,
  normMessage,
  sendCustomerAdminMessage,
} from './api'

// Message Admin chat — fixed panel: header pinned at top, message box
// pinned at bottom, only the messages scroll.
// While a message is unsent / sending / awaiting reply, navigation is locked
// and a "Leave chat" bar is the one deliberate way out.

export default function AdminChat({ onLeave, onLockChange }) {
  const [messages, setMessages] = useState([])
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const bottomRef = useRef(null)

  const load = useCallback(async () => {
    try {
      const data = await getCustomerAdminChat(getToken())
      const raw = Array.isArray(data.messages) ? data.messages : Array.isArray(data) ? data : []
      setMessages(raw.map(normMessage).filter(Boolean))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages])

  // Locked while a message is sending / awaiting a reply.
  const locked = sending
  useEffect(() => {
    onLockChange?.(locked)
  }, [locked, onLockChange])

  const send = async (e) => {
    e.preventDefault()
    if (!body.trim() || sending) return
    const text = body.trim()
    setBody('')
    setSending(true)
    setError('')
    try {
      // Optimistic local echo while the request is in flight.
      setMessages((prev) => [
        ...prev,
        { id: `pending-${Date.now()}`, sender: 'customer', body: text, createdAt: new Date().toISOString(), pending: true },
      ])
      await sendCustomerAdminMessage(getToken(), text)
      await load()
    } catch (err) {
      setError(err.message)
      setMessages((prev) => prev.filter((m) => !m.pending))
      setBody(text)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="h-[100dvh] flex flex-col bg-gray-100 overflow-hidden">
      {/* Pinned header */}
      <header className="shrink-0 bg-white border-b border-gray-200 px-4 py-3 flex items-center gap-3 z-10">
        <button
          type="button"
          onClick={onLeave}
          disabled={locked}
          className="text-brand-600 font-bold text-lg disabled:opacity-40"
          aria-label="Back to My Orders"
        >
          ‹
        </button>
        <div className="flex-1">
          <div className="font-bold">Message Admin</div>
          <div className="text-xs text-gray-500">SG Delivery support</div>
        </div>
      </header>

      {/* Leave-chat bar — the one way out while navigation is locked */}
      {locked && (
        <div className="shrink-0 bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center justify-between gap-3">
          <span className="text-xs text-amber-800">
            Your message is sending — navigation is paused until the reply arrives.
          </span>
          <button
            type="button"
            onClick={onLeave}
            className="shrink-0 rounded-full bg-amber-600 px-3 py-1 text-xs font-semibold text-white"
          >
            Leave chat
          </button>
        </div>
      )}

      {/* Messages — the only scrolling area */}
      <div className="flex-1 min-h-0 overflow-y-auto nice-scroll px-4 py-4 space-y-3">
        {loading && <div className="text-sm text-gray-500">Loading conversation…</div>}
        {!loading && messages.length === 0 && (
          <div className="rounded-2xl bg-white border border-gray-200 p-4 text-sm text-gray-600">
            Ask about an order, a payment, or your account. The admin will reply here.
          </div>
        )}
        {messages.map((m, i) => {
          if (m.sender === 'customer') {
            return (
              <div key={m.id || i} className="flex justify-end">
                <div
                  className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                    m.pending ? 'bg-brand-300 text-white opacity-70' : 'bg-brand-600 text-white'
                  }`}
                >
                  {m.body}
                </div>
              </div>
            )
          }
          return (
            <div key={m.id || i} className="flex justify-start">
              <div className="max-w-[80%] rounded-2xl bg-white border border-gray-200 px-3 py-2 text-sm">
                <div className="text-[11px] font-semibold text-gray-500 mb-0.5">
                  {m.sender === 'ai' ? 'SG Delivery assistant · AI' : 'Admin'}
                </div>
                {m.body}
              </div>
            </div>
          )
        })}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="shrink-0 px-4 pb-1 text-sm text-red-600">{error}</div>
      )}

      {/* Pinned message box */}
      <form onSubmit={send} className="shrink-0 bg-white border-t border-gray-200 px-4 py-3 flex gap-2">
        <input
          type="text"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Type your message…"
          maxLength={1000}
          className="flex-1 rounded-full border border-gray-300 px-4 py-2.5 text-sm outline-none focus:border-brand-500"
        />
        <button
          type="submit"
          disabled={sending || !body.trim()}
          className="rounded-full bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
        >
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
    </div>
  )
}
