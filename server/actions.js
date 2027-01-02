// All 20 API actions (SPEC §5) + the HitPay / AI settings endpoints
// (SPEC §5 items 7 and 12). Every action is POST /api/<camelCaseName> with
// a JSON body, returning {ok:true, ...} or {ok:false, error:"..."}.
const sb = require('./supabase');
const autoCancel = require('./auto-cancel');
const store = require('./store');
const auth = require('./auth');
const fare = require('./fare');
const search = require('./search');
const hitpay = require('./hitpay');
const ai = require('./ai');
const holding = require('./holding-reply');
const { createPasswordReset } = require('./password-reset');

function err(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  throw e;
}

function requireFields(body, fields) {
  for (const f of fields) {
    if (body[f] === undefined || body[f] === null || String(body[f]).trim() === '') {
      err(`Please fill in ${f}.`);
    }
  }
}


const autoCancelAdapter = {
  listSearching: () => sb.get('delivery_orders', {
    select: 'id,status,created_at,scheduled_at,pickup_at,pickup_window_start,pickup_window_end,driver_phone,driver_name,accepted_at,payment_method,payment_status',
    status: 'eq.searching', order: 'created_at.asc', limit: '1000',
  }),
  cancelIfSearching: (row, patch) => sb.patch('delivery_orders', patch, {
    id: `eq.${row.id}`, status: 'eq.searching',
  }),
};

function tokenFrom(body) {
  return body.token || body.customerToken || '';
}

async function requireCustomer(body) {
  const session = await auth.verifySession(tokenFrom(body));
  if (!session) err('Your session has expired. Please sign in again.', 401);
  const rows = await sb.get('delivery_customers', {
    select: 'id,name,phone,email',
    id: `eq.${session.account_id}`,
    limit: '1',
  });
  if (!rows || !rows.length) err('Your account could not be found. Please sign in again.', 401);
  return { customer: rows[0], session };
}

// --- SG order numbers: creation rank, 1-based, by created_at asc, id asc ---
async function orderIdRank() {
  const rows = await sb.get('delivery_orders', {
    select: 'id',
    order: 'created_at.asc,id.asc',
    limit: '10000',
  });
  const map = new Map();
  (rows || []).forEach((r, i) => map.set(r.id, i + 1));
  return map;
}

function sgNumber(n) {
  return `SG-${String(n).padStart(5, '0')}`;
}

