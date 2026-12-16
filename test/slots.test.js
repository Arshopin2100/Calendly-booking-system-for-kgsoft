'use strict';
const test = require('node:test');
const assert = require('node:assert');
const t = require('../lib/time');
const { generateSlots } = require('../lib/slots');

const product = { durationMinutes: 30 };
const base = {
  timezone: 'Asia/Kolkata',
  weeklyHours: { 0: [], 1: [{ start: '09:00', end: '11:00' }], 2: [], 3: [], 4: [], 5: [], 6: [] },
  slotIntervalMinutes: 30, bufferMinutes: 0, minNoticeHours: 0, maxDaysAhead: 60, blockedDates: [],
};
// Sunday 2027-01-03 00:00 UTC; Monday 2027-01-04 is the working day.
const now = Date.parse('2027-01-03T00:00:00Z');
const iso = (a) => a.map((s) => new Date(s).toISOString());

test('zonedToUtc handles fixed and DST zones', () => {
  assert.strictEqual(new Date(t.zonedToUtc(2027, 1, 4, 9, 0, 'Asia/Kolkata')).toISOString(), '2027-01-04T03:30:00.000Z');
  assert.strictEqual(new Date(t.zonedToUtc(2027, 7, 1, 9, 0, 'America/New_York')).toISOString(), '2027-07-01T13:00:00.000Z');
  assert.strictEqual(new Date(t.zonedToUtc(2027, 1, 1, 9, 0, 'America/New_York')).toISOString(), '2027-01-01T14:00:00.000Z');
});

test('generates slots within working hours', () => {
  const s = generateSlots({ product, settings: base, bookings: [], from: '2027-01-03', to: '2027-01-05', now });
  assert.deepStrictEqual(iso(s), ['2027-01-04T03:30:00.000Z', '2027-01-04T04:00:00.000Z', '2027-01-04T04:30:00.000Z', '2027-01-04T05:00:00.000Z']);
});

test('booked slots and buffer are excluded', () => {
  const bookings = [{ status: 'confirmed', start: '2027-01-04T04:00:00.000Z', end: '2027-01-04T04:30:00.000Z' }];
  const s = generateSlots({ product, settings: { ...base, bufferMinutes: 15 }, bookings, from: '2027-01-04', to: '2027-01-04', now });
  assert.deepStrictEqual(iso(s), ['2027-01-04T05:00:00.000Z']);
});

test('cancelled bookings free the slot', () => {
  const bookings = [{ status: 'cancelled', start: '2027-01-04T04:00:00.000Z', end: '2027-01-04T04:30:00.000Z' }];
  assert.strictEqual(generateSlots({ product, settings: base, bookings, from: '2027-01-04', to: '2027-01-04', now }).length, 4);
});

test('blocked dates, min notice and max days ahead', () => {
  assert.strictEqual(generateSlots({ product, settings: { ...base, blockedDates: ['2027-01-04'] }, bookings: [], from: '2027-01-04', to: '2027-01-04', now }).length, 0);
  const late = Date.parse('2027-01-04T03:45:00Z');
  assert.deepStrictEqual(iso(generateSlots({ product, settings: { ...base, minNoticeHours: 1 }, bookings: [], from: '2027-01-04', to: '2027-01-04', now: late })),
    ['2027-01-04T05:00:00.000Z']);
  assert.strictEqual(generateSlots({ product, settings: { ...base, maxDaysAhead: 0 }, bookings: [], from: '2027-01-04', to: '2027-01-04', now }).length, 0);
});

test('slots must fit fully inside the range', () => {
  const s = generateSlots({ product: { durationMinutes: 45 }, settings: base, bookings: [], from: '2027-01-04', to: '2027-01-04', now });
  assert.deepStrictEqual(iso(s), ['2027-01-04T03:30:00.000Z', '2027-01-04T04:00:00.000Z', '2027-01-04T04:30:00.000Z']);
});
