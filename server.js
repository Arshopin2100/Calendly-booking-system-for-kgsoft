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
const { generateSlots, businessDate, dayRangeUtc } = require('./lib/slots');
const google = require('./lib/google');
const crm = require('./lib/crm');
const { dueReminders } = require('./lib/reminders');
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

const productOf = (b) => findProduct(b.productId) || { id: b.productId, name: b.productName, durationMinutes: Math.round((Date.parse(b.end) - Date.parse(b.start)) / 60000) };

function publicBooking(b) {
  const product = productOf(b);
  return {
    id: b.id, status: b.status, start: b.start, end: b.end, name: b.name, email: b.email,
    meetingUrl: b.meetingUrl || null,
    product: { name: product.name, durationMinutes: product.durationMinutes, location: product.location, color: product.color },
    googleCalendarUrl: googleCalendarUrl({ booking: b, product, companyName: db.settings.companyName, manageUrl: manageUrl(b) }),
  };
}

function localTime(iso, tz) {
  return new Date(iso).toLocaleString('en-GB', {
    timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short',
  });
}

/** The booking as sent to the CRM. */
function crmPayload(b, extra = {}) {
  const product = productOf(b);
  return {
    booking: {
      id: b.id, status: b.status, start: b.start, end: b.end, durationMinutes: product.durationMinutes,
      customerTimezone: b.timezone, businessTimezone: db.settings.timezone,
      startCustomerLocal: localTime(b.start, b.timezone),
      startBusinessLocal: localTime(b.start, db.settings.timezone),
      product: { id: product.id, name: product.name },
      customer: {
        name: b.name, email: b.email, phone: b.phone || '', phoneDigits: (b.phone || '').replace(/\D/g, ''),
        company: b.company || '', notes: b.notes || '',
      },
      crmRef: b.crmRef || null, // e.g. "LEAD-00012" when the customer opened a link sent from the CRM
      meetingUrl: b.meetingUrl || null, meetingProvider: b.meetingUrl ? 'google_meet' : null,
      calendarEventUrl: b.calendarEventUrl || null,
      manageUrl: manageUrl(b), icsUrl: `${BASE_URL}/api/bookings/${b.cancelToken}/ics`,
      addToGoogleCalendarUrl: googleCalendarUrl({ booking: b, product, companyName: db.settings.companyName, manageUrl: manageUrl(b) }),
      createdAt: b.createdAt, cancelledAt: b.cancelledAt || null, cancelledBy: b.cancelledBy || null, cancelReason: b.cancelReason || null,
    },
    company: { name: db.settings.companyName },
    ...extra,
  };
}

/** Busy times from Google Calendar for whole business days; never blocks booking if Google is down. */
async function calendarBusy(from, to, opts) {
  if (!google.connected()) return [];
  const [a, z] = dayRangeUtc(from, to, db.settings.timezone);
  try { return await google.busyIntervals(a, z, opts); }
  catch (e) { console.error('[google] free/busy failed:', e.message); return []; }
}