// Parse an SG display number ("SG-00027", "sg-27", 27, "27") to its
// creation rank, or null when it is not one.
function parseSgRank(value) {
  if (value === undefined || value === null || value === '') return null;
  const m = String(value).trim().match(/^(?:SG-)?0*(\d+)$/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

// Resolve any order reference the client may send to {uuid, rank}.
// Mirrors the driver server (2026-12-23 Accept fix): the old resolver
// treated every input as a plain creation rank, so a real database id
// picked the wrong order whenever identity ids have gaps. The client
// now sends id + sgId + sgNumber together (see api.js orderRef), and
// this resolver accepts every shape, in order:
//   1. exact database id — number, numeric string or uuid string,
//      compared as text so bigint-as-string and uuid ids both match;
//   2. SG display number / sgId — the creation rank (SG-00027 -> 27th
//      order), which is what the customer sees on the card;
//   3. legacy plain number treated as rank (old clients).
// Exact id wins over rank.
async function resolveOrderRef(ref) {
  const body = ref && typeof ref === 'object' ? ref : { id: ref };
  const rawId = body.id ?? body.orderId ?? body.order_id;
  const rows = await sb.get('delivery_orders', {
    select: 'id',
    order: 'created_at.asc,id.asc',
    limit: '10000',
  });
  const list = rows || [];
  if (rawId !== undefined && rawId !== null && String(rawId).trim() !== '') {
    const rawText = String(rawId).trim();
    const exactIdx = list.findIndex(
      (r) => String(r.id) === rawText
        || (/^\d+$/.test(rawText) && Number(r.id) === Number(rawText)),
    );
    if (exactIdx >= 0) return { uuid: list[exactIdx].id, rank: exactIdx + 1 };
  }
  const rank = parseSgRank(body.sgNumber ?? body.sg_number)
    ?? parseSgRank(body.sgId ?? body.sg_id)
    ?? (typeof rawId === 'string' && /^SG-/i.test(rawId.trim()) ? parseSgRank(rawId) : null);
  if (rank !== null) {
    const row = list[rank - 1];
    if (!row) err('That order could not be found.');
    return { uuid: row.id, rank };
  }
  const legacyRank = parseSgRank(rawId);
  if (legacyRank !== null && list[legacyRank - 1]) {
    return { uuid: list[legacyRank - 1].id, rank: legacyRank };
  }
  err('That order number is not valid.');
}

async function getOrderByUuid(uuid) {
  const rows = await sb.get('delivery_orders', { select: '*', id: `eq.${uuid}`, limit: '1' });
  if (!rows || !rows.length) err('That order could not be found.');
  return rows[0];
}

// Resolve the order in the request body AND prove it belongs to the
// signed-in customer. Cancel / order-chat used to need no session at
// all — anyone who knew an order's rank could cancel it, read its
// chat or post into it. Every customer order action goes through here.
async function requireOwnOrder(body) {
  const { customer } = await requireCustomer(body);
  await autoCancel.sweepExpiredOrdersSafely(autoCancelAdapter);
  const { uuid, rank } = await resolveOrderRef(body);
  const order = await getOrderByUuid(uuid);
  if (String(order.customer_id) !== String(customer.id)) {
    err('That order could not be found on your account.', 403);
  }
  return { customer, order, uuid, rank };
}

// Split a unit like "#09-453", "#453", "Level 09" or "09-453" (or separate
// level/unit fields) into level/unit. The client sends the composed form
// inside address objects AND flat pickupLevel/pickupUnit fields — both are
// accepted; buildOrderRow prefers the flat fields when present.
function splitLevelUnit(addr) {
  if (!addr) return { level: null, unit: null };
  if (addr.level || addr.unit) {
    let level = addr.level || null;
    let unit = addr.unit || null;
    if (unit && !level) {
      const u = String(unit).trim().replace(/^#/, '');
      if (/^\d+\s*-\s*\d+$/.test(u)) {
        const [l, uu] = u.split('-');
        level = l.trim(); unit = uu.trim();
      } else {
        unit = u;
      }
    }
    if (level && /^level\s+/i.test(String(level))) level = String(level).replace(/^level\s+/i, '').trim();
    if (unit && /^level\s+/i.test(String(unit))) {
      level = String(unit).replace(/^level\s+/i, '').trim();
      unit = null;
    }
    return { level: level ? String(level) : null, unit: unit ? String(unit) : null };
  }
  return { level: null, unit: null };
}

// Signed, short-lived photo URL for the client (see supabase.js).
// Path columns win over legacy stored URLs, which are re-signed from
// their path when they point at our bucket. Extra columns are further
// fallbacks (e.g. delivery_photo_path for the drop-off photo, which is
// where the driver/staff upload actually stores it).
async function photoUrl(row, urlCol, pathCol, proofCol, ...extraCols) {
  const value = row[pathCol]
    || extraCols.map((c) => row[c]).find(Boolean)
    || row[proofCol]
    || row[urlCol];
  return value ? sb.signedPhotoUrl(value) : null;
}

async function shapeOrder(row, rank, driverLoc, trackingRoute = null) {
  const [pickupPhotoUrl, dropoffPhotoUrl] = await Promise.all([
    photoUrl(row, 'pickup_photo_url', 'pickup_photo_path', 'proof_pickup_photo'),
    photoUrl(row, 'dropoff_photo_url', 'dropoff_photo_path', 'proof_dropoff_photo', 'delivery_photo_path'),
  ]);
  const priceCents = row.price != null ? Math.round(Number(row.price) * 100) : null;
  const fareCents = row.fare_cents != null ? row.fare_cents : priceCents;
  const isCard = String(row.payment_method || '').toLowerCase() === 'card';
  const discountCents = fare.parsePromoMarker ? fare.parsePromoMarker(row.vehicle_type) : 0;
  const discountedFareCents = fareCents != null ? fareCents - discountCents : priceCents;
  const cardFeeCents = isCard && priceCents != null && discountedFareCents != null ? Math.max(0, priceCents - discountedFareCents) : 0;
  return {
    id: row.id,
    sgId: rank,
    sgNumber: sgNumber(rank),
    status: row.status,
    pickupAddress: row.pickup_address,
    dropoffAddress: row.dropoff_address,
    pickupLevel: row.pickup_level,
    pickupUnit: row.pickup_unit,
    dropoffLevel: row.dropoff_level,
    dropoffUnit: row.dropoff_unit,
    pickupLat: row.pickup_lat,
    pickupLng: row.pickup_lng,
    dropoffLat: row.dropoff_lat,
    dropoffLng: row.dropoff_lng,
    stops: row.stops || [],
    vehicle: row.vehicle,
    deliverySpeed: row.delivery_speed || 'regular',
    fareCents,
    originalFareCents: fareCents,
    discountCents,
    discountedFareCents,
    promoCode: discountCents > 0 ? (fare.parsePromoMarkerCode ? fare.parsePromoMarkerCode(row.vehicle_type) : 'NEWYEAR15') : '',
    collectCents: isCard ? 0 : discountedFareCents,
    cardFeeCents,
    totalCents: priceCents,
    price: row.price,
    paymentMethod: row.payment_method,
    paymentGateway: row.payment_gateway,
    paymentReference: row.payment_reference,
    paymentStatus: row.payment_status,
    refundNeeded: row.payment_status === 'refund_needed',
    cardBrand: row.card_brand,
    cardLast4: row.card_last4,
    senderName: row.sender_name,
    senderPhone: row.sender_phone,
    recipientName: row.recipient_name || row.receiver_name,
    recipientPhone: row.recipient_phone || row.receiver_phone,
    driverName: row.driver_name,
    driverPhone: row.driver_phone,
    driverVehicle: row.driver_vehicle,
    driverPlate: row.driver_plate,
    driverLat: driverLoc ? driverLoc.lat : null,
    driverLng: driverLoc ? driverLoc.lng : null,
    // ERP pass-through (columns added by supabase-schema-delivery-erp.sql,
    // NOT run yet as of 2026-12-09). Tolerate them missing: defaults [] / 0
    // so My Orders never breaks before the SQL runs. ERP is on top of the
    // fare, 100% to the driver, never part of the fare split.
    erpCharges: Array.isArray(row.erp_charges) ? row.erp_charges : [],
    erpTotalCents: row.erp_total_cents != null ? row.erp_total_cents : 0,
    // When the driver's last shared location was recorded (ISO string).
    // The client shows this as "Driver location updated … ago" and dims
    // the map pin once it is stale; null when no location is on file.
    driverLocUpdatedAt: driverLoc && driverLoc.updated_at ? String(driverLoc.updated_at) : null,
    trackingRoute,
    pickupPhotoUrl,
    dropoffPhotoUrl,
    distanceKm: row.distance_km,
    estimatedTime: row.estimated_time,
    scheduledAt: row.scheduled_at,
    itemLengthCm: row.item_length_cm ?? null,
    itemWidthCm: row.item_width_cm ?? null,
    itemHeightCm: row.item_height_cm ?? null,
    itemWeightKg: row.item_weight_kg ?? null,
    pickupWindowStart: row.pickup_window_start ?? null,
    pickupWindowEnd: row.pickup_window_end ?? null,
    deliveryWindowStart: row.delivery_window_start ?? null,
    deliveryWindowEnd: row.delivery_window_end ?? null,
    acceptedAt: row.accepted_at,
    pickedUpAt: row.picked_up_at,
    deliveredAt: row.delivered_at,
    cancelledBy: row.cancelled_by,
    cancelReason: row.cancel_reason,
    createdAt: row.created_at,
  };
}


// Optional parcel size / weight / time windows (2026-12-23). Blank = null;
// old clients and old orders are unaffected. Values are validated here on
// the server, never trusted from the client.
function optionalMeasure(value, label, max) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > max) err(`Please enter a valid ${label} (more than 0, up to ${max}).`);
  return Math.round(n * 100) / 100;
}
function optionalWindow(startValue, endValue, label) {
  const hasStart = !(startValue === undefined || startValue === null || String(startValue).trim() === '');
  const hasEnd = !(endValue === undefined || endValue === null || String(endValue).trim() === '');
  if (!hasStart && !hasEnd) return { start: null, end: null };
  if (!hasStart || !hasEnd) err(`Please choose both ${label} window start and end, or leave both blank.`);
  const start = new Date(startValue); const end = new Date(endValue);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) err(`Please choose a valid ${label} time window.`);
  if (end <= start) err(`The ${label} window end must be after its start.`);
  if (end.getTime() - start.getTime() > 7 * 24 * 60 * 60 * 1000) err(`The ${label} window cannot be longer than 7 days.`);
  return { start: start.toISOString(), end: end.toISOString() };
}
function parcelDetails(fields) {
  const pickupWindow = optionalWindow(fields.pickupWindowStart, fields.pickupWindowEnd, 'pickup');
  const deliveryWindow = optionalWindow(fields.deliveryWindowStart, fields.deliveryWindowEnd, 'delivery');
  if (pickupWindow.start && deliveryWindow.end && new Date(deliveryWindow.end) < new Date(pickupWindow.start)) {
    err('The delivery window cannot end before the pickup window starts.');
  }
  return {
    item_length_cm: optionalMeasure(fields.itemLengthCm, 'item length in cm', 1000),
    item_width_cm: optionalMeasure(fields.itemWidthCm, 'item width in cm', 1000),
    item_height_cm: optionalMeasure(fields.itemHeightCm, 'item height in cm', 1000),
    item_weight_kg: optionalMeasure(fields.itemWeightKg, 'item weight in kg', 10000),
    pickup_window_start: pickupWindow.start,
    pickup_window_end: pickupWindow.end,
    delivery_window_start: deliveryWindow.start,
    delivery_window_end: deliveryWindow.end,
  };
}

