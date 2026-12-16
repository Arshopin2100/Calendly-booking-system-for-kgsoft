# KG Soft Demo Booking

A self-hosted, Calendly-style booking system for scheduling product demos of
**Wafi, Telebridge, Gas ERP, Quinoa 1** and any other product you add.

## Features

**For customers** (`/`)
- Pick a product → pick a date on the calendar → pick a time → enter details → booked.
- Times are shown in the visitor's own time zone (they can change it).
- Confirmation page with **Add to Google Calendar**, **.ics download** and a private **manage / cancel** link.
- Direct per-product links, e.g. `/?product=Wafi` — handy for product pages, emails and WhatsApp.

**For your team** (`/admin`, password protected)
- **Bookings:** upcoming / past / cancelled, filter by product, search, cancel, export to CSV.
- **Products:** add, edit, hide or delete products; set duration, colour, description and meeting location.
- **Availability:** your time zone, weekly working hours (several ranges per day), slot interval,
  buffer between demos, minimum notice, how far ahead people can book, and holidays / days off.
- No double booking: a booked slot (plus buffer) is blocked for **all** products, and each booking
  is re-checked on the server when it's submitted.
- Optional email: confirmation and cancellation emails with calendar invites for the customer, plus
  a notification to your team.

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
| `BUSINESS_TIMEZONE` | Initial business time zone on first run (default `Asia/Kolkata`; can be changed in Admin → Availability) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | SMTP server for emails (leave `SMTP_HOST` empty to disable email) |
| `MAIL_FROM` | Sender, e.g. `"KG Soft Demos <demos@yourdomain.com>"` |
| `NOTIFY_EMAIL` | Your team address that receives new-booking / cancellation notices |
| `DATA_DIR` | Where data is stored (default `./data`) |

## Data

Everything is stored in `data/db.json` (created on first run with the four starter products
and Monday–Friday 09:00–13:00 and 14:00–18:00 hours). Back this file up. To deploy, use any Node host
(VPS, Render, Railway, etc.) with a persistent disk for `data/`.

## Tests

```bash
npm test
```
