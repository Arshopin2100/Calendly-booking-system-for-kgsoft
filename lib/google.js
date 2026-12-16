'use strict';
// Google Calendar + Google Meet integration (OAuth2, plain fetch — no SDK).
// One connected Google account: its calendar(s) block availability, and every
// booking becomes a calendar event with an auto-created Google Meet link.

const crypto = require('crypto');
const store = require('./store');

const AUTH_URL = process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const API = (process.env.GOOGLE_API_BASE || 'https://www.googleapis.com').replace(/\/$/, '');
const SCOPES = [
  'openid', 'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.freebusy',
];

const clientId = () => process.env.GOOGLE_CLIENT_ID;
const clientSecret = () => process.env.GOOGLE_CLIENT_SECRET;
const configured = () => Boolean(clientId() && clientSecret());
const db = () => store.load();
const connected = () => Boolean(configured() && db().google && db().google.refreshToken);

function status() {
  const g = db().google || {};
  return {
    configured: configured(), connected: connected(), email: g.email || null,
    calendarId: g.calendarId || 'primary', busyCalendars: g.busyCalendars || [],
    lastError: g.lastError || null,
  };
}

// ---------- OAuth ----------
const pendingStates = new Map(); // state -> expiry

function authUrl(redirectUri) {
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, Date.now() + 10 * 60 * 1000);
  const p = new URLSearchParams({
    client_id: clientId(), redirect_uri: redirectUri, response_type: 'code',
    scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
  });
  return `${AUTH_URL}?${p}`;
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId(), client_secret: clientSecret(), ...params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google token error: ${data.error_description || data.error || res.status}`);
  return data;
}

function emailFromIdToken(idToken) {
  try { return JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString()).email || null; }
  catch { return null; }
}

async function handleCallback({ code, state, redirectUri }) {
  const exp = pendingStates.get(state);
  pendingStates.delete(state);
  if (!exp || exp < Date.now()) throw new Error('Connection link expired — please try again from the admin page.');
  const tok = await tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri });
  if (!tok.refresh_token) throw new Error('Google did not return a refresh token. Remove the app at myaccount.google.com/permissions and connect again.');
  const d = db();
  d.google = {
    ...(d.google || {}),
    refreshToken: tok.refresh_token, accessToken: tok.access_token,
    expiresAt: Date.now() + (tok.expires_in - 60) * 1000,
    email: tok.id_token ? emailFromIdToken(tok.id_token) : null,
    calendarId: (d.google && d.google.calendarId) || 'primary',
    lastError: null,
  };
  store.save();
}

function disconnect() {
  const d = db();
  const rt = d.google && d.google.refreshToken;
  d.google = { calendarId: (d.google && d.google.calendarId) || 'primary', busyCalendars: (d.google && d.google.busyCalendars) || [] };
  store.save();
  if (rt) fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(rt)}`, { method: 'POST' }).catch(() => {});
}

async function accessToken() {
  const g = db().google;
  if (g.accessToken && g.expiresAt > Date.now()) return g.accessToken;
  const tok = await tokenRequest({ refresh_token: g.refreshToken, grant_type: 'refresh_token' });
  g.accessToken = tok.access_token;
  g.expiresAt = Date.now() + (tok.expires_in - 60) * 1000;
  store.save();
  return g.accessToken;
}

async function gapi(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = `Google API ${res.status}: ${(data.error && data.error.message) || 'request failed'}`;
    db().google.lastError = { message: msg, at: new Date().toISOString() };
    store.save();
    throw Object.assign(new Error(msg), { status: res.status });
  }
  return data;
}

// ---------- Busy times ----------
const busyCache = new Map(); // key -> { at, busy }
const BUSY_TTL = 60 * 1000;
function clearBusyCache() { busyCache.clear(); }