// Build the delivery_orders row for a booking. `payment` carries the
// gateway/reference/brand/last4/status for the chosen payment method.
function buildOrderRow({ customer, fields, quote, payment }) {
  const pickup = fields.pickup || {};
  const dropoff = fields.dropoff || {};
  const stops = Array.isArray(fields.stops) ? fields.stops.slice(0, 3) : [];
  // Flat level/unit fields (sent by the client alongside the address
  // objects) win; otherwise parse the composed unit in the address object.
  const pLU = (fields.pickupLevel !== undefined || fields.pickupUnit !== undefined)
    ? splitLevelUnit({ level: fields.pickupLevel, unit: fields.pickupUnit })
    : splitLevelUnit(pickup);
  const dLU = (fields.dropoffLevel !== undefined || fields.dropoffUnit !== undefined)
    ? splitLevelUnit({ level: fields.dropoffLevel, unit: fields.dropoffUnit })
    : splitLevelUnit(dropoff);
  const parcel = parcelDetails(fields);
  const scheduledAt = fields.scheduleType === 'later' && fields.scheduledAt ? fields.scheduledAt : parcel.pickup_window_start;
  return {
    customer_id: customer.id,
    customer_name: customer.name,
    customer_phone: customer.phone,
    pickup_address: pickup.address,
    dropoff_address: dropoff.address,
    pickup_lat: pickup.lat != null ? Number(pickup.lat) : null,
    pickup_lng: pickup.lng != null ? Number(pickup.lng) : null,
    dropoff_lat: dropoff.lat != null ? Number(dropoff.lat) : null,
    dropoff_lng: dropoff.lng != null ? Number(dropoff.lng) : null,
    pickup_level: pLU.level,
    pickup_unit: pLU.unit,
    dropoff_level: dLU.level,
    dropoff_unit: dLU.unit,
    sender_name: fields.senderName,
    sender_phone: auth.normalizePhone(fields.senderPhone),
    recipient_name: fields.recipientName,
    recipient_phone: auth.normalizePhone(fields.recipientPhone),
    receiver_name: fields.recipientName,
    receiver_phone: auth.normalizePhone(fields.recipientPhone),
    vehicle: quote.vehicle,
    vehicle_type: quote.discountCents > 0 ? (fare.promoMarker ? fare.promoMarker(quote.promoCode, quote.discountCents) : `promo15:${quote.discountCents}`) : null,
    status: 'searching',
    payment_method: fields.paymentMethod,
    price: Number((quote.totalCents / 100).toFixed(2)),
    fare_cents: quote.fareCents,
    delivery_speed: quote.speed,
    distance_km: quote.distanceKm,
    stops: stops.map((s) => ({ address: s.address, lat: s.lat, lng: s.lng, unit: s.unit || null })),
    item_description: fields.itemType || 'Parcel',
    // Food / Non-Food (2026-12-23): only the two known values stored.
    ...(fields.itemCategory === 'food' || fields.itemCategory === 'non_food' ? { item_category: fields.itemCategory } : {}),
    // Omit blank optional columns so bookings still work before the
    // size/weight/window SQL has been run.
    ...Object.fromEntries(Object.entries(parcel).filter(([, v]) => v !== null)),
    scheduled_at: scheduledAt,
    pickup_at: scheduledAt,
    payment_gateway: payment.gateway || null,
    payment_reference: payment.reference || null,
    payment_status: payment.status || null,
    card_brand: payment.brand || null,
    card_last4: payment.last4 || null,
    // NOTE: booking notes are accepted but deliberately NOT stored (SPEC §3).
  };
}

async function insertOrderAndRank(row) {
  let inserted;
  try {
    inserted = await sb.post('delivery_orders', row);
  } catch (e) {
    const msg = String(e && e.message || e);
    // Category column not added yet: retry once without it so the
    // booking still goes through (category starts saving after SQL).
    if (/item_category|PGRST204|schema cache/i.test(msg) && 'item_category' in row) {
      const { item_category, ...rest } = row;
      inserted = await sb.post('delivery_orders', rest);
      const created2 = inserted && inserted[0] ? inserted[0] : await getOrderByUuid(row.id);
      const rankMap2 = await orderIdRank();
      return { order: created2, rank: rankMap2.get(created2.id) };
    }
    if (/item_(length|width|height|weight)|pickup_window|delivery_window|PGRST204|schema cache/i.test(msg) &&
        Object.keys(row).some((k) => /item_(length|width|height|weight)|_window_/.test(k))) {
      err('Size, weight and time-window saving is not set up yet. Please run the delivery size/weight SQL, or clear those optional fields and book again.', 503);
    }
    throw e;
  }
  const created = inserted && inserted[0] ? inserted[0] : await getOrderByUuid(row.id);
  const rankMap = await orderIdRank();
  const rank = rankMap.get(created.id);
  return { order: created, rank };
}

function hitpayConnected() {
  return Boolean(store.get('hitpay_api_key') && store.get('hitpay_salt'));
}

// ============================ Auth / account ============================

async function loginCustomer(body) {
  requireFields(body, ['loginId', 'password']);
  const row = await auth.findCustomerByLoginId(body.loginId);
  if (!row) err('No account was found for that phone number or email.');
  const hash = auth.hashPassword(row.phone, body.password);
  if (hash !== row.password_hash) err('The password is incorrect. Please try again.', 401);
  const { token } = await auth.createSession(row.id);
  return { customer: auth.publicCustomer(row), token };
}

async function registerCustomer(body) {
  requireFields(body, ['name', 'phone', 'email', 'password']);
  if (String(body.password).length < 6) err('Your password must be at least 6 characters.');
  const phone = auth.normalizePhone(body.phone);
  const email = auth.normalizeEmail(body.email);
  if (!phone) err('Please enter a phone number.');
  if (!/^\S+@\S+\.\S+$/.test(email)) err('Please enter a valid email address.');
  const existing = await sb.get('delivery_customers', {
    select: 'id,phone,email',
    or: `(phone.eq.${phone},email.eq.${email})`,
    limit: '2',
  });
  if (existing && existing.length) {
    const dup = existing[0];
    err(dup.phone === phone ? 'An account with that phone number already exists. Try signing in instead.' : 'An account with that email already exists. Try signing in instead.');
  }
  const inserted = await sb.post('delivery_customers', {
    name: String(body.name).trim(),
    phone,
    email,
    password_hash: auth.hashPassword(phone, body.password),
  });
  const row = inserted && inserted[0] ? inserted[0] : await auth.findCustomerByLoginId(phone);
  const { token } = await auth.createSession(row.id);
  return { customer: auth.publicCustomer(row), token };
}


// --- Secure email password reset (2026-12-23) ---
// Direct reset (login id + new password, no proof) is DISABLED: anyone
// who knew a phone/email could take over the account. Reset now needs
// the single-use link emailed to the account's registered email.
const passwordReset = createPasswordReset({
  db: {
    select: (t, q) => sb.get(t, q),
    insert: (t, row) => sb.post(t, row),
    update: (t, row, q) => sb.patch(t, row, q),
    remove: (t, q) => sb.del(t, q),
  },
  appName: 'SG Delivery',
  defaultAppUrl: 'https://sg-delivery-customer.onrender.com',
  roles: {
    customer: {
      table: 'delivery_customers',
      label: 'customer',
      // Separate exact-match queries (never an `or` filter built from
      // user input, which commas/parentheses could bend).
      find: async (db, loginId) => {
        const phone = auth.normalizePhone(loginId);
        const email = auth.normalizeEmail(loginId);
        if (phone) {
          const byPhone = await db.select('delivery_customers', { select: 'id,phone,email', phone: `eq.${phone}`, limit: '1' });
          if (byPhone && byPhone[0]) return byPhone[0];
        }
        if (email.includes('@')) {
          const byEmail = await db.select('delivery_customers', { select: 'id,phone,email', email: `eq.${email}`, limit: '1' });
          if (byEmail && byEmail[0]) return byEmail[0];
        }
        return null;
      },
      getById: async (db, id) => {
        const rows = await db.select('delivery_customers', { select: 'id,phone,email', id: `eq.${id}`, limit: '1' });
        return rows && rows[0] ? rows[0] : null;
      },
      email: (row) => row.email,
      passwordHash: (row, password) => auth.hashPassword(row.phone, password),
    },
  },
});

