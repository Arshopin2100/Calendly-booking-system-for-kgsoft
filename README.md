# KG Soft Demo Booking

A self-hosted, Calendly-style booking system for scheduling product demos of
**Wafi, Telebridge, Gas ERP, Quinoa 1** and any other product you add.

## Features

**For customers** (`/`)
- Pick a product → pick a date on the calendar → pick a time → enter details → booked.
- Times are shown in the visitor's own time zone (they can change it).
- Confirmation page with **Add to Google Calendar**, **.ics download** and a private **manage / cancel** link.
- Direct per-product links, e.g. `/?product=Wafi` — handy for product pages, emails and WhatsApp.
- Links can pre-fill the form: `/?product=Wafi&name=…&email=…&phone=%2B9198…&company=…&ref=LEAD-00012`.
  `ref` is sent back to the CRM as `booking.crmRef`, so the booking lands on that exact lead. The KGSOFT CRM builds these links for you ("Send booking link").

**For your team** (`/admin`, password protected)
- **Bookings:** upcoming / past / cancelled, filter by product, search, cancel, export to CSV.
- **Products:** add, edit, hide or delete products; set duration, colour, description and meeting location.
- **Availability:** your time zone, weekly working hours (several ranges per day), slot interval,
  buffer between demos, minimum notice, how far ahead people can book, and holidays / days off.
- No double booking: a booked slot (plus buffer) is blocked for **all** products, and each booking
  is re-checked on the server when it's submitted.
- **Integrations:** connect Google Calendar and your CRM, set reminder times, and see every CRM delivery.

**Automation**
- **Google Calendar blocking:** times when you're busy in Google Calendar (and any extra calendars you
  list, e.g. colleagues) are never offered. Checked live again at the moment of booking.
- **Google Meet:** every booking is added to your Google Calendar with its own Meet link. The link is
  shown on the confirmation page, in the .ics file, and sent to your CRM.
- **CRM webhooks:** bookings, cancellations and reminders are POSTed to your CRM, which sends the
  emails and WhatsApp messages. Failed deliveries are retried automatically.
- **Reminders:** by default 1 day and 1 hour before each demo (configurable).
- Optional SMTP email straight from this app, if you ever want it without the CRM.

## Run it

Requires Node.js 18+.

```bash
npm install
cp .env.example .env     # then edit: set ADMIN_PASSWORD at least
npm start
```

- Booking page: http://localhost:3000
- Admin: http://localhost:3000/admin

## Configuration (`.env`)

| Variable | Purpose |
| --- | --- |
| `PORT` | Port to listen on (default 3000) |
| `BASE_URL` | Public URL of the site, used in emails and calendar invites |
| `ADMIN_PASSWORD` | Password for `/admin` (**change it** — default is `admin`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google OAuth client for Calendar + Meet (see below) |
| `CRM_WEBHOOK_URL`, `CRM_WEBHOOK_SECRET` | Default CRM webhook (Admin → Integrations overrides it) |
| `BUSINESS_TIMEZONE` | Initial business time zone on first run (default `Asia/Kolkata`; can be changed in Admin → Availability) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | SMTP server for emails (leave `SMTP_HOST` empty to disable email) |
| `MAIL_FROM` | Sender, e.g. `"KG Soft Demos <demos@yourdomain.com>"` |
| `NOTIFY_EMAIL` | Your team address that receives new-booking / cancellation notices |
| `DATA_DIR` | Where data is stored (default `./data`) |
| `HOST` | Address to listen on (default: all; `127.0.0.1` when behind a reverse proxy) |

## Google Calendar + Meet

1. Go to [Google Cloud Console](https://console.cloud.google.com/), create (or pick) a project.
2. **APIs & Services → Library →** enable **Google Calendar API**.
3. **APIs & Services → OAuth consent screen:** User type *Internal* if you use Google Workspace
   (otherwise *External*, and publish the app so the connection doesn't expire after 7 days).
4. **APIs & Services → Credentials → Create credentials → OAuth client ID →** *Web application*.
   Add the authorised redirect URI: `https://YOUR-DOMAIN/api/google/callback`
   (the exact value is shown in Admin → Integrations; it is `BASE_URL` + `/api/google/callback`).
5. Put the client ID and secret in `.env` as `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`, restart.
6. In **Admin → Integrations**, click **Connect Google Calendar** and sign in with the account whose
   calendar should hold the demos (e.g. a shared `demos@` account, or the presenter's).

Optional: list colleagues' calendars under "Also block time from these calendars" so a demo is never
booked while they're busy.

## CRM webhooks (emails & WhatsApp)

In **Admin → Integrations**, enter your CRM's webhook URL (and optionally a signing secret or an auth
header such as `Authorization: Bearer …`). Click **Send test event** to check it.

Every event is a `POST` with a JSON body:

| Event | When |
| --- | --- |
| `booking.created` | A customer books a demo |
| `booking.updated` | The Meet link was added after the booking (if Google was slow) |
| `booking.reminder` | At each reminder time; `reminder.minutesBefore` says which one |
| `booking.cancelled` | Customer or admin cancels |
| `test` | The "Send test event" button |

Useful fields: `booking.customer.name/email/phone/phoneDigits/company`, `booking.product.name`,
`booking.startCustomerLocal` (ready-to-print time in the customer's time zone), `booking.meetingUrl`,
`booking.manageUrl` (customer's cancel link), `booking.crmRef` (the `ref` from the link, or null). The full example is shown in Admin → Integrations.

Headers: `X-KGSoft-Event`, `X-KGSoft-Delivery` (unique id — use it to ignore duplicates),
`X-KGSoft-Timestamp`, and `X-KGSoft-Signature: sha256=<hex>` when a secret is set, where the hex is
`HMAC-SHA256(secret, timestamp + "." + rawBody)`. Any 2xx response counts as delivered; anything else
is retried after 1 min, 5 min, 15 min, 1 h, 3 h and 12 h.

## Data

Everything is stored in `data/db.json` (created on first run with the four starter products
and Monday–Friday 09:00–13:00 and 14:00–18:00 hours). Back this file up. To deploy, use any Node host
(VPS, Render, Railway, etc.) with a persistent disk for `data/`.

### Windows server (Caddy + NSSM)

On the KG Soft server, in PowerShell as Administrator:

```powershell
git clone https://github.com/Arshopin2100/Calendly-booking-system-for-kgsoft.git C:\apps\kgsoft-booking
powershell -ExecutionPolicy Bypass -File C:\apps\kgsoft-booking\deploy\windows\install.ps1
```

It serves `https://book.kgsofttechnologies.com` from port 3030 (loopback only), keeps data in
`C:\apps\kgsoft-booking-data`, installs the `KgsoftBooking` service, adds the Caddy block and prints the
admin password once. Run the same `install.ps1` line again to update. Options: `-Domain`, `-Port`,
`-NoCaddy`, `-NoHosts`. Because the server cannot reach its own public address, it maps the domain to
127.0.0.1 in the hosts file, and the CRM webhook on that server should be the local one
(`http://127.0.0.1:3010/api/v1/public/demo-bookings/<id>`).

## Tests

```bash
npm test
```
