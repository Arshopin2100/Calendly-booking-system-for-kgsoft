'use strict';
const t = require('./time');

const MIN = 60 * 1000;

/**
 * Generate available slot start times (UTC ms) for a product between two
 * business-timezone dates (inclusive).
 */
function generateSlots({ product, settings, bookings, from, to, now = Date.now(), externalBusy = [] }) {
  const tz = settings.timezone;
  const duration = product.durationMinutes * MIN;
  const interval = (settings.slotIntervalMinutes || product.durationMinutes) * MIN;
  const buffer = (settings.bufferMinutes || 0) * MIN;
  const earliest = now + (settings.minNoticeHours || 0) * 60 * MIN;

  const today = t.todayIn(tz, now);
  const lastDay = t.addDays(today, settings.maxDaysAhead ?? 60);
  if (from < today) from = today;
  if (to > lastDay) to = lastDay;

  const blocked = new Set(settings.blockedDates || []);
  const busy = bookings
    .filter((b) => b.status === 'confirmed')
    .map((b) => [Date.parse(b.start) - buffer, Date.parse(b.end) + buffer])
    // Busy times from the connected calendar (other meetings) also get the buffer.
    .concat(externalBusy.map(([s, e]) => [s - buffer, e + buffer]));

  const slots = [];
  for (let day = from; day <= to; day = t.addDays(day, 1)) {
    if (blocked.has(day)) continue;
    const ranges = (settings.weeklyHours || {})[t.weekday(day)] || [];
    const { y, m, d } = t.parseDate(day);
    for (const range of ranges) {
      const rs = t.parseHM(range.start), re = t.parseHM(range.end);
      if (rs == null || re == null || re <= rs) continue;
      const rangeStart = t.zonedToUtc(y, m, d, Math.floor(rs / 60), rs % 60, tz);
      const rangeEnd = rangeStart + (re - rs) * MIN;
      for (let s = rangeStart; s + duration <= rangeEnd; s += interval) {
        if (s < earliest) continue;
        const e = s + duration;
        if (busy.some(([bs, be]) => s < be && bs < e)) continue;
        slots.push(s);
      }
    }
  }
  return [...new Set(slots)].sort((a, b) => a - b);
}

/** UTC range [start, end) covering whole business-timezone days from..to. */
function dayRangeUtc(from, to, tz) {
  const a = t.parseDate(from), b = t.parseDate(t.addDays(to, 1));
  return [t.zonedToUtc(a.y, a.m, a.d, 0, 0, tz), t.zonedToUtc(b.y, b.m, b.d, 0, 0, tz)];
}

/** Business-timezone date of an instant. */
function businessDate(ts, tz) {
  return t.dateStr(t.zonedParts(ts, tz));
}

module.exports = { generateSlots, businessDate, dayRangeUtc };