async function requestPasswordReset(body, ctx) {
  return passwordReset.request({ role: 'customer', loginId: body.loginId, ip: ctx && ctx.ip });
}

async function completePasswordReset(body) {
  return passwordReset.complete({ token: body.token, newPassword: body.newPassword, expectedRole: 'customer' });
}

async function resetCustomerPassword() {
  // Disabled 2026-12-23 — see requestPasswordReset above. Old app
  // versions calling this get a plain refusal, never a reset.
  err('Password reset now works by email link. Please update the app, tap Forgot password, and use the link sent to your registered email.', 410);
}

async function logoutCustomer(body) {
  const token = tokenFrom(body);
  if (token) await auth.deleteSession(token);
  return { loggedOut: true };
}

async function deleteCustomerAccount(body) {
  const { customer } = await requireCustomer(body);
  requireFields(body, ['password']);
  const rows = await sb.get('delivery_customers', {
    select: 'id,phone,password_hash',
    id: `eq.${customer.id}`,
    limit: '1',
  });
  const row = rows && rows[0];
  if (!row) err('Your account could not be found.', 401);
  if (auth.hashPassword(row.phone, body.password) !== row.password_hash) {
    err('The password is incorrect. Your account was not deleted.', 401);
  }
  // Anonymise past orders (orders, fares, addresses, payment ref/brand/last4
  // and recipient details stay); clear only the customer's own fields.
  await sb.patch('delivery_orders', {
    customer_id: null, customer_name: null, sender_name: null, sender_phone: null,
  }, { customer_id: `eq.${customer.id}` });
  // Delete the Message Admin conversation + its messages.
  const convs = await sb.get('delivery_admin_conversations', {
    select: 'id',
    participant_role: 'eq.customer',
    participant_id: `eq.${customer.id}`,
  });
  for (const c of convs || []) {
    await sb.del('delivery_admin_messages', { conversation_id: `eq.${c.id}` });
    await sb.del('delivery_admin_conversations', { id: `eq.${c.id}` });
  }
  await auth.deleteSessionsForAccount(customer.id);
  await sb.del('delivery_customers', { id: `eq.${customer.id}` });
  return { deleted: true };
}

// ============================ Supabase setup ============================

async function getSupabaseSettings() {
  const key = sb.getKey();
  const configured = Boolean(key);
  let connected = false;
  if (configured) {
    try { connected = await sb.probe(); } catch (e) { connected = false; }
  }
  return { configured, connected, projectUrl: sb.SUPABASE_URL, keyHint: sb.keyHint(key) };
}

async function saveSupabaseKey(body) {
  requireFields(body, ['key']);
  const key = String(body.key).trim();
  const verdict = sb.classifyKey(key);
  if (!verdict.ok) err(verdict.message);
  // A saved key can only be replaced from setup mode (no key configured)
  // or by the SUPABASE_PUBLISHABLE_KEY env var taking precedence. This is
  // deliberate: the setup screen is the one place a key is entered, and a
  // signed-in customer must not be able to re-point the app at another
  // project. To change a saved key, delete server/data/store.json (or set
  // the env var) and save again on the setup screen.
  if (sb.getKey() && !process.env.SUPABASE_PUBLISHABLE_KEY) {
    err('A Supabase key is already saved. To change it, remove the saved key (delete server/data/store.json on the server, or set the SUPABASE_PUBLISHABLE_KEY environment variable) and save the new key on the setup screen.');
  }
  let accepted = false;
  try {
    accepted = await sb.probe(key);
  } catch (e) {
    err(`Supabase could not be reached to test the key: ${e.message}`);
  }
  if (!accepted) err('Supabase did not accept that key. Please check it is the Publishable key for this project and try again.');
  store.save({ supabase_publishable_key: key });
  return { configured: true, connected: true, projectUrl: sb.SUPABASE_URL, keyHint: sb.keyHint(key) };
}

// ============================ Booking ============================

async function getQuote(body) {
  if (!body.pickup || !body.pickup.address || !body.dropoff || !body.dropoff.address) {
    err('Please enter a pickup and a drop-off address.');
  }
  const stops = Array.isArray(body.stops) ? body.stops : [];
  if (stops.length > 3) err('You can add at most 3 stops.');
  // getQuote carries no paymentMethod (the client asks for the quote for
  // the selected speed, then applies the card fee itself for Card). Return
  // the fee-inclusive figures: cardFeeCents is the card fee, totalCents is
  // fare + fee, totalCashCents is the fare alone.
  return fare.computeQuote({
    pickup: body.pickup,
    stops,
    dropoff: body.dropoff,
    vehicle: body.vehicle,
    addons: body.addons || [],
    speed: body.speed || 'regular',
    paymentMethod: 'Card',
    promoCode: body.promoCode || '',
  });
}

function validateBookingFields(body) {
  requireFields(body, ['pickup', 'dropoff', 'vehicle', 'senderName', 'senderPhone', 'recipientName', 'recipientPhone', 'paymentMethod']);
  if (!body.pickup.address || !body.dropoff.address) err('Please enter a pickup and a drop-off address.');
  const stops = Array.isArray(body.stops) ? body.stops : [];
  if (stops.length > 3) err('You can add at most 3 stops.');
  if (!['Cash', 'Card', 'Wallet', 'Supplier'].includes(body.paymentMethod)) err('Please choose Cash, Card or Wallet.');
  // Pay by Supplier is only valid from a PayLater Book-delivery link
  // carrying the one-time order token (minted by PayLater for a
  // confirmed supplier order). No token, no Supplier payment.
  if (body.paymentMethod === 'Supplier' &&
      (!body.paylaterOrderId || !body.paylaterToken || String(body.paylaterToken).length < 20)) {
    err('Pay by Supplier is only available from the PayLater Book delivery button.');
  }
  if (body.scheduleType && !['now', 'later'].includes(body.scheduleType)) err('Please choose Pick-up now or Schedule for later.');
  if (body.scheduleType === 'later' && !body.scheduledAt) err('Please choose a scheduled pickup time.');
  parcelDetails(body); // optional size/weight/windows: validate if given
  return stops;
}

