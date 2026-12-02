# CustomT

**A Centralized E-commerce Marketplace and Reverse Auction Platform for Custom Apparel Procurement**
BICT Honours final-year research project · MERN stack (MongoDB Atlas, Express, React, Node.js) + Socket.IO

Buyers design custom T-shirts visually. The design becomes a locked technical RFQ, and a 24-hour real-time reverse auction opens to **prequalified** SME printers. Bids are ranked by a multi-attribute score, and payment flows through a split **escrow** that releases the final 70% only after an **Online-to-Offline (O2O)** physical inspection.

```
customt/
├── backend/        Express REST API, Socket.IO auction engine, Mongoose models  → backend/README.md
├── frontend/       React (Vite) + Tailwind web app for buyers, vendors, admins  → frontend/README.md
├── docs/           system report, security audits, evaluation runbook, thesis artefacts (diagrams, SRS, scope)
├── repoMetrics.sh  commits, merged PRs and tests per file, for the report
├── render.yaml     Render blueprint for the API
└── DEPLOYMENT.md   Atlas + Render + Vercel/Netlify deployment guide
```

## Research mechanisms implemented

| Mechanism | Where it lives |
|---|---|
| **PERA prequalification**: qualification lock (verified + valid license), participant lock (capability + capacity), event lock (≥1 eligible vendor before launch) | `backend/models/User.js`, `services/auctionService.js`; admin verification UI; vendor lock screen |
| **CPAPO mitigation**: specs locked once bidding opens | RFQ save + query hooks return 423; UI shows "Specs locked" |
| **Multi-attribute scoring**: `(minPrice/price)·0.5 + (trust/maxTrust)·0.3 + (minLead/lead)·0.2` | `services/scoringEngine.js` (unit-tested) |
| **Rank-based partial visibility**: buyer/admin see the leaderboard (comparison view with every bid); vendors see only "Rank #n of m" | Socket rooms + `buildLeaderboard` / `buildVendorBidView`; `components/auction/HybridLeaderboard.jsx` |
| **Soft-close**: a bid in the last 2 minutes adds 5 minutes (staging may override with `SOFT_CLOSE_WINDOW_MS` / `SOFT_CLOSE_EXTENSION_MS`) | `auctionService.placeBid` / `softCloseExtension` |
| **Price-signal diagnostic**: CV > 0.35 with ≥3 bids flags spec ambiguity | `computePriceDiagnostic`; buyer, admin and analytics UI |
| **Split escrow**: 30% on production start, 70% on O2O; append-only ledger (schema guard) | `services/orderService.js`, `models/Order.js`, `utils/ledgerCheck.js` |
| **O2O verification**: 6-digit PIN + QR, 5 attempts, buyer-only visibility | Buyer O2O panel; vendor PIN entry + camera QR scan |
| **Trust EWMA**: `0.7·old + 0.3·rating` | `orderService.rateVendor` |
| **E-commerce politeness CRM**: tone screening, softened vendor messages, templated acknowledgements and resolutions | `utils/politenessTemplates.js`; dispute UI |
| **Market intelligence**: GMV, savings vs highest bid, unit price by method, dispute rate, ambiguity watchlist | `GET /api/admin/analytics`; Admin → Analytics |

## Quick start

```bash
cd backend && cp .env.example .env    # set MONGO_URI + JWT_SECRET
npm install && npm run seed && npm run dev
```
```bash
cd frontend && cp .env.example .env && npm install && npm run dev
```

Open <http://localhost:5173>. Demo logins (after `npm run seed`):

| Role | Email | Password |
|---|---|---|
| Admin | admin@customt.lk | Admin@12345 |
| Buyer | buyer@customt.lk | Demo@12345 |
| Vendor (verified) | vendor1@customt.lk · vendor2@… · vendor3@… | Demo@12345 |
| Vendor (pending, shows the PERA lock) | vendor4@customt.lk | Demo@12345 |

Use separate browser profiles (or one incognito window per role) to watch the real-time flow between buyer, vendor and admin.

## Viva demo script (~10 minutes)

