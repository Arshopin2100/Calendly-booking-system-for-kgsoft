'use strict';
const nodemailer = require('nodemailer');
const { buildIcs } = require('./ics');

let transport = null;
if (process.env.SMTP_HOST) {
  transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

const enabled = () => Boolean(transport);

function when(booking, tz) {
  return new Date(booking.start).toLocaleString('en-US', {
    timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

async function send(msg) {
  if (!transport) return;
  try {
    await transport.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, ...msg });
  } catch (err) {
    console.error('[mail] failed to send:', err.message);
  }
}

async function notify(kind, { booking, product, settings, manageUrl }) {
  if (!transport) return;
  const custTz = booking.timezone || settings.timezone;
  const ics = buildIcs({ booking, product, companyName: settings.companyName, manageUrl,
    method: kind === 'cancelled' ? 'CANCEL' : 'REQUEST' });
  const attach = [{ filename: 'demo.ics', content: ics, contentType: 'text/calendar' }];
  const verb = kind === 'cancelled' ? 'cancelled' : 'confirmed';

  await send({
    to: booking.email,
    subject: `Your ${product.name} demo is ${verb}`,
    text: [
      `Hi ${booking.name},`, '',
      `Your ${product.name} demo with ${settings.companyName} is ${verb}.`,
      `When: ${when(booking, custTz)}`,
      `Duration: ${product.durationMinutes} minutes`,
      `Where: ${booking.meetingUrl || product.location || 'Online'}`, '',
      kind === 'cancelled' ? 'You can book a new time any time on our booking page.' : `Need to cancel? ${manageUrl}`,
      '', `— ${settings.companyName}`,
    ].join('\n'),
    attachments: attach,
  });

  if (process.env.NOTIFY_EMAIL) {
    await send({
      to: process.env.NOTIFY_EMAIL,
      subject: `[${verb.toUpperCase()}] ${product.name} demo — ${booking.name}${booking.company ? ` (${booking.company})` : ''}`,
      text: [
        `Product: ${product.name}`,
        `When: ${when(booking, settings.timezone)}`,
        `Name: ${booking.name}`, `Email: ${booking.email}`,
        `Company: ${booking.company || '-'}`, `Phone: ${booking.phone || '-'}`,
        `Notes: ${booking.notes || '-'}`,
      ].join('\n'),
      attachments: attach,
    });
  }
}

module.exports = { enabled, notify };
