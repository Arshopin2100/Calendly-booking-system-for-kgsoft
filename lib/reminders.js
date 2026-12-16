'use strict';
// Decides which reminder events are due for a booking.

/**
 * Returns the reminder offsets (minutes before start) that should fire now.
 * A reminder is skipped (not sent late) when the booking was made after its
 * send time, e.g. no "24 hours before" reminder for a demo booked 3 hours ahead.
 */
function dueReminders(booking, offsets, now = Date.now()) {
  if (booking.status !== 'confirmed') return { due: [], skip: [] };
  const start = Date.parse(booking.start);
  const created = Date.parse(booking.createdAt || booking.start);
  const done = new Set([...(booking.remindersSent || []), ...(booking.remindersSkipped || [])]);
  const due = [], skip = [];
  for (const off of offsets) {
    if (done.has(off)) continue;
    const at = start - off * 60000;
    if (now < at) continue;          // not yet
    if (now >= start) { skip.push(off); continue; }  // demo already started
    if (created > at - 60000) { skip.push(off); continue; } // booked too late for this one
    // If the server was down, only send the reminder if a later one isn't also due.
    const laterDue = offsets.some((o) => o < off && !done.has(o) && now >= start - o * 60000);
    (laterDue ? skip : due).push(off);
  }
  return { due, skip };
}

module.exports = { dueReminders };
