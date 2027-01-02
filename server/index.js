// SG Delivery Customer — standalone server (Node 20 + Express).
// Serves the API (POST /api/<actionName>) and the built client from
// client/dist, same origin. Publishable Supabase key only, in the `apikey`
// header; never a Secret key, never an Authorization header.
const express = require('express');
const { guard: securityGuard, securityHeaders, jsonErrorHandler } = require('./security-guard');
const path = require('path');
const fs = require('fs');
const { ACTIONS, autoCancelAdapter } = require('./actions');
const autoCancel = require('./auto-cancel');
const sb = require('./supabase');
const store = require('./store');

const app = express();
// Render sits behind one proxy hop; trust it so req.ip is the real
// client IP (used only as a hash for password-reset rate limiting).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

app.use(securityHeaders);
app.use(express.json({ limit: '1mb' }));
app.use(jsonErrorHandler(securityGuard));
app.use(securityGuard.middleware);

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'sg-delivery-customer' }));

app.post('/api/:action', async (req, res) => {
  const action = ACTIONS[req.params.action];
  if (!action) {
    securityGuard.recordSuspicious(req.ip || "unknown", req.params.action, "Unknown action");
    return res.status(400).json({ ok: false, error: `Unknown action: ${req.params.action}` });
  }
  try {
    const data = await action(req.body || {}, { ip: req.ip });
    res.json({ ok: true, ...(data || {}) });
  } catch (e) {
    // Surface the real cause; never the old misleading key message.
    const status = e.status && Number.isInteger(e.status) ? e.status : 400;
    console.error(`[api:${req.params.action}]`, e.message);
    res.status(status).json({ ok: false, error: e.message || 'Something went wrong. Please try again.' });
  }
});

// Password-reset links land on /reset-password?token=... — keep the
// token out of referrers and caches; the client strips it from the
// address bar as soon as it reads it.
app.get('/reset-password', (req, res, next) => {
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
  next();
});

// Serve the built client (built by the client subagent into client/dist).
const DIST = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(path.join(DIST, 'index.html'))) {
  app.use(express.static(DIST));
  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Not found.' });
    res.sendFile(path.join(DIST, 'index.html'));
  });
} else {
  app.get('/', (req, res) => res.send(
    'SG Delivery Customer API is running. The client has not been built yet — run <code>npm run build</code> in <code>client/</code> to produce <code>client/dist</code>.'
  ));
}

autoCancel.startAutoCancelInterval(autoCancelAdapter);

app.listen(PORT, async () => {
  console.log(`[server] listening on port ${PORT}`);
  const key = sb.getKey();
  if (!key) {
    console.log('[server] no Supabase key saved yet — open the setup screen to paste the Publishable key.');
  } else {
    try {
      const connected = await sb.probe();
      console.log(`[server] Supabase key saved (hint ...${sb.keyHint(key)}), connected: ${connected}`);
    } catch (e) {
      console.log(`[server] Supabase key saved (hint ...${sb.keyHint(key)}), probe failed: ${e.message}`);
    }
  }
  if (store.get('hitpay_api_key')) console.log('[server] HitPay credentials saved.');
  if (!process.env.LLM_API_KEY) console.log('[server] no LLM_API_KEY set — Message Admin AI auto-reply is off; chats will be flagged for the admin.');
});
