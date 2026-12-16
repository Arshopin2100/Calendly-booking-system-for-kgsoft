'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { dueReminders } = require('../lib/reminders');

const H = 3600e3;
const start = Date.parse('2027-01-10T10:00:00Z');
const mk = (o = {}) => ({ status: 'confirmed', start: new Date(start).toISOString(), createdAt: new Date(start - 72 * H).toISOString(), ...o });
const offs = [1440, 60];

test('nothing due early', () => {
  assert.deepStrictEqual(dueReminders(mk(), offs, start - 30 * H), { due: [], skip: [] });
});
test('24h reminder due at 24h, then 1h reminder', () => {
  assert.deepStrictEqual(dueReminders(mk(), offs, start - 24 * H + 1000).due, [1440]);
  assert.deepStrictEqual(dueReminders(mk({ remindersSent: [1440] }), offs, start - H).due, [60]);
});
test('already-sent reminders are not repeated', () => {
  assert.deepStrictEqual(dueReminders(mk({ remindersSent: [1440, 60] }), offs, start - H / 2), { due: [], skip: [] });
});
test('booking made 3h ahead skips the 24h reminder but gets the 1h one', () => {
  const b = mk({ createdAt: new Date(start - 3 * H).toISOString() });
  assert.deepStrictEqual(dueReminders(b, offs, start - 2 * H), { due: [], skip: [1440] });
  assert.deepStrictEqual(dueReminders({ ...b, remindersSkipped: [1440] }, offs, start - H).due, [60]);
});
test('after downtime only the latest reminder is sent', () => {
  assert.deepStrictEqual(dueReminders(mk(), offs, start - H / 2), { due: [60], skip: [1440] });
});
test('cancelled or started demos get nothing', () => {
  assert.deepStrictEqual(dueReminders(mk({ status: 'cancelled' }), offs, start - H).due, []);
  assert.deepStrictEqual(dueReminders(mk(), offs, start + 1000).due, []);
});
