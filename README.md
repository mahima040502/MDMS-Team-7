# MDMS Phase 3 backend

This branch extends the Phase 2 React project's local Node API. Use Node 22 or later. Before the first API start, set MDMS_SEED_PASSWORD to a private local value of at least eight characters. Install with `npm ci`, run the API with `npm run server`, and open http://127.0.0.1:3000/swagger/. Run the existing React app in another terminal with `npm run dev`. Use `npm test` for the backend tests. The OpenAPI document is available at `/openapi.json`. The frontend uses the Vite `/api` proxy.

## Demo in Swagger

1. Execute `POST /auth/login` with a demo account from the Phase 2 table below. Copy the returned token into **Authorize**. Switch tokens when changing roles.
2. As Enterprise, use `GET /meters` and `GET /settings`, then submit `POST /readings` for an active meter. Send incremental kWh. The server calculates its new cumulative register. Read the bounded feed at `GET /live/readings`.
3. Use a reading above the zone's high threshold. The owner and zone administrator see the alert and the critical count increases. As the zone administrator, use `PATCH /alerts/{id}` with a status and a note. The dashboard stops counting the alert after resolution.
4. As Enterprise, generate a completed month in `POST /billing/generate`. Execute it again to see skipped meters. As the customer, use `GET /bills` and `GET /billDays?billId=...` to inspect the amounts.
5. Submit `POST /bills/{id}/pay`. On success, use the payment ID in `GET /payments/{id}/receipt` to download the PDF. A declined payment allows retry. Review `GET /payments`, `GET /notifications` and the Enterprise audit log. To force a demo outcome, set the gateway success rate before starting the server and sign in again after a restart.

## Jobs and storage

The first API start seeds a private working copy from the checked-in fixture. `npm run generate:data` rebuilds the source fixture. Use a fresh `MDMS_DB` path for an isolated demo. Run one API process per database file. The simulator and maintenance commands talk to that process over HTTP.

In PowerShell, set the demo credentials in the terminal running the commands:

```powershell
$env:MDMS_EMAIL = "enterprise@mdms.com"
$env:MDMS_PASSWORD = Read-Host "Local demo password" -MaskInput
npm run simulator
```

The simulator samples active meters every 10–30 seconds. Stop it with Ctrl+C. Use `npm run bill:generate -- 2026-11` for a completed month and `npm run retention` for manual cleanup. Retention applies the configured days to reading and audit history. Issued financial records are retained. Sessions expire after the configured inactivity period in minutes.

The API checks the Enterprise local date every minute. The first run in a calendar month bills the previous month, including on restart. Use the generation script for earlier missed months. The monthly bill closes at month end and is due on the following month's 12th. An unpaid bill acquires a single ₹25 fee after that day. A meter with no readings incurs the fixed charge and tax. Legacy paid bills keep their recorded totals. Generating a historical month upgrades the existing unpaid fixture row in place. Seeded paid bills have no gateway transaction or generated receipt.

| Consumption | Energy rate |
| --- | --- |
| First 100 kWh | ₹3.50/kWh |
| Next 100 kWh | ₹4.80/kWh |
| Above 200 kWh | ₹6.00/kWh |

Add ₹50 per meter per month and 5% tax on energy plus the fixed charge. Billing rounds the final total once. Daily charges are differences between cumulative billed totals, so the fixed charge is counted once and rounding reconciles. For 256 units the total is ₹1,276.80, or ₹1,301.80 overdue.

High/low thresholds apply to consumption per incoming reading. Frequency is the maximum gap in hours, inactivity is measured in days. The dashboard exposes critical counts by zone for map integration. Email and SMS notifications are simulated in the messages collection according to channel preferences. Receipts use INR. Display locale settings are returned to the client.

| File | Responsibility |
| --- | --- |
| `scripts/server.mjs` | Existing API entry, authentication, sessions, collection access and audit integration |
| `scripts/phase3/billing.mjs` | Tariff, local billing periods and daily costing |
| `scripts/phase3/engine.mjs` | Bills, readings, alerts, notifications, retention and audit |
| `scripts/phase3/routes.mjs` | Authorized API operations, mock payments, receipts, summaries and scheduler |
| `scripts/phase3/openapi.mjs` | Swagger UI and OpenAPI specification |
| `scripts/phase3/cli.mjs` | Simulator, generation and retention commands |
| `tests/billing.test.mjs` | Tariff boundary and daily reconciliation tests |
| `tests/api.test.mjs` | Isolated HTTP integration tests, including restart and concurrent payments |

