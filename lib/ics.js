'use strict';

const stamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const esc = (s = '') => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => '\\' + c);

function buildIcs({ booking, product, companyName, manageUrl, method = 'PUBLISH' }) {
  const cancelled = booking.status === 'cancelled';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//KG Soft//Demo Booking//EN', `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${booking.id}@kgsoft-demo-booking`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(booking.start)}`,
    `DTEND:${stamp(booking.end)}`,
    `SUMMARY:${esc(`${product.name} demo — ${companyName}`)}`,
    `DESCRIPTION:${esc(`Demo of ${product.name} for ${booking.name}.\n${booking.meetingUrl ? `Join: ${booking.meetingUrl}\n` : ''}Manage or cancel: ${manageUrl}`)}`,
    `LOCATION:${esc(booking.meetingUrl || product.location || 'Online')}`,
    ...(booking.meetingUrl ? [`URL:${booking.meetingUrl}`] : []),
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

function googleCalendarUrl({ booking, product, companyName, manageUrl }) {
  const p = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${product.name} demo — ${companyName}`,
    dates: `${stamp(booking.start)}/${stamp(booking.end)}`,
    details: `${booking.meetingUrl ? `Join: ${booking.meetingUrl}\n` : ''}Manage or cancel: ${manageUrl}`,
    location: booking.meetingUrl || product.location || 'Online',
  });
  return `https://calendar.google.com/calendar/render?${p}`;
}

module.exports = { buildIcs, googleCalendarUrl };
