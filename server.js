'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Minimal .env loader (no dependency)
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

const express = require('express');
const store = require('./lib/store');
const time = require('./lib/time');
const { generateSlots, businessDate } = require('./lib/slots');
const { buildIcs, googleCalendarUrl } = require('./lib/ics');
const mailer = require('./lib/mailer');

const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';
if (!process.env.ADMIN_PASSWORD) console.warn('[warn] ADMIN_PASSWORD not set — using default "admin". Set it before going live!');

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

const db = store.load();
const manageUrl = (b) => `${BASE_URL}/booking.html?t=${b.cancelToken}`;
const findProduct = (pid) => db.products.find((p) => p.id === pid);
const MAX_RANGE_DAYS = 45;

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function publicBooking(b) {
  const product = findProduct(b.productId) || { name: b.productName, durationMinutes: 0 };
  return {
    id: b.id, status: b.status, start: b.start, end: b.end, name: b.name, email: b.email,
    product: { name: product.name, durationMinutes: product.durationMinutes, location: product.location, color: product.color },
    googleCalendarUrl: googleCalendarUrl({ booking: b, product, companyName: db.settings.companyName, manageUrl: manageUrl(b) }),
  };
}

// ---------- Public API ----------

app.get('/api/config', (req, res) => {
  const { companyName, timezone } = db.settings;
  res.json({
    companyName, timezone,
    products: db.products.filter((p) => p.active).map(({ id, name, tagline, description, durationMinutes, color, location }) =>
      ({ id, name, tagline, description, durationMinutes, color, location })),
  });
});

app.get('/api/availability', (req, res) => {
  const product = findProduct(req.query.product);
  if (!product || !product.active) return res.status(404).json({ error: 'Product not found' });
  const from = time.parseDate(req.query.from) && req.query.from;
  const to = time.parseDate(req.query.to) && req.query.to;
  if (!from || !to || to < from) return res.status(400).json({ error: 'from/to must be YYYY-MM-DD' });
  // Pad one day each side so clients in other time zones get full local days.
  const padFrom = time.addDays(from, -1);
  let padTo = time.addDays(to, 1);
  if (padTo > time.addDays(padFrom, MAX_RANGE_DAYS)) padTo = time.addDays(padFrom, MAX_RANGE_DAYS);
  const slots = generateSlots({ product, settings: db.settings, bookings: db.bookings, from: padFrom, to: padTo });
  res.json({ timezone: db.settings.timezone, slots: slots.map((s) => new Date(s).toISOString()) });
});

app.post('/api/bookings', (req, res) => {
  const body = req.body || {};
  const product = findProduct(body.productId);
  if (!product || !product.active) return res.status(404).json({ error: 'Product not found' });

  const name = str(body.name, 120), email = str(body.email, 200).toLowerCase();
  if (!name) return res.status(400).json({ error: 'Please enter your name.' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });

  const start = Date.parse(body.start);
  if (!Number.isFinite(start)) return res.status(400).json({ error: 'Invalid time.' });

  // Re-check availability at the moment of booking.
  const day = businessDate(start, db.settings.timezone);
  const free = generateSlots({ product, settings: db.settings, bookings: db.bookings, from: day, to: day });
  if (!free.includes(start)) {
    return res.status(409).json({ error: 'Sorry, that time was just taken or is no longer available. Please pick another slot.' });
  }

  const tz = str(body.timezone, 64);
  const booking = {
    id: store.id(), cancelToken: store.token(), status: 'confirmed',
    productId: product.id, productName: product.name,
    start: new Date(start).toISOString(),
    end: new Date(start + product.durationMinutes * 60000).toISOString(),
    name, email,
    company: str(body.company, 160), phone: str(body.phone, 40), notes: str(body.notes, 2000),
    timezone: time.isValidTimeZone(tz) ? tz : db.settings.timezone,
    createdAt: new Date().toISOString(),
  };
  db.bookings.push(booking);
  store.save();
  mailer.notify('confirmed', { booking, product, settings: db.settings, manageUrl: manageUrl(booking) });
  res.status(201).json({ booking: publicBooking(booking), manageUrl: manageUrl(booking), token: booking.cancelToken, emailSent: mailer.enabled() });
});

const byToken = (tok) => db.bookings.find((b) => typeof tok === 'string' && b.cancelToken === tok);

app.get('/api/bookings/:token', (req, res) => {
  const b = byToken(req.params.token);
  if (!b) return res.status(404).json({ error: 'Booking not found' });
  res.json({ booking: publicBooking(b) });
});

app.get('/api/bookings/:token/ics', (req, res) => {
  const b = byToken(req.params.token);
  if (!b) return res.status(404).send('Not found');
  const product = findProduct(b.productId) || { name: b.productName };
  res.type('text/calendar').attachment('demo.ics')
    .send(buildIcs({ booking: b, product, companyName: db.settings.companyName, manageUrl: manageUrl(b) }));
});

app.post('/api/bookings/:token/cancel', (req, res) => {
  const b = byToken(req.params.token);
  if (!b) return res.status(404).json({ error: 'Booking not found' });
  if (b.status !== 'cancelled') cancel(b, 'customer', str(req.body?.reason, 500));
  res.json({ booking: publicBooking(b) });
});

function cancel(b, by, reason) {
  b.status = 'cancelled';
  b.cancelledAt = new Date().toISOString();
  b.cancelledBy = by;
  if (reason) b.cancelReason = reason;
  store.save();
  const product = findProduct(b.productId) || { name: b.productName, durationMinutes: 0 };
  mailer.notify('cancelled', { booking: b, product, settings: db.settings, manageUrl: manageUrl(b) });
}