This delivery covers the backend. New React payment screens, polling hooks, dashboard/map wiring, component tests and frontend deployment are separate frontend work. The Phase 2 training mailbox and local JSON storage are intended for a local demo.

## Earlier project notes

# MDMS Phase 1 — Meter Data Management System

React + TypeScript + Vite frontend with JSON Server demo backend. This starter implements Phase 1 navigation and read-only data views for End-user, Zone Admin and Enterprise roles.

## Requirements
- Node.js 20 LTS or newer (includes npm)
- VS Code (recommended)
- Git (optional, for team collaboration)

## Install
1. Extract `MDMS-Phase1.zip`.
2. Open the extracted `MDMS-Phase1` folder in VS Code.
3. Open Terminal → New Terminal.
4. Check versions:
   ```bash
   node -v
   npm -v
   ```
5. Install dependencies:
   ```bash
   npm install
   ```
6. Generate demo database:
   ```bash
   npm run generate:data
   ```
7. Start frontend and JSON Server together:
   ```bash
   npm run dev:all
   ```
8. Open the URL shown by Vite, normally `http://localhost:5173`.

JSON Server runs at `http://localhost:3000`. You can test `http://localhost:3000/zones`, `/users`, `/meters`, `/bills`, `/alerts`.

## Run in two terminals (alternative)
Terminal 1:
```bash
npm run server
```
Terminal 2:
```bash
npm run dev
```

## Demo role links
Open `/login` and choose End-user, Zone admin or Enterprise. Login validation is intentionally a demo only. No real authentication, password storage, payment, email or data mutation is implemented.

## Build and checks
```bash
npm run build
npm run lint
```
`npm run build` creates the production build in `dist/`. `npm run preview` previews it.

## Data generation
`npm run generate:data` overwrites `db.json` with consistent sample data:
- 4 zones, 4 zone admins and 48 customers
- customer meters (some customers have more than one)
- 12 monthly bills for each of the 48 customers (576 bills total)
- daily bill-day readings for the first customer in each zone and hourly/day/week/month/year chart data
- hourly/day/week/month/year chart data
- 24 alerts, 18 notifications, 36 audit log entries
- zone and enterprise settings

The generator creates 12-month bill histories for all 48 customers. Daily readings are generated for one representative customer per zone, and hourly chart data is available for the representative customers.

## Important Phase 1 scope
- Data views are read-only (GET requests only).
- Form screens validate/demo only and do not persist changes.
- No real login/password verification, email sending, payment processing, maps, exports or live alerts.
- Role switching is temporary for demonstration; it is not security.

## Git workflow
Do not commit directly to `main`. Create a feature branch, commit your work, push it and open a Pull Request for teammate review.

## Phase 2 on the team application

Run `npm ci` and `npm run dev:all`, then open the Vite URL. The team fixture in `db.json` is the source for the first launch. The API saves subsequent changes in `.mdms/runtime.json`. Set `MDMS_DB` to a fresh file path to run a separate demo. Regenerating the original sample fixture does not reset an existing runtime database.

| Role | Demo account |
| --- | --- |
| Enterprise | enterprise@mdms.com |
| Mangalore zone administrator | admin.mangalore@mdms.com |
| Customer | rahul.kumar.1@example.com |

Seeded accounts use the local password you set in MDMS_SEED_PASSWORD before the first API start. New accounts receive an individually generated password. The local training mailbox at `/dev/mailbox` implements the brief's email-preview option and contains demo credentials and single-use reset links. Use fictional data on your local machine. Restarting the API ends existing sessions.

The Enterprise map needs a Google Maps JavaScript API browser key. Copy `.env.example` to `.env`, set `VITE_GOOGLE_MAPS_KEY`, restrict it to your demo origin and restart Vite. Run `npm run build` and `npm run lint` to check changes.

### Send registration mail

For SMTP delivery, set these environment variables in the terminal that starts the API. Supply the credentials privately on the machine running the server.

- `MDMS_SMTP_URL` � SMTP connection URL supplied by your mail provider.
- `MDMS_MAIL_FROM` � sender address authorized by your provider.
- `MDMS_APP_URL` � frontend origin reachable by the recipient (defaults to http://127.0.0.1:5173).

Open **User Management** as a zone admin and add a customer. The confirmation appears in `/dev/mailbox` and is also submitted to SMTP when configured. Open Accept or Reject, then confirm the decision. The mailbox contains working credentials and links and is intended for local training.