async function createOrder(body) {
  const { customer } = await requireCustomer(body);
  validateBookingFields(body);
  const quote = fare.computeQuote({
    pickup: body.pickup,
    stops: body.stops || [],
    dropoff: body.dropoff,
    vehicle: body.vehicle,
    addons: body.addons || [],
    speed: body.speed || 'regular',
    paymentMethod: body.paymentMethod,
    promoCode: body.promoCode || '',
  });
  if (quote.promoRequested && !quote.promoValid) err(quote.promoMessage);
  let payment = { gateway: null, reference: null, status: null, brand: null, last4: null };
  if (body.paymentMethod === 'Card') {
    if (hitpayConnected()) {
      err('Card payments go through HitPay checkout. Please use the HitPay payment flow instead of placing the order directly.');
    }
    // In-app card recording only: validate, keep brand + last 4 only.
    const number = String(body.cardNumber || '').replace(/\D/g, '');
    if (!auth.luhnOk(number)) err('That card number does not look valid. Please check it and try again.');
    if (!auth.expiryValid(body.cardExpiry)) err('That card expiry date is not valid or has passed. Use MM/YY.');
    if (!/^\d{3,4}$/.test(String(body.cardCvc || ''))) err('Please enter the 3–4 digit CVC from the back of the card.');
    payment = {
      gateway: 'HitPay',
      reference: hitpay.newReference(),
      status: 'paid',
      brand: auth.cardBrand(number),
      last4: number.slice(-4),
    };
  }
  if (body.paymentMethod === 'Supplier') {
    payment = { gateway: 'PayLater', reference: String(body.paylaterOrderId).slice(0, 80), status: 'supplier_payout', brand: null, last4: null };
  }
  const row = buildOrderRow({ customer, fields: body, quote, payment });
  const { order, rank } = await insertOrderAndRank(row);
  let supplierDeduct = null;
  if (body.paymentMethod === 'Supplier') {
    // Report the ACTUAL fare (server quote, not client-sent) to PayLater
    // so it auto-deducts from the supplier payout. Idempotent there by
    // SG order id. A failure never cancels the booking — supplier can
    // still record the fare manually in PayLater.
    try {
      const base = (process.env.PAYLATER_URL || 'https://paylater-sg.onrender.com').replace(/\/$/, '');
      const r = await fetch(base + '/api/liquor-orders/delivery-fare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: body.paylaterOrderId,
          token: body.paylaterToken,
          deliveryFare: Math.round(quote.totalCents) / 100,
          sgOrderId: order.id,
          sgNumber: sgNumber(rank),
        }),
      });
      const j = await r.json().catch(() => ({}));
      supplierDeduct = r.ok
        ? { recorded: true, duplicate: Boolean(j.duplicate), deliveryFare: j.deliveryFare, supplierPayout: j.supplierPayout }
        : { recorded: false, error: j.error || ('PayLater returned ' + r.status) };
    } catch (e) {
      supplierDeduct = { recorded: false, error: e.message };
    }
  }
  return {
    orderId: order.id,
    sgId: rank,
    sgNumber: sgNumber(rank),
    fareCents: quote.fareCents,
    discountCents: quote.discountCents,
    discountedFareCents: quote.discountedFareCents,
    promoCode: quote.promoCode,
    cardFeeCents: quote.cardFeeCents,
    totalCents: quote.totalCents,
    distanceKm: quote.distanceKm,
    status: 'searching',
    supplierDeduct,
  };
}

// ============================ HitPay ============================

async function getPaymentGatewayStatus() {
  return { hitpayConnected: hitpayConnected() };
}

async function saveHitPayCredentials(body) {
  requireFields(body, ['apiKey', 'salt']);
  const apiKey = String(body.apiKey).trim();
  const salt = String(body.salt).trim();
  try {
    await hitpay.testCredentials(apiKey);
  } catch (e) {
    err(`HitPay did not accept that API key (${e.message}). Please check the key and try again.`);
  }
  store.save({ hitpay_api_key: apiKey, hitpay_salt: salt });
  return { hitpayConnected: true, hitpayConfigured: true, keyHint: apiKey.slice(-4) };
}

async function getHitPaySettings() {
  const key = store.get('hitpay_api_key') || '';
  return {
    hitpayConfigured: hitpayConnected(),
    hitpayConnected: hitpayConnected(),
    keyHint: key ? key.slice(-4) : '',
    saltSet: Boolean(store.get('hitpay_salt')),
  };
}

async function removeHitPayCredentials() {
  store.save({ hitpay_api_key: '', hitpay_salt: '' });
  return { hitpayConnected: false };
}

async function startHitPayPayment(body) {
  const { customer } = await requireCustomer(body);
  validateBookingFields(body);
  if (body.paymentMethod !== 'Card') err('HitPay checkout is only for card payments.');
  if (!hitpayConnected()) err('HitPay is not connected yet. Save the HitPay API key and salt in settings first, or pay by cash or wallet.');
  if (!body.redirectUrl) err('A return URL is required for HitPay checkout.');
  const quote = fare.computeQuote({
    pickup: body.pickup,
    stops: body.stops || [],
    dropoff: body.dropoff,
    vehicle: body.vehicle,
    addons: body.addons || [],
    speed: body.speed || 'regular',
    paymentMethod: 'Card',
    promoCode: body.promoCode || '',
  });
  if (quote.promoRequested && !quote.promoValid) err(quote.promoMessage);
  const reference = hitpay.newReference();
  let req;
  try {
    req = await hitpay.createPaymentRequest(store.get('hitpay_api_key'), {
      amountCents: quote.totalCents,
      reference,
      redirectUrl: body.redirectUrl,
      name: customer.name,
      email: customer.email,
    });
  } catch (e) {
    err(`HitPay could not start the payment (${e.message}). Please try again or pay by cash.`);
  }
  if (!req || !req.id || !req.url) err('HitPay did not return a checkout link. Please try again.');
  const pending = store.get('hitpay_pending') || {};
  pending[req.id] = {
    booking: body,
    customerId: customer.id,
    amountCents: quote.totalCents,
    fareCents: quote.fareCents,
    discountCents: quote.discountCents,
    discountedFareCents: quote.discountedFareCents,
    promoCode: quote.promoCode,
    cardFeeCents: quote.cardFeeCents,
    reference,
    createdAt: new Date().toISOString(),
  };
  store.save({ hitpay_pending: pending });
  return { checkoutUrl: req.url, paymentRequestId: req.id };
}

