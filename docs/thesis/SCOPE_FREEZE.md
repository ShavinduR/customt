# Scope freeze for the evaluation

This file fixes what the empirical evaluation covers, so reviewers judge evaluation readiness only against
the features listed as in scope. It follows the progress-report review, which asked for sharper scope
boundaries between implemented, evaluated and future work.

## In scope for the evaluation

These features are used in the user study and the technical tests, and are frozen at tag `v1.0-eval`.

| Feature | Where in the code | Automated checks |
|---|---|---|
| Design studio for **Polo** and **Crew Neck**: garment, fabric, GSM, print type, text and image layers, sizes | `frontend/src/pages/buyer/Configurator.jsx`, `frontend/src/components/studio/*` | UI smoke test; FR-02 in `SRS.md` |
| RFQ launch with specification lock (CPAPO) | `backend/services/auctionService.js`, `backend/models/RFQ.js` | FR-03 |
| PERA prequalification (qualification, participant and event locks) | `backend/models/User.js`, `backend/middleware/auth.js` | FR-04 |
| Live reverse auction over Socket.IO | `backend/sockets/index.js`, `backend/services/auctionService.js` | FR-05 |
| Multi-attribute scoring (0.5 / 0.3 / 0.2) and ranking | `backend/services/scoringEngine.js` | FR-06 |
| Rank-only vendor view | `backend/services/auctionService.js` (`buildVendorBidView`) | FR-07 |
| Buyer comparison view (all bids, Best Match / price / delivery / rating sorts, seller profile) | `frontend/src/components/auction/HybridLeaderboard.jsx`, `backend/services/vendorStats.js` | FR-07 |
| Soft-close (2-minute window, 5-minute extension by default) | `backend/services/auctionService.js` | FR-08 |
| Price-signal diagnostic (CV > 0.35, ≥ 3 bids) | `backend/services/scoringEngine.js` | FR-09 |
| Simulated escrow (30 % / 70 %) with append-only ledger | `backend/services/orderService.js`, `backend/models/Order.js` | FR-10, NFR-04 |
| O2O PIN and QR verification (6 digits, 5 attempts) | `backend/services/orderService.js`, `backend/utils/pinVault.js` | FR-11 |
| EWMA trust ratings (30-day pair rule) and disputes (four resolutions) | `backend/services/orderService.js` | FR-12 |
| Staging configuration for the experiment | `backend/config/env.js`, `docs/evaluation/STAGING.md`, `backend/scripts/*` | NFR-01 tooling; `softCloseConfig.test.js` |

## Implemented but not evaluated

These features work and stay in the product, but they are not part of the study or the technical tests.
Reviewers should not judge evaluation readiness against them.

- Other garments in the studio: V-Neck, Hoodie, Short Sleeve Shirt, Long Sleeve Shirt (V-Neck also has a
  photo mock-up).
- Inside label print side and trim pieces on the pattern sheet.
- Phase 5: vendor posts, Global Feed, micro-storefronts and Direct RFQs.
- Facebook Login.
- Buyer–vendor order chat with contact filtering. The contact filter itself is in scope through FR-07 and
  NFR-03.
- KYB vendor onboarding with private document storage. Experiment vendors are created with
  `seedExperimentVendors.js` instead.
- Production pack: spec sheet PDF and print files.

## Out of scope (future work)

- Photo mock-ups for the garments without one (Hoodie, Short Sleeve Shirt, Long Sleeve Shirt).
- A different print method per printed side. Today one `printType` applies to the whole design.
- Sinhala and Tamil user interface.
- Real payments: escrow is simulated with a mock card gateway and virtual wallets.
- Testing on Android devices. The Capacitor build is produced by CI but not tested on devices.
- Offline use of the PWA.

## Freeze rule

After the tag `v1.0-eval` is created, only these changes are merged into `main` until the evaluation ends:

1. fixes to the features listed under **In scope**;
2. staging-only configuration: environment settings, the scripts in `backend/scripts/` and the documents in
   `docs/evaluation/`.

Research-defining constants stay unchanged in every case:

- scoring weights 0.5 / 0.3 / 0.2, ratio normalisation and tie-breaks;
- the CV threshold of 0.35 with at least 3 bids;
- MOQ 20;
- the 30 % / 70 % escrow split;
- the 6-digit PIN with 5 attempts;
- EWMA 0.7 / 0.3 with default 3.5 and the 30-day pair rule;
- the 24-hour default auction and the 2-minute / 5-minute soft-close defaults.

Any other change waits until after the evaluation, or is recorded in the thesis as a deviation with its
reason and date.