1. **PERA:** log in as `vendor4`. *Live RFQs* is locked. As admin, open **Vendors → Review & verify** (checklist + license date). Vendor4's screen unlocks with no refresh.
2. **Module 1:** as the buyer, open **Design & Launch**. Switch to *Polo* and *Embroidery*. Add text in different fonts and an image on the front, a second image on the back and a number on a sleeve, then drag them into place. Click **View in 3D** and rotate the garment. Fill the size matrix; the MOQ, delivery days and eligible-vendor count update live. Launch, and note the CPAPO lock.
3. **Module 2:** vendors bid from the live feed; re-bid lower with the −2% button. The buyer's leaderboard re-ranks and flashes, while vendors see only their rank. Bid in the last 2 minutes to trigger the soft-close extension. Spread prices widely to trigger the variance warning.
4. **Module 3:** accept a bid, then pay with `4242 4242 4242 4242` (try `4000 0000 0000 0002` for a decline). The vendor advances production (30% released to the wallet), then marks it ready. The buyer reveals the PIN or QR, the vendor enters it, 70% is released, and the buyer rates the vendor (trust score before → after).
5. **Disputes:** on another order, raise a dispute with heated wording. The vendor sees a softened message; the admin sees the verbatim statement, a tone flag and a split-settlement slider.
6. **Analytics:** open **Admin → Analytics**: savings vs highest bid, unit price by print method, and the ambiguity watchlist. Export the CSV.

Set `AUCTION_DURATION_MINUTES=5` in `backend/.env` so auctions close during the demo.

## Testing

Current totals: **70 unit tests** in 12 files, **30 end-to-end tests** and **1 browser smoke test**
(refresh the figures with `bash repoMetrics.sh`).

```bash
cd backend && npm test
```

Unit tests (no database) cover the scoring formula, tie-breaks, the CV diagnostic, the EWMA and the RFQ calculator, design-layer validation, the contact filter, security helpers (PIN encryption, upload URLs, self-dealing), KYB document checks and state machine, post validation, the buyer comparison leaderboard, escrow conservation (`utils/ledgerCheck.js`, including every dispute resolution), the append-only ledger guard, the soft-close settings and the evaluation-script helpers.

```bash
cd backend && E2E_MONGO_URI=mongodb://localhost:27017/customt_e2e npm run test:e2e
```

The **end-to-end test** (`backend/tests/e2e/fullFlow.e2e.js`) boots the real API and Socket.IO server against MongoDB and walks the whole lifecycle with a buyer, four vendors and an admin:
- PERA qualification, event and participant locks; the CPAPO spec lock
- live socket bidding with the exact scoring formula, and checks that vendors never receive a competitor's price, identity, score or the buyer's PIN
- re-bid rules, the price-variance flag and soft-close extension
- award, declined and approved payments, the 30% / 70% escrow milestones, wrong and correct O2O PINs, and the trust EWMA
- a hostile dispute (softened for the vendor) settled 60/40 by the admin, auction expiry, and the analytics totals
- the O2O PIN lockout (429 after 5 wrong PINs, regenerate), the 30-day pair rating rule, rank-only privacy over many socket bids
- chat filtering, password reset, the Global Feed, KYB onboarding, Facebook Login and upload persistence
- at the end of the run: every order's escrow ledger balances and every wallet equals the ledger

It **empties every collection** in the target database first, so it refuses any database whose name doesn't contain `test` or `e2e`.

A **browser smoke test** (`frontend/tests/ui/smoke.spec.js`, Playwright) signs in as the demo buyer, designs a garment in the studio and checks the RFQ preview against the real API (`npm run test:ui` in `frontend/`, with the API and `vite preview` running).

**CI** (`.github/workflows/ci.yml`) on every push and pull request:
- **Backend:** unit tests, the end-to-end test against a MongoDB 7 service container, and the evaluation scripts against a local server (seed vendors, 5-vendor load test, standardised bids, ledger reconciliation);
- **Frontend:** production build;
- **UI smoke:** the Playwright test in Chromium.

`.github/workflows/android.yml` builds the Android APK.

## Evaluation and thesis documents

- `docs/evaluation/STAGING.md`: staging deployment and experiment settings (never on production).
- `docs/evaluation/RUNBOOK.md`: session set-up, standardised bids, load test, ledger check, report figures.
- `docs/thesis/SRS.md`: requirements traced to modules and test titles.
- `docs/thesis/SCOPE_FREEZE.md`: what the evaluation covers, and the freeze rule after tag `v1.0-eval`.
- `docs/thesis/diagrams/`: data model, auction sequence, escrow/O2O/dispute sequence and deployment (Mermaid sources with SVG and PNG renderings).

## Deployment

See **[DEPLOYMENT.md](DEPLOYMENT.md)**: MongoDB Atlas, the API on Render (WebSockets), the frontend on Vercel/Netlify, the post-deploy smoke test and production notes.