async function completeHitPayPayment(body) {
  requireFields(body, ['paymentRequestId']);
  const { customer } = await requireCustomer(body);
  const requestId = String(body.paymentRequestId);
  // Idempotent: if the order already exists for this payment request, return it.
  const existing = await sb.get('delivery_orders', {
    select: '*',
    payment_reference: `eq.${requestId}`,
    limit: '1',
  });
  if (existing && existing.length) {
    const rankMap = await orderIdRank();
    const rank = rankMap.get(existing[0].id);
    return { orderId: existing[0].id, sgId: rank, sgNumber: sgNumber(rank), status: existing[0].status, alreadyCompleted: true };
  }
  const pending = (store.get('hitpay_pending') || {})[requestId];
  if (!pending) err('That payment could not be found. It may have already been completed, or the booking was not parked.');
  if (pending.customerId !== customer.id) err('That payment belongs to a different account.', 401);
  let req;
  try {
    req = await hitpay.getPaymentRequest(store.get('hitpay_api_key'), requestId);
  } catch (e) {
    err(`HitPay could not be reached to confirm the payment (${e.message}). Please try again.`);
  }
  const status = String((req && req.status) || '').toLowerCase();
  const paidAmountCents = req && req.amount != null ? Math.round(parseFloat(req.amount) * 100) : null;
  if (status !== 'completed') err('HitPay has not confirmed this payment as completed yet. Please finish the checkout first.');
  if (paidAmountCents !== null && paidAmountCents !== pending.amountCents) {
    err('The amount HitPay confirmed does not match this booking. Please contact the admin.');
  }
  if (req.reference_number && req.reference_number !== pending.reference) {
    err('The reference HitPay confirmed does not match this booking. Please contact the admin.');
  }
  const quote = fare.computeQuote({
    pickup: pending.booking.pickup,
    stops: pending.booking.stops || [],
    dropoff: pending.booking.dropoff,
    vehicle: pending.booking.vehicle,
    addons: pending.booking.addons || [],
    speed: pending.booking.speed || 'regular',
    paymentMethod: 'Card',
    promoCode: pending.promoCode || '',
  });
  // Paid amount snapshot wins at promo boundary (start before midnight,
  // complete after): row must match what HitPay actually charged.
  if (pending.discountCents != null) {
    quote.discountCents = pending.discountCents;
    quote.discountedFareCents = pending.discountedFareCents;
    quote.promoCode = pending.promoCode || '';
    quote.cardFeeCents = pending.cardFeeCents;
    quote.totalCents = pending.amountCents;
    quote.totalCashCents = pending.discountedFareCents;
  }
  const row = buildOrderRow({
    customer,
    fields: pending.booking,
    quote,
    payment: { gateway: 'HitPay', reference: requestId, status: 'paid', brand: null, last4: null },
  });
  const { order, rank } = await insertOrderAndRank(row);
  const nextPending = { ...(store.get('hitpay_pending') || {}) };
  delete nextPending[requestId];
  store.save({ hitpay_pending: nextPending });
  return {
    orderId: order.id,
    sgId: rank,
    sgNumber: sgNumber(rank),
    fareCents: quote.fareCents,
    discountCents: quote.discountCents,
    discountedFareCents: quote.discountedFareCents,
    promoCode: quote.promoCode,
    cardFeeCents: quote.cardFeeCents,
    totalCents: quote.totalCents,
    status: 'searching',
  };
}

// ============================ Orders / chat ============================

// delivery_driver_locations.driver_id is a uuid-typed column; the live
// rows carry the driver's bigint id zero-padded into uuid form, e.g.
// driver 2 -> "00000000-0000-0000-0000-000000000002" (verified live).
function driverLocationUuid(driverId) {
  return `00000000-0000-0000-0000-${String(driverId).padStart(12, '0')}`;
}


// Live tracking route: driver -> next target (pickup before pickup,
// drop-off after). OneMap road route/ETA server-side (cached in
// search.js); estimate fallback is labelled. No route when the driver
// position is missing or over 5 minutes old — an ETA from a stale pin
// would mislead.
function trackingTargetFor(row) {
  if (row.status === 'accepted' || row.status === 'at_pickup') {
    return { kind: 'pickup', lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) };
  }
  if (row.status === 'picked_up') {
    return { kind: 'dropoff', lat: Number(row.dropoff_lat), lng: Number(row.dropoff_lng) };
  }
  return null;
}
async function trackingRouteFor(row, driverLoc) {
  const target = trackingTargetFor(row);
  if (!target || !driverLoc) return null;
  const updated = new Date(driverLoc.updated_at).getTime();
  if (!Number.isFinite(updated) || Date.now() - updated > 5 * 60 * 1000) return null;
  const route = await search.oneMapDriveRoute(
    { lat: Number(driverLoc.lat), lng: Number(driverLoc.lng) }, target,
  );
  return route ? { ...route, targetKind: target.kind } : null;
}

async function listCustomerOrders(body) {
  const { customer } = await requireCustomer(body);
  await autoCancel.sweepExpiredOrdersSafely(autoCancelAdapter);
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || 50, 1), 100);
  const rows = await sb.get('delivery_orders', {
    select: '*',
    customer_id: `eq.${customer.id}`,
    order: 'created_at.desc',
    limit: String(limit),
  });
  const rankMap = await orderIdRank();
  const phones = [...new Set((rows || []).map((r) => r.driver_phone).filter(Boolean))];
  let locByPhone = {};
  if (phones.length) {
    // delivery_driver_locations has NO driver_phone column — the live rows
    // are keyed by driver_id, the driver's numeric id zero-padded into uuid
    // form (driver 2 -> "00000000-0000-0000-0000-000000000002"). Resolve
    // each order's driver phone to that uuid via delivery_drivers.
    const drivers = await sb.get('delivery_drivers', {
      select: 'id,phone',
      phone: `in.(${phones.join(',')})`,
    });
    const uuidByPhone = {};
    for (const d of drivers || []) uuidByPhone[d.phone] = driverLocationUuid(d.id);
    const uuids = [...new Set(Object.values(uuidByPhone))];
    if (uuids.length) {
      const locs = await sb.get('delivery_driver_locations', {
        select: 'driver_id,lat,lng,updated_at',
        driver_id: `in.(${uuids.join(',')})`,
        order: 'updated_at.desc',
      });
      const locByUuid = {};
      for (const l of locs || []) {
        if (!locByUuid[l.driver_id]) locByUuid[l.driver_id] = l;
      }
      for (const [phone, uuid] of Object.entries(uuidByPhone)) {
        if (locByUuid[uuid]) locByPhone[phone] = locByUuid[uuid];
      }
    }
  }
  return { orders: await Promise.all((rows || []).map(async (r) => { const loc = locByPhone[r.driver_phone] || null; return shapeOrder(r, rankMap.get(r.id), loc, await trackingRouteFor(r, loc)); })) };
}

// ============================ Drivers near you ============================
// Positions only — no names, phones, plates, NRIC or bank details ever
// leave the server here. A driver counts as nearby only while on duty
// and their last shared position is under 5 minutes old.
const NEARBY_FRESH_MS = 5 * 60 * 1000;

// Pure freshness check (unit-tested): 4 minutes old counts, 6 minutes
// does not. A position a few seconds in the future (clock skew) counts.
function isFreshLocation(updatedAt, nowMs) {
  const t = new Date(updatedAt).getTime();
  if (!Number.isFinite(t)) return false;
  const ageMs = nowMs - t;
  return ageMs <= NEARBY_FRESH_MS && ageMs >= -60000;
}

// Driver rows store mode_of_transport as a vehicle key ('car', 'van17')
// or a raw label ('Car', 'MPV') — normalise both to a short label.
// Unknown values return null and the vehicle field is omitted.
const NEARBY_VEHICLE_LABELS = {
  ebike: 'E-bike',
  courier: 'Courier',
  car: 'Car',
  mpv: 'MPV',
  van17: 'Van 1.7m',
  van17m: 'Van 1.7m',
  van24: 'Van 2.4m',
  van24m: 'Van 2.4m',
  lorry10: 'Lorry 10ft',
  lorry10ft: 'Lorry 10ft',
  lorry14: 'Lorry 14ft',
  lorry14ft: 'Lorry 14ft',
  lorry24: 'Lorry 24ft',
  lorry24ft: 'Lorry 24ft',
  biketowing: 'Bike Towing',
  cartowing: 'Car Towing',
};