/** Create the Google Calendar event + Meet link for a booking (best effort). */
async function attachMeeting(b) {
  if (!google.connected() || b.status !== 'confirmed') return false;
  const before = b.meetingUrl;
  try {
    await google.ensureEvent({ booking: b, product: productOf(b), settings: db.settings, manageUrl: manageUrl(b) });
    b.meetingError = undefined;
  } catch (e) {
    b.meetingAttempts = (b.meetingAttempts || 0) + 1;
    b.meetingError = e.message;
    console.error('[google] event/Meet creation failed:', e.message);
  }
  store.save();
  return Boolean(b.meetingUrl && b.meetingUrl !== before);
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

app.get('/api/availability', async (req, res) => {
  const product = findProduct(req.query.product);
  if (!product || !product.active) return res.status(404).json({ error: 'Product not found' });
  const from = time.parseDate(req.query.from) && req.query.from;
  const to = time.parseDate(req.query.to) && req.query.to;
  if (!from || !to || to < from) return res.status(400).json({ error: 'from/to must be YYYY-MM-DD' });
  // Pad one day each side so clients in other time zones get full local days.
  const padFrom = time.addDays(from, -1);
  let padTo = time.addDays(to, 1);
  if (padTo > time.addDays(padFrom, MAX_RANGE_DAYS)) padTo = time.addDays(padFrom, MAX_RANGE_DAYS);
  const externalBusy = await calendarBusy(padFrom, padTo);
  const slots = generateSlots({ product, settings: db.settings, bookings: db.bookings, from: padFrom, to: padTo, externalBusy });
  res.json({ timezone: db.settings.timezone, slots: slots.map((s) => new Date(s).toISOString()) });
});

function normalizePhone(raw) {
  let p = str(raw, 40).replace(/[\s\-().]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  return p;
}

app.post('/api/bookings', async (req, res) => {
  const body = req.body || {};
  const product = findProduct(body.productId);
  if (!product || !product.active) return res.status(404).json({ error: 'Product not found' });

  const name = str(body.name, 120), email = str(body.email, 200).toLowerCase();
  if (!name) return res.status(400).json({ error: 'Please enter your name.' });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });

  const phone = normalizePhone(body.phone);
  if (phone && !/^\+\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Please enter your phone number with country code, e.g. +971 50 123 4567.' });
  if (!phone && db.settings.requirePhone) return res.status(400).json({ error: 'Please enter your WhatsApp / phone number with country code.' });

  const start = Date.parse(body.start);
  if (!Number.isFinite(start)) return res.status(400).json({ error: 'Invalid time.' });

  // Re-check availability at the moment of booking, against our bookings and
  // the live Google Calendar. No await between the check and saving, so two
  // people can't grab the same slot.
  const day = businessDate(start, db.settings.timezone);
  const externalBusy = await calendarBusy(day, day, { fresh: true });
  const free = generateSlots({ product, settings: db.settings, bookings: db.bookings, from: day, to: day, externalBusy });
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
    company: str(body.company, 160), phone, notes: str(body.notes, 2000),
    crmRef: /^[A-Za-z0-9_-]{1,40}$/.test(str(body.ref, 40)) ? str(body.ref, 40) : '',
    timezone: time.isValidTimeZone(tz) ? tz : db.settings.timezone,
    createdAt: new Date().toISOString(),
    remindersSent: [], remindersSkipped: [],
  };
  db.bookings.push(booking);
  store.save();
  google.clearBusyCache();

  await attachMeeting(booking);
  crm.enqueue('booking.created', crmPayload(booking));
  mailer.notify('confirmed', { booking, product, settings: db.settings, manageUrl: manageUrl(booking) });
  res.status(201).json({
    booking: publicBooking(booking), manageUrl: manageUrl(booking), token: booking.cancelToken,
    emailSent: mailer.enabled() || crm.enabled() || (google.connected() && db.settings.googleInviteCustomer),
  });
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

app.post('/api/bookings/:token/cancel', async (req, res) => {
  const b = byToken(req.params.token);
  if (!b) return res.status(404).json({ error: 'Booking not found' });
  if (b.status !== 'cancelled') await cancel(b, 'customer', str(req.body?.reason, 500));
  res.json({ booking: publicBooking(b) });
});

async function cancel(b, by, reason) {
  b.status = 'cancelled';
  b.cancelledAt = new Date().toISOString();
  b.cancelledBy = by;
  if (reason) b.cancelReason = reason;
  store.save();
  google.clearBusyCache();
  try { await google.cancelEvent({ booking: b, settings: db.settings }); }
  catch (e) { console.error('[google] could not delete event:', e.message); b.calendarCancelError = e.message; store.save(); }
  crm.enqueue('booking.cancelled', crmPayload(b));
  mailer.notify('cancelled', { booking: b, product: productOf(b), settings: db.settings, manageUrl: manageUrl(b) });
}

// ---------- Google OAuth callback (public; protected by one-time state) ----------
const GOOGLE_REDIRECT = `${BASE_URL}/api/google/callback`;
app.get('/api/google/callback', async (req, res) => {
  if (req.query.error) return res.redirect(`/admin?google=error&msg=${encodeURIComponent(String(req.query.error))}`);
  try {
    await google.handleCallback({ code: String(req.query.code || ''), state: String(req.query.state || ''), redirectUri: GOOGLE_REDIRECT });
    google.clearBusyCache();
    res.redirect('/admin?google=connected');
  } catch (e) {
    res.redirect(`/admin?google=error&msg=${encodeURIComponent(e.message)}`);
  }
});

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
  res.json({ bookings: list, timezone: db.settings.timezone, emailEnabled: mailer.enabled(), googleConnected: google.connected(), crmEnabled: crm.enabled() });
});

