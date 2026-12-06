# Driving App

An on-demand driver service: customers book a driver to drive **their own car**, the platform matches a driver, and the platform keeps a commission on the fare.

A public website and three web apps share one API:

| App | Folder | Dev URL | Who uses it |
|---|---|---|---|
| Public website | `apps/web` | http://localhost:5176 | Everyone: company info, services, pricing, "Drive with us" application form, policies |
| Customer PWA | `apps/customer` | http://localhost:5173 | Customers: add cars, book, track, see the OTP |
| Driver PWA | `apps/driver` | http://localhost:5174 | Drivers: go online, accept, start with OTP, end, earnings |
| Drive Admin (dashboard) | `apps/admin` | http://localhost:5175 | Your team: live bookings, driver applications, manual assignment, drivers, payouts, pricing |
| API | `apps/api` | http://localhost:3000/api | Everything above |

Shared types and the booking state machine live in `packages/shared`.

## Launch scope

- **Kerala only.** Pickups must be inside Kerala. The service area is a simplified outline of the state (`SERVICE_AREA` in `packages/shared/src/index.ts`), tested against 16 Kerala towns and 8 nearby places outside it. The API rejects pickups outside, and the customer app explains why.
- **Hourly bookings only.** The driver drives the customer's car and brings them back. Customers book 1–12 whole hours. The final fare uses the actual trip time, with extra time billed in blocks you set in the dashboard. No one-way or outstation trips.
- **No cash.** A booking is marked paid only by a verified online payment (Razorpay, not built yet). Admins can't mark a booking paid by hand; they can only waive a fare.
- **Trip-start OTP.** The customer app shows a 4-digit code once a driver is assigned. The customer reads it to the driver, who enters it to start the trip. Drivers never see the code.

## Stack

- **Node 24+** (developed on 26). The API runs TypeScript **directly** with Node's built-in type stripping, so it has no build step.
- **SQLite** through Node's built-in `node:sqlite`, so there's no native module to compile. WAL mode, plain SQL migrations in `apps/api/migrations`.
- **Fastify 5**, **zod** for request validation, **google-auth-library** to verify Google sign-in.
- **React 19 + Vite 8**, with **vite-plugin-pwa** for the customer and driver apps.
- npm workspaces monorepo.

## Run it locally

```powershell
npm install
Copy-Item .env.example .env   # then set ADMIN_EMAILS to your email
```

Then run each of these in its own terminal:

```powershell
npm run dev:api
```
```powershell
npm run dev:customer
```
```powershell
npm run dev:driver
```
```powershell
npm run dev:admin
```
```powershell
npm run dev:web
```

With `DEV_LOGIN=1` (the default in `.env.example`), each app shows a **Dev login** form, so you can sign in as any email without setting up Google. To try the whole flow:

1. Open Drive Admin (5175) and sign in with the email in `ADMIN_EMAILS`. Under **Drivers**, add a driver (for example `driver@test.local`) and tick *Documents verified*.
2. Open the customer app (5173) and sign in as `customer@test.local`. Add your phone number, add a car, then book with **Use my current location**.
3. Open the driver app (5174) in another browser profile or a private window, so it has its own session. Sign in as `driver@test.local`, **Go online**, and accept the request.
4. Read the 4-digit code from the customer app, **Start trip** in the driver app, then **End trip**.
5. Back in the dashboard: the completed booking shows as unpaid until Razorpay is added (you can waive it), and you can record a payout under **Payouts**.

Testing from outside Kerala? Dev builds only: the customer app shows a **Use sample Kochi location** button, and the driver app uses a sample Kochi position when your real one is outside the service area. Production builds use real GPS only.

```powershell
npm test          # API tests: pricing, Kerala service area, booking lifecycle, driver applications
npm run typecheck
npm run build     # builds the website and the three apps into apps/*/dist
```

## Public website (`apps/web`)

Plain HTML pages (good for Google and fast on cheap phones), built with Vite. No React.

- **Pages:** home (`index.html`), drive with us (`drivers.html`), about and contact (`about.html`), and draft **terms**, **privacy** and **refunds** policies. Razorpay asks for those policy pages before activating payments.
- **Your details live in one file:** `apps/web/site.config.ts`. Every value marked `PLACEHOLDER` is made up: brand name, company name, domain, phone, WhatsApp, email, address, support hours, grievance officer, driver requirements and production app URLs. Pages use them as `{{key}}`; shared header and footer are in `apps/web/partials/`.
- **Prices are live:** the pricing section reads `/api/public/pricing`, so it always matches what you set in Drive Admin. The page has fallback prices if the API is down.
- **Driver applications:** the "Drive with us" form posts to `/api/public/driver-applications` (rate-limited to 5 per connection per hour, with a hidden field that catches bots). Applications appear in Drive Admin under **Applications**: call the applicant, check documents in person, then **Approve as driver** to create their account. The form deliberately doesn't collect Aadhaar numbers or document scans.
- **Policies are drafts.** Each shows a "Draft for review" notice (`partials/draft-notice.html`). Have a lawyer review them, then remove the notice.
- **Also replace** `example.com` in `apps/web/public/robots.txt` and `sitemap.xml`.