function nearbyVehicleLabel(raw) {
  if (!raw) return null;
  const key = String(raw).toLowerCase().replace(/[^a-z0-9]/g, '');
  return NEARBY_VEHICLE_LABELS[key] || null;
}

async function listNearbyDrivers(body) {
  await requireCustomer(body);
  // On duty and eligible to take jobs — suspended and unapproved drivers
  // can never be on duty, so they never appear here either.
  const drivers = await sb.get('delivery_drivers', {
    select: 'id,mode_of_transport',
    on_duty: 'eq.true',
    suspended: 'eq.false',
    approved: 'eq.true',
  });
  if (!drivers || !drivers.length) return { drivers: [] };
  const uuids = [...new Set(drivers.map((d) => driverLocationUuid(d.id)))];
  const locs = await sb.get('delivery_driver_locations', {
    select: 'driver_id,lat,lng,updated_at',
    driver_id: `in.(${uuids.join(',')})`,
    order: 'updated_at.desc',
  });
  const locByUuid = {};
  for (const l of locs || []) {
    if (!locByUuid[l.driver_id]) locByUuid[l.driver_id] = l;
  }
  const now = Date.now();
  const out = [];
  for (const d of drivers) {
    const loc = locByUuid[driverLocationUuid(d.id)];
    if (!loc) continue;
    if (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng)) continue;
    if (!isFreshLocation(loc.updated_at, now)) continue;
    const entry = {
      id: driverLocationUuid(d.id),
      lat: loc.lat,
      lng: loc.lng,
      updatedAt: loc.updated_at,
    };
    const vehicle = nearbyVehicleLabel(d.mode_of_transport);
    if (vehicle) entry.vehicle = vehicle;
    out.push(entry);
  }
  return { drivers: out };
}

async function cancelOrder(body) {
  const { order, uuid, rank } = await requireOwnOrder(body);
  if (order.status === 'picked_up' || order.status === 'delivered') {
    err('This order can no longer be cancelled — the driver has already picked it up or delivered it.');
  }
  if (order.status === 'cancelled') return { sgId: rank, sgNumber: sgNumber(rank), status: 'cancelled' };
  const reason = body.cancelReason || body.cancel_reason || null;
  await sb.patch('delivery_orders', {
    status: 'cancelled',
    cancelled_by: 'customer',
    ...(reason ? { cancel_reason: reason } : {}),
    updated_at: new Date().toISOString(),
  }, { id: `eq.${uuid}` });
  return { sgId: rank, sgNumber: sgNumber(rank), status: 'cancelled' };
}

// ============================ Saved addresses ============================
// The customer's own saved pickup / drop-off addresses (Home, Office,
// regular drop-offs). Ownership is checked server-side: every call needs
// the signed-in customer's session, and delete is filtered by customer_id
// so one customer can never delete another's address.

function shapeSavedAddress(r) {
  return {
    id: r.id,
    label: r.label,
    address: r.address,
    level: r.level || '',
    unit: r.unit || '',
    lat: r.lat ?? null,
    lng: r.lng ?? null,
    createdAt: r.created_at,
  };
}

async function listSavedAddresses(body) {
  const { customer } = await requireCustomer(body);
  const rows = await sb.get('delivery_saved_addresses', {
    select: '*',
    customer_id: `eq.${customer.id}`,
    order: 'created_at.asc',
    limit: '100',
  });
  return { addresses: (rows || []).map(shapeSavedAddress) };
}

async function saveSavedAddress(body) {
  const { customer } = await requireCustomer(body);
  const label = String(body.label || '').trim();
  const address = String(body.address || '').trim();
  if (!label) err('Give the address a label, e.g. Home or Office.');
  if (!address) err('Enter an address to save.');
  const inserted = await sb.post('delivery_saved_addresses', {
    customer_id: customer.id,
    label: label.slice(0, 40),
    address,
    level: body.level ? String(body.level).trim() : null,
    unit: body.unit ? String(body.unit).trim() : null,
    lat: body.lat != null && body.lat !== '' ? Number(body.lat) : null,
    lng: body.lng != null && body.lng !== '' ? Number(body.lng) : null,
  });
  const row = inserted && inserted[0] ? inserted[0] : null;
  return { address: row ? shapeSavedAddress(row) : null };
}

async function deleteSavedAddress(body) {
  const { customer } = await requireCustomer(body);
  if (!body.id) err('Choose an address to delete.');
  await sb.del('delivery_saved_addresses', {
    id: `eq.${body.id}`,
    customer_id: `eq.${customer.id}`,
  });
  return { deleted: true };
}

// ============================ Customer feedback ============================
// Feedback from the signed-in customer, stored in delivery_feedback
// (from_type 'customer'). The table does not exist until it is created in
// Supabase — until then this action fails with a plain Supabase error and
// the client keeps the message so the customer can retry.

async function submitCustomerFeedback(body) {
  const { customer } = await requireCustomer(body);
  const message = String(body.message || '').trim();
  if (!message) err('Please write your feedback first.');
  if (message.length > 1000) err('Feedback is limited to 1000 characters.');
  let rating = null;
  if (body.rating !== undefined && body.rating !== null && body.rating !== '') {
    rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      err('Rating must be between 1 and 5 stars.');
    }
  }
  let orderId = null;
  if (body.orderId) {
    const rows = await sb.get('delivery_orders', {
      select: 'id',
      id: `eq.${body.orderId}`,
      customer_id: `eq.${customer.id}`,
      limit: '1',
    });
    if (!rows || !rows.length) err('That order could not be found on your account.');
    orderId = rows[0].id;
  }
  const inserted = await sb.post('delivery_feedback', {
    from_type: 'customer',
    from_id: customer.id,
    from_name: customer.name,
    from_phone: customer.phone,
    order_id: orderId,
    rating,
    message: message.slice(0, 1000),
  });
  return { submitted: true, feedbackId: inserted && inserted[0] ? inserted[0].id : null };
}

async function listMessages(body) {
  const { uuid, rank } = await requireOwnOrder(body);
  const rows = await sb.get('delivery_order_messages', {
    select: 'id,sender_role,body,created_at',
    order_id: `eq.${uuid}`,
    order: 'created_at.asc',
    limit: '200',
  });
  return {
    sgId: rank,
    messages: (rows || []).map((m) => ({ id: m.id, sender: m.sender_role, senderRole: m.sender_role, body: m.body, createdAt: m.created_at })),
  };
}

async function sendMessage(body) {
  const { order, uuid, rank } = await requireOwnOrder(body);
  if (!body.body || !String(body.body).trim()) err('Please write a message first.');
  if (String(body.body).length > 500) err('Messages are limited to 500 characters.');
  if (order.status === 'cancelled') err('This order was cancelled, so no more messages can be sent on it.');
  const inserted = await sb.post('delivery_order_messages', {
    order_id: uuid,
    sender_role: 'customer',
    body: String(body.body).slice(0, 500),
  });
  const msg = inserted && inserted[0] ? inserted[0] : null;
  return {
    sgId: rank,
    message: msg ? { id: msg.id, sender: msg.sender_role, body: msg.body, createdAt: msg.created_at } : null,
  };
}

// ============================ Message Admin ============================

async function findAdminConversation(customerId) {
  const rows = await sb.get('delivery_admin_conversations', {
    select: '*',
    participant_role: 'eq.customer',
    participant_id: `eq.${customerId}`,
    limit: '1',
  });
  return rows && rows[0] ? rows[0] : null;
}

