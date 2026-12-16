'use strict';
// Sends booking events to your CRM as signed JSON webhooks, so the CRM can
// send the emails and WhatsApp messages. Deliveries are queued in the
// database and retried with backoff, so nothing is lost if the CRM is down.

const crypto = require('crypto');
const store = require('./store');

const RETRY_MINUTES = [1, 5, 15, 60, 180, 720]; // then give up
const KEEP_LOG = 300;
const db = () => store.load();

function config() {
  const s = db().settings.crm || {};
  return {
    url: s.webhookUrl || process.env.CRM_WEBHOOK_URL || '',
    secret: s.secret || process.env.CRM_WEBHOOK_SECRET || '',
    headerName: s.authHeaderName || '',
    headerValue: s.authHeaderValue || '',
  };
}
const enabled = () => Boolean(config().url);

function sign(secret, timestamp, body) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** Queue an event for delivery. Returns the delivery record (or null if CRM not set up). */
function enqueue(event, payload) {
  if (!enabled()) return null;
  const d = db();
  d.webhooks = d.webhooks || [];
  const delivery = {
    id: store.id(), event, payload: { event, id: null, occurredAt: new Date().toISOString(), ...payload },
    status: 'pending', attempts: 0, nextAttemptAt: Date.now(), createdAt: new Date().toISOString(),
  };
  delivery.payload.id = delivery.id;
  d.webhooks.push(delivery);
  trim();
  store.save();
  process.nextTick(flush);
  return delivery;
}

function trim() {
  const d = db();
  const done = d.webhooks.filter((w) => w.status !== 'pending');
  if (done.length > KEEP_LOG) {
    const drop = new Set(done.slice(0, done.length - KEEP_LOG).map((w) => w.id));
    d.webhooks = d.webhooks.filter((w) => !drop.has(w.id));
  }
}

async function deliver(w) {
  const cfg = config();
  const body = JSON.stringify(w.payload);
  const ts = Math.floor(Date.now() / 1000).toString();
  const headers = {
    'Content-Type': 'application/json', 'User-Agent': 'KGSoft-Demo-Booking/1.0',
    'X-KGSoft-Event': w.event, 'X-KGSoft-Delivery': w.id, 'X-KGSoft-Timestamp': ts,
  };
  if (cfg.secret) headers['X-KGSoft-Signature'] = `sha256=${sign(cfg.secret, ts, body)}`;
  if (cfg.headerName && cfg.headerValue) headers[cfg.headerName] = cfg.headerValue;

  w.attempts++;
  w.lastAttemptAt = new Date().toISOString();
  try {
    const res = await fetch(cfg.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
    const text = (await res.text().catch(() => '')).slice(0, 300);
    w.lastResponse = `${res.status} ${text}`.trim();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    w.status = 'delivered';
    w.deliveredAt = new Date().toISOString();
  } catch (e) {
    w.lastError = e.message;
    if (w.attempts > RETRY_MINUTES.length) w.status = 'failed';
    else w.nextAttemptAt = Date.now() + RETRY_MINUTES[w.attempts - 1] * 60000;
  }
}

let flushing = false;
async function flush() {
  if (flushing || !enabled()) return;
  flushing = true;
  try {
    const due = (db().webhooks || []).filter((w) => w.status === 'pending' && w.nextAttemptAt <= Date.now());
    for (const w of due) { await deliver(w); store.save(); }
  } finally { flushing = false; }
}

function retry(id) {
  const w = (db().webhooks || []).find((x) => x.id === id);
  if (!w) return false;
  w.status = 'pending'; w.nextAttemptAt = Date.now(); w.attempts = 0;
  store.save();
  process.nextTick(flush);
  return true;
}

function log(limit = 50) {
  return (db().webhooks || []).slice(-limit).reverse()
    .map(({ payload, ...w }) => ({ ...w, bookingId: payload.booking && payload.booking.id, customer: payload.booking && payload.booking.customer && payload.booking.customer.name }));
}

module.exports = { enabled, config, enqueue, flush, retry, log, sign };