/** Busy intervals [startMs, endMs] from the connected calendar(s). */
async function busyIntervals(timeMin, timeMax, { fresh = false } = {}) {
  if (!connected()) return [];
  const key = `${timeMin}|${timeMax}`;
  const hit = busyCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < BUSY_TTL) return hit.busy;
  const g = db().google;
  const ids = [...new Set([g.calendarId || 'primary', ...(g.busyCalendars || [])])];
  const data = await gapi('POST', '/calendar/v3/freeBusy', {
    timeMin: new Date(timeMin).toISOString(), timeMax: new Date(timeMax).toISOString(),
    items: ids.map((id) => ({ id })),
  });
  const busy = [];
  for (const cal of Object.values(data.calendars || {})) {
    for (const b of cal.busy || []) busy.push([Date.parse(b.start), Date.parse(b.end)]);
  }
  busyCache.set(key, { at: Date.now(), busy });
  if (busyCache.size > 200) busyCache.delete(busyCache.keys().next().value);
  return busy;
}

// ---------- Events + Meet ----------
function eventBody({ booking, product, settings, manageUrl }) {
  const lines = [
    `${product.name} demo booked via the KG Soft booking page.`, '',
    `Customer: ${booking.name}`, `Email: ${booking.email}`, `Phone: ${booking.phone || '-'}`,
    `Company: ${booking.company || '-'}`, `Customer time zone: ${booking.timezone}`, '',
    `Notes: ${booking.notes || '-'}`, '', `Manage / cancel: ${manageUrl}`,
  ];
  return {
    summary: `${product.name} demo — ${booking.name}${booking.company ? ` (${booking.company})` : ''}`,
    description: lines.join('\n'),
    start: { dateTime: booking.start }, end: { dateTime: booking.end },
    attendees: settings.googleInviteCustomer ? [{ email: booking.email, displayName: booking.name }] : [],
    conferenceData: { createRequest: { requestId: `kgsoft-${booking.id}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } },
    extendedProperties: { private: { kgsoftBookingId: booking.id } },
  };
}

const calPath = () => `/calendar/v3/calendars/${encodeURIComponent(db().google.calendarId || 'primary')}/events`;

function meetLinkOf(ev) {
  if (ev.hangoutLink) return ev.hangoutLink;
  const ep = ((ev.conferenceData && ev.conferenceData.entryPoints) || []).find((e) => e.entryPointType === 'video');
  return ep ? ep.uri : null;
}

/** Create (or finish creating) the calendar event + Meet link. Mutates booking. */
async function ensureEvent({ booking, product, settings, manageUrl }) {
  const sendUpdates = settings.googleInviteCustomer ? 'all' : 'none';
  let ev;
  if (!booking.calendarEventId) {
    ev = await gapi('POST', `${calPath()}?conferenceDataVersion=1&sendUpdates=${sendUpdates}`,
      eventBody({ booking, product, settings, manageUrl }));
    booking.calendarEventId = ev.id;
    booking.calendarEventUrl = ev.htmlLink || null;
  } else {
    ev = await gapi('GET', `${calPath()}/${encodeURIComponent(booking.calendarEventId)}`);
  }
  const link = meetLinkOf(ev);
  if (link) booking.meetingUrl = link;
  return booking;
}

async function cancelEvent({ booking, settings }) {
  if (!connected() || !booking.calendarEventId) return;
  const sendUpdates = settings.googleInviteCustomer ? 'all' : 'none';
  try {
    await gapi('DELETE', `${calPath()}/${encodeURIComponent(booking.calendarEventId)}?sendUpdates=${sendUpdates}`);
  } catch (e) {
    if (e.status !== 404 && e.status !== 410) throw e;
  }
}

function setCalendars({ calendarId, busyCalendars }) {
  const d = db();
  d.google = d.google || {};
  if (calendarId !== undefined) d.google.calendarId = calendarId || 'primary';
  if (busyCalendars !== undefined) d.google.busyCalendars = busyCalendars;
  store.save();
  clearBusyCache();
}

module.exports = {
  configured, connected, status, authUrl, handleCallback, disconnect,
  busyIntervals, clearBusyCache, ensureEvent, cancelEvent, setCalendars,
};
