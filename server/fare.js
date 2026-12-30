// Fare model, SPEC §6 — recomputed server-side, never trust a client total.
// All money in integer cents; display as S$ with 2 decimals.
const VEHICLES = {
  ebike:       { label: 'E-bike',       baseCents: 800,  perKmCents: 40 },
  courier:     { label: 'Courier',      baseCents: 800,  perKmCents: 55 },
  car:         { label: 'Car',          baseCents: 1300, perKmCents: 85 },
  mpv:         { label: 'MPV',          baseCents: 1800, perKmCents: 100 },
  van_1_7m:    { label: 'Van 1.7m',     baseCents: 2800, perKmCents: 120 },
  van_2_4m:    { label: 'Van 2.4m',     baseCents: 3800, perKmCents: 150 },
  lorry_10ft:  { label: 'Lorry 10ft',   baseCents: 4500, perKmCents: 170 },
  lorry_14ft:  { label: 'Lorry 14ft',   baseCents: 6500, perKmCents: 210 },
  lorry_24ft:  { label: 'Lorry 24ft',   baseCents: 9500, perKmCents: 260 },
  bike_towing: { label: 'Bike Towing',  baseCents: 5000, perKmCents: 120 },
  car_towing:  { label: 'Car Towing',   baseCents: 8000, perKmCents: 180 },
};

// Accept the catalogue key as stored on orders, plus common spellings.
function normalizeVehicle(v) {
  if (!v) return 'car';
  const key = String(v).toLowerCase().replace(/[\s-]/g, '_');
  const aliases = {
    van_1_7: 'van_1_7m', van_17m: 'van_1_7m', van1_7m: 'van_1_7m',
    van17: 'van_1_7m',
    van_2_4: 'van_2_4m', van_24m: 'van_2_4m', van2_4m: 'van_2_4m',
    van24: 'van_2_4m',
    lorry_10_ft: 'lorry_10ft', lorry10: 'lorry_10ft',
    lorry_14_ft: 'lorry_14ft', lorry14: 'lorry_14ft',
    lorry_24_ft: 'lorry_24ft', lorry24: 'lorry_24ft',
    bike: 'bike_towing', car_towing_: 'car_towing',
    e_bike: 'ebike', electric_bike: 'ebike', pab: 'ebike',
  };
  const k = aliases[key] || key;
  return VEHICLES[k] ? k : 'car';
}

// Client catalogue keys (used for the stored `vehicle` column and for
// display lookup in the client): van17, van24, lorry10, lorry14, lorry24.
const CLIENT_KEYS = {
  ebike: 'ebike', courier: 'courier', car: 'car', mpv: 'mpv',
  van_1_7m: 'van17', van_2_4m: 'van24',
  lorry_10ft: 'lorry10', lorry_14ft: 'lorry14', lorry_24ft: 'lorry24',
  bike_towing: 'bike_towing', car_towing: 'car_towing',
};

function clientVehicleKey(v) {
  return CLIENT_KEYS[normalizeVehicle(v)] || 'car';
}

const ADDONS = {
  helper: 2500,
  door_to_door: 1200,
  'door-to-door': 1200,
  trolley: 800,
  wrapping: 1000,
};

const SPEEDS = {
  priority: 1.40,
  regular: 1.00,
  pooling: 0.775,
};

const EXTRA_STOP_CENTS = 600;
const ROAD_FACTOR = 1.3;
const CARD_FEE_PERCENT = 0.028;
const CARD_FEE_FLAT_CENTS = 50;
// Customer vouchers: 15% off delivery fare. Company pays; fareCents stays
// FULL fare for driver/subagent split, price/total is discounted collect.
// NEWYEAR15: Mon 28 Dec 2026 00:00 SGT through Fri 1 Jan 2027 23:59 SGT.
// SG15: 1 Jan 2027 00:00 SGT through 31 Jan 2027 23:59 SGT.
const PROMOS={
  NEWYEAR15:{startMs:Date.UTC(2026,11,27,16,0,0),endMs:Date.UTC(2027,0,1,16,0,0),startLabel:'Mon 28 Dec 2026',endLabel:'1 Jan 2027'},
  SG15:{startMs:Date.UTC(2026,11,31,16,0,0),endMs:Date.UTC(2027,0,31,16,0,0),startLabel:'1 Jan 2027',endLabel:'31 Jan 2027'},
};
const PROMO_CODE='SG15';
function promoInfo(promoCode, now=new Date()){
  const code=String(promoCode||'').trim().toUpperCase();
  const t=(now instanceof Date?now:new Date(now)).getTime();
  const requested=Boolean(code);
  const promo=PROMOS[code];
  const valid=Boolean(requested&&promo&&t>=promo.startMs&&t<promo.endMs);
  let message='';
  if(requested&&!valid){
    if(!promo) message='Promotion code not valid. No discount applied.';
    else if(t<promo.startMs) message=`${code} starts ${promo.startLabel}. No discount applied.`;
    else message=`${code} expired after ${promo.endLabel}. No discount applied.`;
  }
  return {code,requested,valid,message};
}
// Marker in vehicle_type: promo15:<CODE>:<discountCents> (legacy promo15:<cents>).
function parsePromoMarker(v){
  const m=/^promo15:(?:[A-Z0-9]+:)?(\d+)$/.exec(String(v||''));
  return m?Number(m[1]):0;
}
function parsePromoMarkerCode(v){
  const m=/^promo15:([A-Z0-9]+):\d+$/.exec(String(v||''));
  if(m) return m[1];
  return parsePromoMarker(v)>0?'NEWYEAR15':'';
}
function promoMarker(code,discountCents){
  return discountCents>0?`promo15:${String(code||'SG15').toUpperCase()}:${discountCents}`:null;
}

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const la1 = (a.lat * Math.PI) / 180;
  const la2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function hasCoords(p) {
  return p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng));
}