app.post('/api/admin/bookings/:id/cancel', async (req, res) => {
  const b = db.bookings.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (b.status !== 'cancelled') await cancel(b, 'admin', str(req.body?.reason, 500));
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
  if ('color' in body) p.color = /^#[0-9a-f]{6}$/i.test(body.color) ? body.color : '#025c8e';
  if ('durationMinutes' in body) p.durationMinutes = Math.round(Number(body.durationMinutes));
  if ('active' in body) p.active = Boolean(body.active);
  if (!p.name) throw new Error('Product name is required');
  if (!(p.durationMinutes >= 5 && p.durationMinutes <= 480)) throw new Error('Duration must be 5–480 minutes');
  return p;
}

app.get('/api/admin/products', (req, res) => res.json({ products: db.products }));

app.post('/api/admin/products', (req, res) => {
  try {
    const p = cleanProduct({ durationMinutes: 30, active: true, color: '#025c8e', location: 'Online meeting (link sent after booking)', ...req.body }, { id: store.id() });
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

app.get('/api/admin/integrations', (req, res) => {
  const c = db.settings.crm;
  res.json({
    google: { ...google.status(), redirectUri: GOOGLE_REDIRECT },
    googleInviteCustomer: db.settings.googleInviteCustomer,
    crm: { ...c, envUrl: !c.webhookUrl && process.env.CRM_WEBHOOK_URL ? process.env.CRM_WEBHOOK_URL : null, enabled: crm.enabled() },
    reminderMinutesBefore: db.settings.reminderMinutesBefore,
    requirePhone: db.settings.requirePhone,
    deliveries: crm.log(50),
  });
});

app.put('/api/admin/integrations', (req, res) => {
  const b = req.body || {};
  if (b.crm) {
    const url = str(b.crm.webhookUrl, 500);
    if (url && !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'CRM webhook URL must start with https://' });
    const hn = str(b.crm.authHeaderName, 60);
    if (hn && !/^[A-Za-z0-9-]+$/.test(hn)) return res.status(400).json({ error: 'Header name may only contain letters, numbers and dashes' });
    db.settings.crm = { webhookUrl: url, secret: str(b.crm.secret, 200), authHeaderName: hn, authHeaderValue: str(b.crm.authHeaderValue, 500) };
  }
  if (Array.isArray(b.reminderMinutesBefore)) {
    const mins = [...new Set(b.reminderMinutesBefore.map((n) => Math.round(Number(n))).filter((n) => n >= 5 && n <= 20160))].sort((x, y) => y - x);
    db.settings.reminderMinutesBefore = mins;
  }
  if ('googleInviteCustomer' in b) db.settings.googleInviteCustomer = Boolean(b.googleInviteCustomer);
  if ('requirePhone' in b) db.settings.requirePhone = Boolean(b.requirePhone);
  if (b.google) {
    google.setCalendars({
      calendarId: b.google.calendarId !== undefined ? str(b.google.calendarId, 200) : undefined,
      busyCalendars: Array.isArray(b.google.busyCalendars) ? b.google.busyCalendars.map((x) => str(x, 200)).filter(Boolean) : undefined,
    });
  }
  store.save();
  res.json({ ok: true });
});

app.get('/api/admin/google/connect', (req, res) => {
  if (!google.configured()) return res.status(400).json({ error: 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server first (see README).' });
  res.json({ url: google.authUrl(GOOGLE_REDIRECT) });
});

app.post('/api/admin/google/disconnect', (req, res) => { google.disconnect(); google.clearBusyCache(); res.json({ ok: true }); });

app.post('/api/admin/bookings/:id/meeting', async (req, res) => {
  const b = db.bookings.find((x) => x.id === req.params.id);
  if (!b) return res.status(404).json({ error: 'Not found' });
  if (!google.connected()) return res.status(400).json({ error: 'Connect Google Calendar first.' });
  const changed = await attachMeeting(b);
  if (changed) crm.enqueue('booking.updated', crmPayload(b));
  if (!b.meetingUrl) return res.status(502).json({ error: b.meetingError || 'Could not create the meeting.' });
  res.json({ meetingUrl: b.meetingUrl });
});

app.post('/api/admin/crm/test', async (req, res) => {
  if (!crm.enabled()) return res.status(400).json({ error: 'Enter and save a CRM webhook URL first.' });
  const now = Date.now() + 864e5;
  const sample = {
    id: 'test', cancelToken: 'test', status: 'confirmed', productId: db.products[0]?.id, productName: db.products[0]?.name || 'Demo',
    start: new Date(now).toISOString(), end: new Date(now + 30 * 60000).toISOString(),
    name: 'Test Customer', email: 'test@example.com', phone: '+971500000000', company: 'Test Co', notes: 'This is a test event',
    timezone: db.settings.timezone, meetingUrl: 'https://meet.google.com/abc-defg-hij', createdAt: new Date().toISOString(),
  };
  const w = crm.enqueue('test', crmPayload(sample, { test: true }));
  await crm.flush();
  res.json({ status: w.status, response: w.lastResponse || null, error: w.status === 'delivered' ? null : w.lastError });
});

app.post('/api/admin/webhooks/:id/retry', (req, res) => {
  if (!crm.retry(req.params.id)) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Background jobs: reminders, Meet retries, CRM delivery ----------
let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    for (const b of db.bookings) {
      if (b.status !== 'confirmed' || Date.parse(b.end) < now) continue;
      // Retry Meet/calendar creation that failed earlier (up to 10 tries).
      if (google.connected() && !b.meetingUrl && (b.meetingAttempts || 0) < 10) {
        if (await attachMeeting(b)) crm.enqueue('booking.updated', crmPayload(b));
      }
      // Reminders go to the CRM, which sends the email / WhatsApp.
      const { due, skip } = dueReminders(b, db.settings.reminderMinutesBefore || [], now);
      if (!due.length && !skip.length) continue;
      b.remindersSent = b.remindersSent || []; b.remindersSkipped = b.remindersSkipped || [];
      for (const off of due) {
        crm.enqueue('booking.reminder', crmPayload(b, { reminder: { minutesBefore: off } }));
        b.remindersSent.push(off);
      }
      b.remindersSkipped.push(...skip);
      store.save();
    }
    await crm.flush();
  } catch (e) {
    console.error('[jobs]', e);
  } finally { ticking = false; }
}
const TICK_MS = Number(process.env.JOB_INTERVAL_MS || 60000);
setInterval(tick, TICK_MS).unref();
setTimeout(tick, 2000).unref();

// HOST=127.0.0.1 keeps the app reachable only through the reverse proxy (default: all addresses).
app.listen(PORT, process.env.HOST || undefined, () => {
  console.log(`Demo booking running at ${BASE_URL}`);
  console.log(`Admin dashboard:        ${BASE_URL}/admin`);
  console.log(`Google Calendar/Meet:   ${google.connected() ? 'connected' : google.configured() ? 'not connected (connect in Admin → Integrations)' : 'off (set GOOGLE_CLIENT_ID/SECRET)'}`);
  console.log(`CRM webhooks:           ${crm.enabled() ? 'on' : 'off (set in Admin → Integrations)'}`);
  console.log(`SMTP email:             ${mailer.enabled() ? 'on' : 'off'}`);
});
