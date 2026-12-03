# Staging configuration for the evaluation

The user study and the technical tests run against a **separate staging deployment**, never against the
production Render service or the production MongoDB database. Staging uses the same code as `main`; only
the environment variables below differ.

## Why a separate staging service

- A session needs auctions that close within minutes, not 24 hours. Shortening them on production would
  change what real users see.
- The seed and load-test scripts write data (vendors, RFQs, bids). They must never write to production.
- Results must come from a known, clean database that can be reset between participants.

## Experiment settings

| Variable | Default (production) | Typical staging value | What it changes |
|---|---|---|---|
| `AUCTION_DURATION_MINUTES` | `1440` (24 hours) | `10` | Length of a new auction. Read in `backend/config/env.js`. |
| `SOFT_CLOSE_WINDOW_MS` | `120000` (2 minutes) | `120000` | A bid placed this close to the end extends the auction. |
| `SOFT_CLOSE_EXTENSION_MS` | `300000` (5 minutes) | `300000` | How far the close moves when the soft-close triggers. |
| `AUCTION_SCHEDULER_INTERVAL_MS` | `10000` | `5000` | How often expired auctions are closed. |
| `MOCK_GATEWAY_LATENCY_MS` | `800` | `800` | Simulated payment gateway delay. |
| `ALLOW_BID_PRICE_INCREASE` | `false` | `false` (do not change) | Re-bids may only keep or lower the price. |
| `AUTH_RATE_LIMIT_IP` | `300` | `600` | Sign-in, sign-up and password-reset requests per IP per window. In a lab every participant shares one public IP. |
| `AUTH_RATE_LIMIT_ACCOUNT` | `10` | `10` | Failed sign-in (or password-change) attempts per account per window. Successful sign-ins do not count. |
| `AUTH_RATE_LIMIT_WINDOW_MIN` | `15` | `15` | Length of the auth rate-limit window in minutes. |
| `API_RATE_LIMIT_PER_MIN` | `600` | `3000` | All `/api` requests per IP per minute (shared by everyone behind the lab's IP). |
| `JWT_EXPIRES_IN` | `24h` | `24h` | Session length. Sessions also end on the server when the user signs out. |

Notes:

- `SOFT_CLOSE_WINDOW_MS` and `SOFT_CLOSE_EXTENSION_MS` must be whole numbers of milliseconds greater than
  zero. An extension longer than the window is allowed. With an invalid value the server prints
  `[config] SOFT_CLOSE_… must be a positive whole number of milliseconds` and refuses to start. When the
  variables are unset, the research defaults in `backend/config/constants.js` apply (2 and 5 minutes);
  this is covered by `backend/tests/softCloseConfig.test.js`.
- The values are also published to the browser through `GET /api/meta/catalog` (`auction.softCloseWindowMs`,
  `auction.softCloseExtensionMs`), so the countdown, the bid dialog and the buyer's auction page show the
  configured times.
- The scoring weights (0.5 / 0.3 / 0.2), the CV threshold (0.35 with at least 3 bids), the MOQ (20), the
  30 % / 70 % escrow split, the 6-digit PIN with 5 attempts and the EWMA trust rule (0.7 / 0.3, default 3.5,
  30-day pair rule) are **not** configurable. They are research-defining constants in
  `backend/config/constants.js` and are the same on staging and production.

## Setting up the staging service

1. Create a separate MongoDB database for staging, e.g. `customt_staging` (a new database on the same
   Atlas cluster is enough). Never reuse the production database name.
2. Create a second Render web service from the same repository (branch `main`), named for example
   `customt-api-staging`.
3. Set its environment variables: copy the production ones, then change
   - `MONGO_URI` → the staging database,
   - `JWT_SECRET` → a different long random value (so production tokens do not work on staging),
   - `CLIENT_URL` / `APP_URL` → the staging frontend URL,
   - `PUBLIC_API_URL` → the staging API URL,
   - the experiment settings from the table above.
   Leave `FACEBOOK_*` and `KYB_S3_*` unset unless a session needs them.
4. Point a staging frontend at it: a Vercel preview deployment (or a second Vercel project) with
   `VITE_API_URL` set to the staging API URL.
5. Do **not** add `SOFT_CLOSE_*` or a shortened `AUCTION_DURATION_MINUTES` to the production service.

## Scripts that write data

The evaluation scripts in `backend/scripts/` (added with `RUNBOOK.md` in the evaluation-scripts PR) refuse to run when `NODE_ENV=production`
or when `MONGO_URI` equals `PRODUCTION_MONGO_URI`. Set `PRODUCTION_MONGO_URI` in the shell where you run
them, so the scripts can recognise production. Only pass `--i-know-this-is-staging` when you are certain
the target is staging.