### Google sign-in

1. In Google Cloud Console, go to **APIs & Services > Credentials** and create an OAuth client ID of type **Web application**.
2. Under **Authorized JavaScript origins**, add `http://localhost:5173`, `http://localhost:5174`, `http://localhost:5175` and your production domains.
3. Put the client ID in both `GOOGLE_CLIENT_ID` and `VITE_GOOGLE_CLIENT_ID` in `.env`.

How roles are decided:

- Emails in `ADMIN_EMAILS` become **admins**.
- **Drivers** are added by an admin by email. Their first sign-in with that Google account links it.
- Everyone else becomes a **customer**.

The API verifies the Google ID token and sets its own httpOnly session cookie. Native apps can later send the same Google ID token to the same endpoint.

## How it works

**Booking states** (enforced in one place: `transition()` in `apps/api/src/lib/bookings.ts`):

```
searching ──accept / admin assign──▶ assigned ──OTP──▶ in_progress ──end──▶ completed
    │                                  │  └─driver releases / admin reassigns─▶ searching
    └────────── cancel ────────────────┴──▶ cancelled
```

Every change is written to `booking_events` with who did it, for support and disputes.

**Matching:**

- Drivers who are online send their location every 30 seconds.
- `GET /driver/requests` lists bookings still waiting for a driver that are within `DRIVER_RADIUS_KM`, for a car the driver can drive (manual or automatic). Scheduled bookings appear up to 48 hours ahead.
- The first driver to accept gets the booking. The database update only succeeds while the booking is still unclaimed, so two drivers can't both win it.
- Instant bookings with no driver after 2 minutes are highlighted in the dashboard, where ops can assign someone by hand.

**Pricing** (`apps/api/src/lib/pricing.ts`, editable in the dashboard):

```
fare = base fare (covers the first N minutes)
     + extra blocks (rounded up)
     + night surcharge (if any part of the trip is in the night window, India time)
commission = fare × commission %      driver earning = fare − commission
```

- When a booking is created, the pricing rules in force are saved with it, so price changes only affect new bookings.
- The final fare uses the actual start and end times.
- Money is stored as integer paise (1 rupee = 100 paise) to avoid rounding errors.

## Deploy to the Ubuntu VPS

One-time setup (as root or with sudo):

```bash
# Node 24+ (NodeSource), Caddy, sqlite3
curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt install -y nodejs sqlite3
apt install -y caddy   # see https://caddyserver.com/docs/install for the apt repo

useradd --system --create-home --home-dir /opt/driving-app driving
mkdir -p /var/lib/driving-app && chown driving: /var/lib/driving-app
sudo -u driving git clone <your-repo-url> /opt/driving-app

cp /opt/driving-app/.env.example /etc/driving-app.env
#   edit it: set GOOGLE_CLIENT_ID, ADMIN_EMAILS, DATABASE_PATH=/var/lib/driving-app/app.db,
#   and remove DEV_LOGIN. VITE_GOOGLE_CLIENT_ID also needs to be in /opt/driving-app/.env for the build.

cp /opt/driving-app/deploy/driving-api.service /etc/systemd/system/
systemctl enable --now driving-api
cp /opt/driving-app/deploy/Caddyfile /etc/caddy/Caddyfile   # set your domains first
systemctl reload caddy
```

- To deploy an update, run `deploy/deploy.sh` as the `driving` user. It needs sudo rights only for `systemctl restart driving-api`.
- For backups, schedule `deploy/backup.sh` nightly with cron, and also copy the backups off the VPS.

## Not built yet (suggested order)

1. **Razorpay**: create an Order when the trip ends, open Checkout in the customer app, verify the signature on the server, and treat the `payment.captured` webhook as the final word. The `payments` table is already in the schema. Activation needs Terms, Privacy, Refund and Contact pages: drafts are now on the public website, pending your details and a lawyer's review.
2. **Car photos at trip start and end**, to settle damage disputes. This needs file upload and storage.
3. **Live updates and push notifications**: replace the 10-second polling with Socket.IO, and add Web Push so drivers hear about new requests. On iOS, web push only works once the PWA is added to the home screen, and a PWA can't track location in the background. Recruit Android drivers first, and plan for the driver app to be the first native app.
4. **Phone OTP login** for drivers, and phone verification for customers.
5. Ratings, cancellation fees and rate limiting on the API. Later: one-way trips with a return allowance, and more cities.
