'use strict';
// Runs the real server against a fake Google API and a fake CRM.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SECRET = 's3cret';
const calls = { google: [], crm: [] };

function startMock() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(obj ? JSON.stringify(obj) : ''); };
        if (req.url === '/token') return json(200, { access_token: 'at', expires_in: 3600 });
        if (req.url.startsWith('/calendar/v3/freeBusy')) {
          calls.google.push({ method: 'FREEBUSY', body: JSON.parse(body) });
          return json(200, { calendars: { primary: { busy: [{ start: `${global.DAY}T10:00:00Z`, end: `${global.DAY}T11:00:00Z` }] } } });
        }
        if (req.url.startsWith('/calendar/v3/calendars/primary/events')) {
          calls.google.push({ method: req.method, url: req.url, body: body && JSON.parse(body), auth: req.headers.authorization });
          if (req.method === 'POST') return json(200, { id: 'evt1', htmlLink: 'https://calendar.example/evt1', hangoutLink: 'https://meet.google.com/abc-defg-hij' });
          if (req.method === 'DELETE') { res.writeHead(204); return res.end(); }
        }
        if (req.url === '/crm') {
          calls.crm.push({ headers: req.headers, body: JSON.parse(body), raw: body });
          return json(200, { ok: true });
        }
        json(404, {});
      });
    });
    srv.listen(0, () => resolve(srv));
  });
}

const waitFor = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('timed out');
};

test('Google blocking, Meet creation and CRM webhooks', async (t) => {
  const mock = await startMock();
  const mockUrl = `http://127.0.0.1:${mock.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kgsoft-test-'));

  // Prepare data: open every day, UTC, Google already connected, CRM set.
  process.env.DATA_DIR = dir;
  const store = require('../lib/store');
  const db = store.load();
  const allDay = [{ start: '00:00', end: '24:00' }];
  Object.assign(db.settings, {
    timezone: 'UTC', minNoticeHours: 0, bufferMinutes: 0, slotIntervalMinutes: 30,
    weeklyHours: { 0: allDay, 1: allDay, 2: allDay, 3: allDay, 4: allDay, 5: allDay, 6: allDay },
    crm: { webhookUrl: `${mockUrl}/crm`, secret: SECRET, authHeaderName: 'X-Api-Key', authHeaderValue: 'k1' },
  });
  db.google = { refreshToken: 'rt', calendarId: 'primary', busyCalendars: [] };
  store.save();
  const product = db.products.find((p) => p.name === 'Gas ERP');

  const d = new Date(Date.now() + 3 * 864e5);
  global.DAY = d.toISOString().slice(0, 10);

  const port = 3400 + Math.floor(Math.random() * 500);
  const proc = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), ADMIN_PASSWORD: 'pw', GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 'cs',
      GOOGLE_TOKEN_URL: `${mockUrl}/token`, GOOGLE_API_BASE: mockUrl, CRM_WEBHOOK_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; proc.stdout.on('data', (c) => (log += c)); proc.stderr.on('data', (c) => (log += c));
  t.after(() => { proc.kill(); mock.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${port}`;
  await waitFor(() => log.includes('running at'));
  assert.match(log, /Google Calendar\/Meet:\s+connected/);

  const api = async (p, opts = {}) => {
    const r = await fetch(base + p, { ...opts, headers: { 'Content-Type': 'application/json' }, body: opts.body && JSON.stringify(opts.body) });
    return { status: r.status, body: await r.json() };
  };

  // 1. Busy time from Google is blocked
  const av = await api(`/api/availability?product=${product.id}&from=${DAY}&to=${DAY}`);
  const slots = new Set(av.body.slots);
  assert.ok(slots.has(`${DAY}T09:30:00.000Z`));
  assert.ok(!slots.has(`${DAY}T10:00:00.000Z`), '10:00 should be blocked by Google busy');
  assert.ok(!slots.has(`${DAY}T10:30:00.000Z`), '10:30 should be blocked by Google busy');
  assert.ok(slots.has(`${DAY}T11:00:00.000Z`));

  const form = { productId: product.id, name: 'Ahmed Ali', email: 'ahmed@example.com', company: 'Acme', notes: 'hi', timezone: 'Asia/Dubai' };

  // 2. Can't book a Google-busy slot, and phone is validated
  assert.strictEqual((await api('/api/bookings', { method: 'POST', body: { ...form, phone: '+971501234567', start: `${DAY}T10:00:00.000Z` } })).status, 409);
  assert.strictEqual((await api('/api/bookings', { method: 'POST', body: { ...form, phone: '0501234567', start: `${DAY}T11:00:00.000Z` } })).status, 400);
  assert.strictEqual((await api('/api/bookings', { method: 'POST', body: { ...form, phone: '', start: `${DAY}T11:00:00.000Z` } })).status, 400);

  // 3. Book: Google event with Meet is created, CRM gets booking.created
  const r = await api('/api/bookings', { method: 'POST', body: { ...form, phone: '00971 50-123 4567', ref: 'LEAD-00012', start: `${DAY}T11:00:00.000Z` } });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.body.booking.meetingUrl, 'https://meet.google.com/abc-defg-hij');
  const ev = calls.google.find((c) => c.method === 'POST');
  assert.match(ev.url, /conferenceDataVersion=1/);
  assert.match(ev.url, /sendUpdates=none/);
  assert.strictEqual(ev.auth, 'Bearer at');
  assert.strictEqual(ev.body.conferenceData.createRequest.conferenceSolutionKey.type, 'hangoutsMeet');
  assert.strictEqual(ev.body.start.dateTime, `${DAY}T11:00:00.000Z`);

  const created = await waitFor(() => calls.crm.find((c) => c.body.event === 'booking.created'));
  const b = created.body.booking;
  assert.strictEqual(b.customer.phone, '+971501234567');
  assert.strictEqual(b.customer.phoneDigits, '971501234567');
  assert.strictEqual(b.crmRef, 'LEAD-00012');
  assert.strictEqual(b.meetingUrl, 'https://meet.google.com/abc-defg-hij');
  assert.strictEqual(b.product.name, 'Gas ERP');
  assert.match(b.startCustomerLocal, /3:00\s?pm/i); // 11:00 UTC = 3pm Dubai
  assert.strictEqual(created.headers['x-api-key'], 'k1');
  const ts = created.headers['x-kgsoft-timestamp'];
  const expected = crypto.createHmac('sha256', SECRET).update(`${ts}.${created.raw}`).digest('hex');
  assert.strictEqual(created.headers['x-kgsoft-signature'], `sha256=${expected}`);

  // 4. The booked slot is gone; ICS contains the Meet link
  const av2 = await api(`/api/availability?product=${product.id}&from=${DAY}&to=${DAY}`);
  assert.ok(!av2.body.slots.includes(`${DAY}T11:00:00.000Z`));
  const ics = await (await fetch(`${base}/api/bookings/${r.body.token}/ics`)).text();
  assert.match(ics, /meet\.google\.com\/abc-defg-hij/);

  // 5. Cancel: Google event deleted, CRM gets booking.cancelled
  await api(`/api/bookings/${r.body.token}/cancel`, { method: 'POST', body: { reason: 'clash' } });
  assert.ok(calls.google.find((c) => c.method === 'DELETE' && c.url.includes('/evt1')));
  const cancelled = await waitFor(() => calls.crm.find((c) => c.body.event === 'booking.cancelled'));
  assert.strictEqual(cancelled.body.booking.cancelReason, 'clash');
});
