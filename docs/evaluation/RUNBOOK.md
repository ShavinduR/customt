# Evaluation runbook

Step-by-step set-up for the user-study sessions and the technical tests. Everything here runs against
the **staging** deployment described in [`STAGING.md`](STAGING.md), never against production.

All commands run from `backend/` on a facilitator laptop with Node.js 22 and the backend's dev
dependencies installed (`npm ci`; the scripts use `socket.io-client`, which is a dev dependency).

## 0. Environment for the scripts

Put these in your shell (or a local `.env.staging` you `source`; never commit it):

```bash
export MONGO_URI='mongodb+srv://…/customt_staging?retryWrites=true&w=majority'   # staging database
export PRODUCTION_MONGO_URI='mongodb+srv://…/customt?retryWrites=true&w=majority' # so scripts can recognise production
export API_URL='https://<staging-api>.onrender.com'                               # staging API
export JWT_SECRET='<the staging JWT_SECRET>'       # needed by the config loader; must match staging for --sign-tokens
export EXPERIMENT_VENDOR_PASSWORD='<8-64 chars, letters and digits>'
export LOAD_TEST_PASSWORD='<8-64 chars, letters and digits>'
```

Safety: `seedExperimentVendors`, `seedBids` and `loadTest` write data. They stop with
`[safety] Refusing to write data` when `NODE_ENV=production`, when `MONGO_URI` equals `PRODUCTION_MONGO_URI`,
when `API_URL` is the production API, or when `PRODUCTION_MONGO_URI` is unset and the database name does not
contain `staging`, `experiment`, `eval`, `test` or `e2e`. `--i-know-this-is-staging` skips these checks; use it
only when you are certain. `reconcileLedger` only reads.

## 1. Before the first session (once)

1. Deploy staging as in `STAGING.md`, with `AUCTION_DURATION_MINUTES` set for the session length
   (e.g. `10`) and the soft-close settings left at their defaults unless the protocol says otherwise.
2. Edit `scripts/experiment/vendors.json` (three vendors, their fixed trust scores) and
   `scripts/experiment/quotes.json` (price and lead time per vendor per scenario, and the bid offsets).
   **The values in the repository are placeholders.** Commit the final values before the pilot so every
   session uses the same ones.
3. Create the experiment vendors:

   ```bash
   npm run seed:experiment-vendors
   ```

   Each line must end with `prequalified`. The script is idempotent: running it again resets the three
   vendors' profiles, trust scores and passwords.
4. Create one buyer account per participant (or a few reusable ones) through the normal sign-up page on the
   staging frontend.

## 2. Technical tests (NFR-01, before the sessions)

```bash
npm run load:test -- --vendors 5
npm run load:test -- --vendors 10
npm run load:test -- --vendors 20
```

- The script first waits for `GET /api/health` (free-tier cold start), creates or resets the load-test
  vendors `load-vendor-01..20@customt.test` and `load-buyer@customt.test`, launches one RFQ, places 10 bids
  per vendor over Socket.IO at random intervals (`--bids`, `--min-gap`, `--max-gap` in ms), polls
  `GET /api/rfqs/:id` as the buyer, then cancels the RFQ.
- Thresholds: p95 propagation ≤ 800 ms (5), ≤ 1,000 ms (10), ≤ 1,500 ms (20); REST p95 ≤ 1,000 ms; error rate
  < 1 %; 0 lost events; 0 `auction:leaderboard` events received by vendor sockets.
- The last line is `PASS …` or `FAIL …`; the full result is saved as `scripts/results/load-<N>-<time>.json`.
- Logins use `POST /api/auth/login`, which is rate-limited (50 per 15 minutes per IP). For repeated runs, add
  `--sign-tokens` (tokens are then signed locally with `JWT_SECRET`, which must be the staging secret).
- Finally check the escrow ledger:

  ```bash
  npm run reconcile:ledger
  ```

  It prints `RECONCILED: no discrepancies.` or lists every problem and exits with code 1.

## 3. Each session

1. **Warm up** the staging API a few minutes before the participant arrives: open the staging frontend, or
   `curl -s "$API_URL/api/health"`. The first request after the service sleeps can take about a minute.
2. Sign the participant in with their buyer account on the staging frontend.
3. The participant designs the garment in the studio and launches the RFQ (scenario S1 or S2 according to
   the counterbalancing sheet). Note the RFQ code shown after launch (e.g. `RFQ-261210-K7Q2ZP`).
4. Start the standardised bids **as soon as the RFQ is launched** (the offsets count from the RFQ's
   creation time on the server):

   ```bash
   npm run seed:bids -- --rfq RFQ-261210-K7Q2ZP --scenario S1
   ```

   The script waits until the RFQ is open and visible to all three vendors, checks every quote against the
   minimum lead time for that RFQ (and stops before bidding if one is too short), then places the bids at
   30, 60 and 90 s (override with `--offsets 30,60,90`). Each bid is logged with its planned and actual
   times, rank and whether it triggered the soft-close; the log is saved as
   `scripts/results/seed-bids-<RFQ>-<time>.json`.
5. The participant compares the bids and selects one; payment uses the demo test card shown in the payment
   dialog (simulated escrow).

## 4. Reset between participants

- Nothing needs deleting: each participant launches a new RFQ, and the vendors and their trust scores are
  reset by running `npm run seed:experiment-vendors` again (do this before every session, so ratings given
  in a previous session do not change the next participant's ranking).
- If a session is abandoned with its RFQ still open, cancel it from the participant's auction page, so the
  vendors do not keep receiving it.
- After the last session of the day, run `npm run reconcile:ledger` and keep its output with the session
  notes.

## 5. Report figures

From the repository root (after `git fetch`):

```bash
bash repoMetrics.sh
```

It prints commits (total and by author), merged pull requests, and tests per file (unit tests are counted by
running them; the E2E file is counted from its source because it needs MongoDB).

## Where these steps are checked

The CI job `Backend · unit + end-to-end (MongoDB 7)` runs a short version of this runbook on every push:
it checks that the safety guard refuses `NODE_ENV=production`, starts the API against a fresh
`customt_staging_ci` database, seeds the experiment vendors, runs a 5-vendor load test with 4 bids each,
launches a 50-piece RFQ, places the standardised S1 bids at 2, 4 and 6 s, and reconciles the ledger.