function shapeAdminMessage(m) {
  const sender = m.sender === 'assistant' ? 'ai' : m.sender === 'admin' ? 'admin' : 'customer';
  return { id: m.id, sender, body: m.body, createdAt: m.created_at };
}

async function getCustomerAdminChat(body) {
  const { customer } = await requireCustomer(body);
  const conv = await findAdminConversation(customer.id);
  if (!conv) return { conversationId: null, messages: [], needsAdmin: false, adminPresent: false, aiEnabled: store.get('ai_admin_replies_enabled') !== 'off' };
  const rows = await sb.get('delivery_admin_messages', {
    select: 'id,sender,body,created_at',
    conversation_id: `eq.${conv.id}`,
    order: 'created_at.asc',
    limit: '500',
  });
  return {
    conversationId: conv.id,
    messages: (rows || []).map(shapeAdminMessage),
    needsAdmin: conv.needs_admin,
    adminPresent: conv.admin_present,
    aiEnabled: store.get('ai_admin_replies_enabled') !== 'off',
  };
}

// One safe holding reply per burst when the LLM cannot answer
// (no key / timeout / provider error). Flags needs_admin; invents nothing.
async function postHoldingReplyOnce(convId) {
  try {
    const rows = await sb.get('delivery_admin_messages', {
      select: 'sender,body', conversation_id: `eq.${convId}`,
      order: 'created_at.desc', limit: '20',
    });
    if (!holding.shouldSendHoldingReply((rows || []).slice().reverse())) return null;
  } catch { /* history read failed: still acknowledge once */ }
  await sb.post('delivery_admin_messages', { conversation_id: convId, sender: 'assistant', body: holding.HOLDING_REPLY });
  return holding.HOLDING_REPLY;
}

async function sendCustomerAdminMessage(body) {
  const { customer } = await requireCustomer(body);
  if (!body.body || !String(body.body).trim()) err('Please write a message first.');
  if (String(body.body).length > 1000) err('Messages are limited to 1000 characters.');
  const text = String(body.body).slice(0, 1000);
  let conv = await findAdminConversation(customer.id);
  if (!conv) {
    const inserted = await sb.post('delivery_admin_conversations', {
      participant_role: 'customer',
      participant_id: customer.id,
      participant_name: customer.name,
      needs_admin: false,
      admin_present: false,
    });
    conv = inserted && inserted[0] ? inserted[0] : await findAdminConversation(customer.id);
  }
  await sb.post('delivery_admin_messages', {
    conversation_id: conv.id,
    sender: 'participant',
    body: text,
  });
  await sb.patch('delivery_admin_conversations', { updated_at: new Date().toISOString() }, { id: `eq.${conv.id}` });

  let reply = null;
  let needsAdmin = Boolean(conv.needs_admin);
  // Auto-reply only when enabled and no admin has stepped into the chat.
  if (!conv.admin_present && store.get('ai_admin_replies_enabled') !== 'off') {
    if (ai.needsAdminFlag(text)) {
      reply = 'Thanks — I have flagged this for the admin, who will follow up with you shortly.';
      needsAdmin = true;
      await sb.post('delivery_admin_messages', { conversation_id: conv.id, sender: 'assistant', body: reply });
    } else if (!ai.llmConfig().apiKey) {
      // No LLM key: one holding reply, flag for admin, invent nothing.
      needsAdmin = true;
      reply = await postHoldingReplyOnce(conv.id);
    } else {
      try {
        const orders = await sb.get('delivery_orders', {
          select: 'id,status,vehicle,delivery_speed,pickup_address,dropoff_address,fare_cents,price,driver_name,payment_method,created_at',
          customer_id: `eq.${customer.id}`,
          order: 'created_at.desc',
          limit: '15',
        });
        const rankMap = await orderIdRank();
        const enriched = (orders || []).map((o) => ({ ...o, sgNumber: sgNumber(rankMap.get(o.id)) }));
        const aiText = await ai.getAiReply({ customer, orders: enriched, userMessage: text });
        if (aiText) {
          reply = aiText;
          await sb.post('delivery_admin_messages', { conversation_id: conv.id, sender: 'assistant', body: reply });
          if (/admin will follow up/i.test(aiText)) needsAdmin = true;
        } else {
          needsAdmin = true;
          reply = await postHoldingReplyOnce(conv.id);
        }
      } catch (e) {
        // LLM failure/timeout: one holding reply, flag, invent nothing.
        console.error('[ai] auto-reply failed:', e && e.message ? e.message : String(e));
        needsAdmin = true;
        reply = await postHoldingReplyOnce(conv.id);
      }
    }
    if (needsAdmin !== Boolean(conv.needs_admin)) {
      await sb.patch('delivery_admin_conversations', { needs_admin: needsAdmin }, { id: `eq.${conv.id}` });
    }
  }
  return { conversationId: conv.id, reply, needsAdmin };
}

// ============================ AI settings ============================

async function getAiAdminReplies() {
  return { enabled: store.get('ai_admin_replies_enabled') !== 'off' ? 'on' : 'off' };
}

async function setAiAdminReplies(body) {
  const v = String(body.enabled || '').toLowerCase();
  if (!['on', 'off'].includes(v)) err('enabled must be "on" or "off".');
  store.save({ ai_admin_replies_enabled: v });
  return { enabled: v };
}

// ============================ Address search ============================

async function searchAddress(body) {
  if (!body.query || String(body.query).trim().length < 2) err('Please type at least 2 characters to search.');
  const results = await search.searchAddress(String(body.query).trim());
  return { results };
}

async function reverseGeocode(body) {
  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) err('A valid latitude and longitude are required.');
  try {
    return await search.reverseGeocode(lat, lng);
  } catch (e) {
    // GPS failure still saves the coordinates so the fare stays exact.
    return { address: '', detail: '', lat, lng, geocodeFailed: true };
  }
}

// ============================ Dispatch ============================

const ACTIONS = {
  loginCustomer,
  registerCustomer,
  resetCustomerPassword,
  requestPasswordReset,
  completePasswordReset,
  logoutCustomer,
  deleteCustomerAccount,
  getSupabaseSettings,
  saveSupabaseKey,
  getQuote,
  createOrder,
  getPaymentGatewayStatus,
  startHitPayPayment,
  completeHitPayPayment,
  listCustomerOrders,
  listNearbyDrivers,
  cancelOrder,
  listSavedAddresses,
  saveSavedAddress,
  deleteSavedAddress,
  submitCustomerFeedback,
  listMessages,
  sendMessage,
  getCustomerAdminChat,
  sendCustomerAdminMessage,
  searchAddress,
  reverseGeocode,
  // Settings endpoints (HitPay credential save path + AI toggle, SPEC §5 items 7/12, §8)
  saveHitPayCredentials,
  getHitPaySettings,
  removeHitPayCredentials,
  getAiAdminReplies,
  setAiAdminReplies,
};

module.exports = { ACTIONS, autoCancelAdapter };

// Test-only exports (pure helpers, no I/O): freshness + vehicle labels.
module.exports._test = { isFreshLocation, nearbyVehicleLabel, NEARBY_FRESH_MS, trackingTargetFor };
