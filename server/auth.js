// Auth: password hashing and sessions, per SPEC §2.
// Formulas verified against live rows 2026-12-01 — do not change them.
//   password hash: SHA-256 hex of "sg-delivery-customer:<phone>:<password>"
//   session token stored as SHA-256 hex of "sg-delivery-session:<token>"
const crypto = require('crypto');
const sb = require('./supabase');

function normalizePhone(phone) {
  return String(phone || '').replace(/[\s-]/g, '');
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function hashPassword(phone, password) {
  return crypto.createHash('sha256')
    .update(`sg-delivery-customer:${normalizePhone(phone)}:${password}`)
    .digest('hex');
}

function hashSessionToken(token) {
  return crypto.createHash('sha256')
    .update(`sg-delivery-session:${token}`)
    .digest('hex');
}

function newSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

async function createSession(accountId) {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await sb.post('delivery_sessions', {
    token: hashSessionToken(token),
    role: 'customer',
    account_id: accountId,
    expires_at: expiresAt,
  });
  return { token, expiresAt };
}

async function verifySession(token) {
  if (!token || typeof token !== 'string') return null;
  const rows = await sb.get('delivery_sessions', {
    select: 'id,token,role,account_id,expires_at',
    token: `eq.${hashSessionToken(token)}`,
    role: 'eq.customer',
    limit: '1',
  });
  if (!rows || !rows.length) return null;
  const row = rows[0];
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

async function deleteSession(token) {
  if (!token) return;
  await sb.del('delivery_sessions', { token: `eq.${hashSessionToken(token)}` });
}

async function deleteSessionsForAccount(accountId) {
  await sb.del('delivery_sessions', { account_id: `eq.${accountId}` });
}

// Find a customer row by phone (normalised) or email (lowercased).
async function findCustomerByLoginId(loginId) {
  const phone = normalizePhone(loginId);
  const email = normalizeEmail(loginId);
  const rows = await sb.get('delivery_customers', {
    select: 'id,name,phone,email,password_hash,created_at',
    or: `(phone.eq.${phone},email.eq.${email})`,
    limit: '2',
  });
  return rows && rows[0] ? rows[0] : null;
}

function publicCustomer(row) {
  return { id: row.id, name: row.name, phone: row.phone, email: row.email };
}

// Luhn check for in-app card recording (card numbers are never stored).
function luhnOk(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = parseInt(digits[i], 10);
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function cardBrand(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  if (/^6/.test(digits)) return 'Discover';
  return 'Card';
}

function expiryValid(expiry) {
  const m = String(expiry || '').trim().match(/^(\d{2})\/(\d{2})$/);
  if (!m) return false;
  const month = parseInt(m[1], 10);
  let year = 2000 + parseInt(m[2], 10);
  if (month < 1 || month > 12) return false;
  const end = new Date(year, month, 0, 23, 59, 59); // last day of expiry month
  return end.getTime() >= Date.now();
}

module.exports = {
  normalizePhone,
  normalizeEmail,
  hashPassword,
  hashSessionToken,
  newSessionToken,
  createSession,
  verifySession,
  deleteSession,
  deleteSessionsForAccount,
  findCustomerByLoginId,
  publicCustomer,
  luhnOk,
  cardBrand,
  expiryValid,
};
