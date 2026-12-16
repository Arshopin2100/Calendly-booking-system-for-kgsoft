'use strict';
// Small timezone helpers built on Intl (no external libraries).

const fmtCache = new Map();
function formatter(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return fmtCache.get(tz);
}

function isValidTimeZone(tz) {
  try { formatter(tz); return true; } catch { return false; }
}

/** Wall-clock parts of a UTC timestamp in a time zone. */
function zonedParts(ts, tz) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(ts))) p[type] = value;
  return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, ss: +p.second };
}

/** Offset (ms) of tz from UTC at the given instant. */
function tzOffset(ts, tz) {
  const p = zonedParts(ts, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(ts / 1000) * 1000;
}

/** UTC timestamp for a wall-clock time in tz. */
function zonedToUtc(y, m, d, hh, mm, tz) {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const off1 = tzOffset(guess - tzOffset(guess, tz), tz);
  let t = guess - off1;
  const off2 = tzOffset(t, tz);
  if (off2 !== off1) t = guess - off2;
  return t;
}

const pad = (n) => String(n).padStart(2, '0');

function parseDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str || '');
  if (!m) return null;
  return { y: +m[1], m: +m[2], d: +m[3] };
}

function dateStr({ y, m, d }) { return `${y}-${pad(m)}-${pad(d)}`; }

function addDays(str, n) {
  const p = parseDate(str);
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
  return dateStr({ y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() });
}

/** 0 = Sunday … 6 = Saturday */
function weekday(str) {
  const p = parseDate(str);
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
}

function todayIn(tz, now = Date.now()) {
  return dateStr(zonedParts(now, tz));
}

function parseHM(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(str || '');
  if (!m) return null;
  const hh = +m[1], mm = +m[2];
  if (hh > 24 || mm > 59 || (hh === 24 && mm)) return null;
  return hh * 60 + mm;
}

module.exports = {
  isValidTimeZone, zonedParts, tzOffset, zonedToUtc,
  parseDate, dateStr, addDays, weekday, todayIn, parseHM, pad,
};
