# Thesis diagrams

Mermaid sources (`.mmd`) with SVG and PNG renderings. Every collection, field, index, route, event and status
name in them exists in the code at the time of writing; the files each name their sources in a comment at
the top.

| Diagram | Source | Shows |
|---|---|---|
| Data model | `data-model.mmd` | The 10 MongoDB collections, the sub-documents embedded in RFQ, Bid, Order and VendorApplication, references, unique / compound / partial / TTL indexes and the append-only guards |
| Live auction sequence | `auction-sequence.mmd` | RFQ launch with the PERA event lock, `rfq:join`, `bid:place` inside the per-RFQ mutex, eligibility and lead-time checks, the Bid upsert, soft-close, scoring and the CV diagnostic, `auction:leaderboard` to the buyer and admins only, `auction:rank` to each vendor, `auction:activity` to the room, the scheduler close and the award |
| Escrow, O2O and dispute sequence | `escrow-o2o-dispute-sequence.mmd` | Payment and `ESCROW_DEPOSIT`, the 30 % `ADVANCE_RELEASE`, the AES-256-GCM PIN and QR, verification with the 423 frozen / 429 locked / wrong / correct branches, regeneration, buyer approval, the EWMA rating with the 30-day pair rule, the dispute freeze and the four resolutions |
| Deployment | `deployment.mmd` | Vercel, Render (helmet, CORS allowlist, 600 requests per minute, Socket.IO, schedulers), MongoDB Atlas, the private Cloudflare R2 bucket with 60-second presigned links, the GitHub Actions checks, the automatic deploys from GitHub (Render `autoDeploy`, Vercel Git integration) and the free-tier cold start |

Indexes in the data model, as declared in `backend/models/*.js`:

- **Unique:**
  - `users.email`, `rfqs.rfqCode`, `orders.orderCode`, `orders.rfqId`;
  - `bids (rfqId, vendorId)`;
  - `authtickets.tokenHash`, `storeduploads.filename`.
- **Partial unique:**
  - `users.oauth.facebook.id` (only when it is a string);
  - `vendorapplications.userId` while the status is DRAFT, PENDING_APPROVAL or CHANGES_REQUESTED (`one_open_application_per_user`).
- **TTL:** `authtickets.expiresAt` (`expireAfterSeconds: 0`).
- **Compound:**
  - `rfqs (status, expiresAt)`, `rfqs (designSpecs.printType, designSpecs.totalQuantity, status)`;
  - `bids (rfqId, rank)`;
  - `users (role, isVerified, capabilities, maxCapacity)`;
  - `messages (orderId, createdAt)`, `messages (flagged, createdAt)`;
  - `posts (status, createdAt, _id)`, `posts (status, postType, createdAt, _id)`, `posts (vendorId, status, postType, createdAt, _id)`;
  - `vendorapplications (status, submittedAt)`.

Append-only and immutability guards:

- **`Order.escrowLedger`:** a pre-save check plus `updateOne` / `updateMany` / `findOneAndUpdate` and `replaceOne` / `findOneAndReplace` hooks. Only appending is allowed.
- **`KybAccessLog`:** `updateOne`, `updateMany`, `findOneAndUpdate`, `deleteOne`, `deleteMany` and `findOneAndDelete` are rejected.
- **`RFQ` design specification:** locked once bidding opens (pre-save and query hooks).
- **`Post` content:** can only change through `save()`, which runs the contact filter.

To re-render after editing a source (Mermaid CLI, with a Chromium installed):

```bash
npx -p @mermaid-js/mermaid-cli mmdc -i data-model.mmd -o data-model.svg -b white
npx -p @mermaid-js/mermaid-cli mmdc -i data-model.mmd -o data-model.png -b white -s 2
```
