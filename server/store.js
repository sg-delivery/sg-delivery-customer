// Server-side store: a JSON file holding ONLY app configuration — never
// customer data, never passwords, never card details, never a Supabase
// Secret (service_role) key. Keys:
//   supabase_publishable_key, hitpay_api_key, hitpay_salt,
//   ai_admin_replies_enabled ("on" | "off", default "on"),
//   hitpay_pending (object keyed by HitPay payment-request id -> parked booking)
// Writes are atomic (temp file + rename). Never committed (see .gitignore).
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const TMP_PATH = path.join(DATA_DIR, 'store.json.tmp');

function defaults() {
  return {
    supabase_publishable_key: '',
    hitpay_api_key: '',
    hitpay_salt: '',
    ai_admin_replies_enabled: 'on',
    hitpay_pending: {},
  };
}

let cache = null;

function load() {
  if (cache) return cache;
  let data = defaults();
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      data = { ...defaults(), ...raw };
    }
  } catch (e) {
    console.error('[store] failed to read store.json, using defaults:', e.message);
  }
  // Never keep a legacy Secret key entry, even if one was written by an
  // older build. The Publishable key is the only Supabase key this app holds.
  if (data.supabase_secret_key) delete data.supabase_secret_key;
  if (data.supabase_service_role_key) delete data.supabase_service_role_key;
  cache = data;
  return cache;
}

function save(patch) {
  const data = { ...load(), ...patch };
  if (data.supabase_secret_key) delete data.supabase_secret_key;
  if (data.supabase_service_role_key) delete data.supabase_service_role_key;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(TMP_PATH, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(TMP_PATH, STORE_PATH);
  cache = data;
  return data;
}

function get(key) {
  return load()[key];
}

module.exports = { load, save, get, STORE_PATH };