// Distance: haversine between consecutive route points x 1.3 road factor.
function routeDistanceKm(pickup, stops, dropoff) {
  const points = [pickup, ...(stops || []), dropoff].filter(hasCoords);
  if (points.length < 2) return 0;
  let km = 0;
  for (let i = 1; i < points.length; i++) km += haversineKm(points[i - 1], points[i]);
  return km * ROAD_FACTOR;
}

function roundTo10Cents(cents) {
  return Math.round(cents / 10) * 10;
}

function cardFeeCents(fareCents) {
  return Math.round(fareCents * CARD_FEE_PERCENT) + CARD_FEE_FLAT_CENTS;
}

// Central Singapore — the live server replaces a point without coordinates
// with this and flags the quote estimated (see computeQuote).
const CENTRAL_SG = { lat: 1.3521, lng: 103.8198 };

// fareCents excludes the card fee; totalCents = fare + fee (card) or fare.
// NOTE — deliberate difference from the live artifact, documented in SPEC §6
// and the README: the live getQuote returns totalCents = fare alone (card fee
// separate). This server returns totalCents = fare + fee when paymentMethod
// is Card (the figure the client shows for Card), and totalCashCents = fare.
// The breakdown fields below (base/distance/stops/addons/speed) match the
// live artifact exactly, so the two quotes can be compared field by field.
function computeQuote({ pickup, stops = [], dropoff, vehicle, addons = [], speed = 'regular', paymentMethod = 'Cash', promoCode = '', now = new Date() }) {
  const vKey = normalizeVehicle(vehicle);
  const v = VEHICLES[vKey];
  // Live behaviour: a point without coordinates is replaced by central
  // Singapore and the quote is flagged estimated.
  let estimated = false;
  const withCoords = (p) => {
    if (hasCoords(p)) return p;
    estimated = true;
    return { ...(p || {}), lat: CENTRAL_SG.lat, lng: CENTRAL_SG.lng };
  };
  const pickupC = withCoords(pickup);
  const stopsC = (stops || []).map(withCoords);
  const dropoffC = withCoords(dropoff);
  const distanceKmRaw = routeDistanceKm(pickupC, stopsC, dropoffC);
  // Live formula: the 1.3-scaled road distance is rounded to 0.1 km FIRST,
  // and the per-km charge uses that rounded distance (e.g. 6.05 km -> 6.1 km,
  // 6.1 x 85c = 518.5 -> 519c). Rounding the fee from the unrounded distance
  // gives 514c here — wrong by 5c.
  const distanceKm = Math.round(distanceKmRaw * 10) / 10;
  const extraStops = Math.max(0, stopsC.length);
  const baseFeeCents = v.baseCents;
  const distanceFeeCents = Math.round(distanceKm * v.perKmCents);
  const stopsFeeCents = extraStops * EXTRA_STOP_CENTS;
  let addonsFeeCents = 0;
  for (const a of addons || []) {
    const key = String(a).toLowerCase().replace(/[\s]/g, '_');
    if (ADDONS[key] !== undefined) addonsFeeCents += ADDONS[key];
  }
  const subtotal = baseFeeCents + distanceFeeCents + stopsFeeCents + addonsFeeCents;
  const mult = SPEEDS[speed] !== undefined ? SPEEDS[speed] : 1.0;
  // SPEC §6: only the speed ADJUSTMENT is rounded to the nearest 10 cents —
  // the subtotal itself is not. Regular (1.00x) therefore keeps the exact
  // subtotal (the live app books Regular fares like S$18.19).
  const speedFeeCents = roundTo10Cents(subtotal * (mult - 1));
  const fare = subtotal + speedFeeCents;
  const promo = promoInfo(promoCode, now);
  const discountCents = promo.valid ? Math.round(fare * 0.15) : 0;
  const discountedFareCents = fare - discountCents;
  const isCard = String(paymentMethod || '').toLowerCase() === 'card';
  const fee = isCard ? cardFeeCents(discountedFareCents) : 0;
  return {
    fareCents: fare,
    originalFareCents: fare,
    discountCents,
    discountedFareCents,
    promoCode: promo.valid ? promo.code : '',
    promoRequested: promo.requested,
    promoValid: promo.valid,
    promoMessage: promo.message,
    cardFeeCents: fee,
    totalCents: discountedFareCents + fee,
    totalCashCents: discountedFareCents,
    distanceKm,
    baseFeeCents,
    distanceFeeCents,
    stopsFeeCents,
    addonsFeeCents,
    speedFeeCents,
    estimated,
    // Client catalogue key (van17, lorry10, …) — the client looks the
    // stored vehicle up in its own catalogue for display.
    vehicle: clientVehicleKey(vKey),
    vehicleLabel: v.label,
    speed: SPEEDS[speed] !== undefined ? speed : 'regular',
    estimatedMinutes: Math.max(10, Math.round((distanceKmRaw / 25) * 60)),
  };
}

module.exports = {
  VEHICLES,
  ADDONS,
  SPEEDS,
  normalizeVehicle,
  clientVehicleKey,
  haversineKm,
  routeDistanceKm,
  roundTo10Cents,
  cardFeeCents,
  computeQuote,
  promoInfo,
  parsePromoMarker,
  parsePromoMarkerCode,
  promoMarker,
  PROMOS,
  PROMO_CODE,
};
