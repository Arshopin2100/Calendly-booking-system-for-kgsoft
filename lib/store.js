'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

const id = () => crypto.randomBytes(8).toString('hex');
const token = () => crypto.randomBytes(24).toString('base64url');

const workday = [{ start: '09:00', end: '13:00' }, { start: '14:00', end: '18:00' }];

function seed() {
  const product = (name, tagline, color) => ({
    id: id(), name, tagline,
    description: `A live, guided walkthrough of ${name} with a KG Soft product specialist. Bring your questions — we'll tailor the demo to your business.`,
    durationMinutes: 30, color, location: 'Online meeting (link sent after booking)', active: true,
  });
  return {
    products: [
      product('Wafi', 'Product demo', '#9133a1'),
      product('Telebridge', 'Product demo', '#008b9e'),
      product('Gas ERP', 'Product demo', '#d2186c'),
      product('Quinoa 1', 'Product demo', '#e07a1f'),
    ],
    settings: {
      companyName: 'KG Soft Technologies',
      timezone: process.env.BUSINESS_TIMEZONE || 'Asia/Kolkata',
      weeklyHours: { 0: [], 1: workday, 2: workday, 3: workday, 4: workday, 5: workday, 6: [] },
      slotIntervalMinutes: 30,
      bufferMinutes: 15,
      minNoticeHours: 4,
      maxDaysAhead: 60,
      blockedDates: [],
    },
    bookings: [],
  };
}

// Fill in settings added in later versions so older data files keep working.
function migrate(d) {
  const s = d.settings;
  if (s.reminderMinutesBefore === undefined) s.reminderMinutesBefore = [1440, 60];
  if (s.googleInviteCustomer === undefined) s.googleInviteCustomer = false;
  if (s.requirePhone === undefined) s.requirePhone = true;
  if (!s.crm) s.crm = { webhookUrl: '', secret: '', authHeaderName: '', authHeaderValue: '' };
  if (!d.google) d.google = { calendarId: 'primary', busyCalendars: [] };
  if (!d.webhooks) d.webhooks = [];
  // Move the original placeholder colours to the KG Soft logo palette.
  const oldToBrand = { '#2563eb': '#9133a1', '#7c3aed': '#008b9e', '#ea580c': '#d2186c', '#16a34a': '#e07a1f' };
  for (const p of d.products) if (oldToBrand[p.color] && !d.brandColorsApplied) p.color = oldToBrand[p.color];
  d.brandColorsApplied = true;
  return d;
}

let db;
function load() {
  if (db) return db;
  if (fs.existsSync(DB_FILE)) {
    db = migrate(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } else {
    db = migrate(seed());
    save();
  }
  return db;
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

module.exports = { load, save, id, token };
