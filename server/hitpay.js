// HitPay (https://api.hit-pay.com/v1). Card checkout only, SGD.
// The API key + salt live in the server store (never in Supabase, never in
// the client). The salt is not sent to the API — it is for webhook
// signature verification — but both must be present for hitpayConnected.
const HITPAY_BASE = 'https://api.hit-pay.com/v1';

function headers(apiKey) {
  return {
    'X-BUSINESS-API-KEY': apiKey,
    'X-Requested-With': 'XMLHttpRequest',
    'Content-Type': 'application/json',
  };
}

async function hitpayFetch(apiKey, path, opts = {}) {
  const res = await fetch(`${HITPAY_BASE}${path}`, {
    method: opts.method || 'GET',
    headers: headers(apiKey),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.error)) || (typeof data === 'string' ? data : '') || `HitPay request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Read-only probe that creates nothing: list payment requests (limit 1).
// Used to test a key before saving it.
async function testCredentials(apiKey) {
  await hitpayFetch(apiKey, '/payment-requests?limit=1');
  return true;
}

async function createPaymentRequest(apiKey, { amountCents, reference, redirectUrl, name, email }) {
  const amount = (amountCents / 100).toFixed(2);
  const data = await hitpayFetch(apiKey, '/payment-requests', {
    method: 'POST',
    body: {
      amount,
      currency: 'SGD',
      reference_number: reference,
      redirect_url: redirectUrl,
      payment_methods: ['card'],
      ...(name ? { name } : {}),
      ...(email ? { email } : {}),
    },
  });
  return data; // { id, url, ... }
}

async function getPaymentRequest(apiKey, id) {
  return hitpayFetch(apiKey, `/payment-requests/${encodeURIComponent(id)}`);
}

function newReference() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `HP-${s}`;
}

module.exports = { HITPAY_BASE, testCredentials, createPaymentRequest, getPaymentRequest, newReference };