// ---------- Admin API ----------

const sessions = new Map(); // token -> expiry
const SESSION_MS = 12 * 60 * 60 * 1000;

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

app.post('/api/admin/login', (req, res) => {
  if (!safeEqual(req.body?.password || '', ADMIN_PASSWORD)) return res.status(401).json({ error: 'Wrong password' });
  const tok = store.token();
  sessions.set(tok, Date.now() + SESSION_MS);
  res.json({ token: tok });
});

function requireAdmin(req, res, next) {
  const tok = (req.get('authorization') || '').replace(/^Bearer /, '');
  const exp = sessions.get(tok);
  if (!exp || exp < Date.now()) { sessions.delete(tok); return res.status(401).json({ error: 'Please log in' }); }
  next();
}
app.use('/api/admin', requireAdmin);

app.get('/api/admin/bookings', (req, res) => {
  const list = [...db.bookings].sort((a, b) => a.start.localeCompare(b.start))
    .map(({ cancelToken, ...b }) => ({ ...b, manageUrl: `${BASE_URL}/booking.html?t=${cancelToken}` }));
  res.json({ bookings: list, timezone: db.settings.timezone, emailEnabled: mailer.enabled() });
});

app.post('/api/admin/bookings/:id/cancel', (req, res) => {
  const b = db.bookings.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (b.status !== 'cancelled') cancel(b, 'admin', str(req.body?.reason, 500));
  res.json({ ok: true });
});

app.delete('/api/admin/bookings/:id', (req, res) => {
  const i = db.bookings.findIndex((x) => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  db.bookings.splice(i, 1);
  store.save();
  res.json({ ok: true });
});

function cleanProduct(body, existing = {}) {
  const p = { ...existing };
  if ('name' in body) p.name = str(body.name, 80);
  if ('tagline' in body) p.tagline = str(body.tagline, 120);
  if ('description' in body) p.description = str(body.description, 2000);
  if ('location' in body) p.location = str(body.location, 200);
  if ('color' in body) p.color = /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#2563eb';
  if ('durationMinutes' in body) p.durationMinutes = Math.round(Number(body.durationMinutes));
  if ('active' in body) p.active = Boolean(body.active);
  if (!p.name) throw new Error('Product name is required');
  if (!(p.durationMinutes >= 5 && p.durationMinutes <= 480)) throw new Error('Duration must be 5–480 minutes');
  return p;
}

app.get('/api/admin/products', (req, res) => res.json({ products: db.products }));

app.post('/api/admin/products', (req, res) => {
  try {
    const p = cleanProduct({ durationMinutes: 30, active: true, color: '#2563eb', location: 'Online meeting (link sent after booking)', ...req.body }, { id: store.id() });
    db.products.push(p); store.save(); res.status(201).json({ product: p });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.put('/api/admin/products/:id', (req, res) => {
  const i = db.products.findIndex((p) => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  try { db.products[i] = cleanProduct(req.body || {}, db.products[i]); store.save(); res.json({ product: db.products[i] }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/admin/products/:id', (req, res) => {
  const i = db.products.findIndex((p) => p.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: 'Not found' });
  db.products.splice(i, 1); store.save(); res.json({ ok: true });
});

app.get('/api/admin/settings', (req, res) => res.json({ settings: db.settings }));

app.put('/api/admin/settings', (req, res) => {
  const b = req.body || {};
  const s = { ...db.settings };
  try {
    if ('companyName' in b) s.companyName = str(b.companyName, 120) || s.companyName;
    if ('timezone' in b) {
      if (!time.isValidTimeZone(b.timezone)) throw new Error('Unknown time zone');
      s.timezone = b.timezone;
    }
    for (const [k, lo, hi] of [['slotIntervalMinutes', 5, 240], ['bufferMinutes', 0, 240], ['minNoticeHours', 0, 720], ['maxDaysAhead', 1, 365]]) {
      if (k in b) {
        const n = Math.round(Number(b[k]));
        if (!(n >= lo && n <= hi)) throw new Error(`${k} must be between ${lo} and ${hi}`);
        s[k] = n;
      }
    }
    if ('weeklyHours' in b) {
      const wh = {};
      for (let d = 0; d < 7; d++) {
        const ranges = Array.isArray(b.weeklyHours[d]) ? b.weeklyHours[d] : [];
        wh[d] = ranges.map((r) => ({ start: str(r.start, 5), end: str(r.end, 5) })).filter((r) => {
          const a = time.parseHM(r.start), z = time.parseHM(r.end);
          if (a == null || z == null || z <= a) throw new Error('Each time range needs a start before its end');
          return true;
        });
      }
      s.weeklyHours = wh;
    }
    if ('blockedDates' in b) {
      s.blockedDates = [...new Set((b.blockedDates || []).filter((d) => time.parseDate(d)))].sort();
    }
  } catch (e) { return res.status(400).json({ error: e.message }); }
  db.settings = s; store.save(); res.json({ settings: s });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.listen(PORT, () => {
  console.log(`Demo booking running at ${BASE_URL}`);
  console.log(`Admin dashboard:        ${BASE_URL}/admin`);
  console.log(`Email notifications:    ${mailer.enabled() ? 'on' : 'off (set SMTP_HOST to enable)'}`);
});
