/**
 * Places the standardised experiment bids on one RFQ, as the three experiment vendors, at fixed times.
 *
 *   EXPERIMENT_VENDOR_PASSWORD=... API_URL=https://<staging-api> \
 *   npm run seed:bids -- --rfq RFQ-261210-ABC123 --scenario S1 [--offsets 30,60,90] [--wait 900]
 *
 * 1. Wakes the API (GET /api/health) and logs the vendors in through POST /api/auth/login.
 * 2. Waits until the RFQ (code or id) appears OPEN in each vendor's live feed (GET /api/vendor/rfqs),
 *    which also proves all three vendors pass the PERA locks for it.
 * 3. Checks every quote against the minimum lead time the server accepts for this RFQ
 *    (ceil(expected delivery days x MIN_LEAD_TIME_RATIO)); stops before bidding if one is too short.
 * 4. At createdAt + offset (server clock; default 30, 60 and 90 s) each vendor joins the auction room and
 *    places its bid over Socket.IO with bid:place, the same path as the vendor web app.
 * Every step is logged with timestamps and saved to scripts/results/seed-bids-<rfq>-<time>.json.
 * Refuses to run against the production API (see scripts/lib/evalCommon.js).
 */
const path = require('path');
const { AUCTION } = require('../config/constants');
const { calculateExpectedDeliveryDays } = require('../utils/rfqCalculator');
const { parseArgs, assertSafeTarget, apiUrl, api, warmUp, login, connectSocket, emitAck, readJson, writeResult } = require('./lib/evalCommon');

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const iso = (ms) => new Date(ms).toISOString();

async function main() {
  const args = parseArgs();
  assertSafeTarget({ uses: ['api'] });
  if (!args.rfq || !args.scenario) {
    console.error('Usage: npm run seed:bids -- --rfq <RFQ code or id> --scenario <S1|S2> [--offsets 30,60,90] [--wait 900]');
    process.exit(1);
  }
  const password = process.env.EXPERIMENT_VENDOR_PASSWORD;
  if (!password) {
    console.error('Set EXPERIMENT_VENDOR_PASSWORD (the password used by seedExperimentVendors).');
    process.exit(1);
  }
  const quotesFile = args.quotes || path.join(__dirname, 'experiment', 'quotes.json');
  const vendorsFile = args.vendors || path.join(__dirname, 'experiment', 'vendors.json');
  const quotes = readJson(quotesFile);
  const scenario = quotes.scenarios[args.scenario];
  if (!scenario) throw new Error(`Scenario "${args.scenario}" is not in ${quotesFile}`);
  const offsets = String(args.offsets || quotes.offsetsSec.join(',')).split(',').map(Number);
  const vendors = readJson(vendorsFile).vendors;
  const plan = quotes.order.map((key, i) => {
    const vendor = vendors.find((v) => v.key === key);
    if (!vendor) throw new Error(`Vendor "${key}" is not in ${vendorsFile}`);
    if (!scenario.quotes[key]) throw new Error(`Scenario ${args.scenario} has no quote for vendor ${key}`);
    if (!Number.isFinite(offsets[i])) throw new Error(`No offset for vendor ${key}`);
    return { key, email: vendor.email, companyName: vendor.companyName, offsetSec: offsets[i], ...scenario.quotes[key] };
  });

  const log = [];
  const note = (event, extra = {}) => {
    const entry = { at: new Date().toISOString(), event, ...extra };
    log.push(entry);
    console.log(`${entry.at}  ${event}${Object.keys(extra).length ? `  ${JSON.stringify(extra)}` : ''}`);
  };

  note('start', { api: apiUrl(), rfq: args.rfq, scenario: args.scenario, offsets });
  await warmUp();
  for (const p of plan) {
    // eslint-disable-next-line no-await-in-loop
    p.token = await login(p.email, password);
  }
  note('logged-in', { vendors: plan.map((p) => p.key) });

  // Wait for the RFQ to open (and to be visible to every vendor = all PERA locks pass).
  const deadline = Date.now() + Number(args.wait || 900) * 1000;
  const matches = (r) => r.rfqCode === args.rfq || r._id === args.rfq;
  let rfq = null;
  let skewMs = 0; // server clock - local clock (from the HTTP Date header, 1 s resolution)
  while (!rfq) {
    if (Date.now() > deadline) throw new Error(`RFQ ${args.rfq} did not open within ${args.wait || 900} s`);
    // eslint-disable-next-line no-await-in-loop
    const feeds = await Promise.all(plan.map((p) => api('GET', '/vendor/rfqs?limit=100', { token: p.token })));
    if (feeds[0].date) skewMs = Date.parse(feeds[0].date) - Date.now();
    const found = feeds.map((f) => f.data.items.find(matches));
    if (found.every((r) => r && r.status === 'OPEN')) rfq = found[0];
    else if (found.some(Boolean)) note('waiting', { visibleTo: plan.filter((_, i) => found[i]).map((p) => p.key) });
    // eslint-disable-next-line no-await-in-loop
    if (!rfq) await sleep(2000);
  }
  const minLead = Math.ceil(calculateExpectedDeliveryDays(rfq.designSpecs) * AUCTION.MIN_LEAD_TIME_RATIO);
  note('rfq-open', { rfqId: rfq._id, rfqCode: rfq.rfqCode, createdAt: rfq.createdAt, expiresAt: rfq.expiresAt, quantity: rfq.designSpecs.totalQuantity, minLeadTimeDays: minLead, clockSkewMs: skewMs });
  const tooShort = plan.filter((p) => p.leadTimeDays < minLead);
  if (tooShort.length) {
    throw new Error(`Lead time below the minimum of ${minLead} days for this RFQ: ${tooShort.map((p) => `${p.key}=${p.leadTimeDays}`).join(', ')}. Fix ${quotesFile}; no bids were placed.`);
  }

  const createdLocal = Date.parse(rfq.createdAt) - skewMs;
  const sockets = await Promise.all(plan.map((p) => connectSocket(p.token)));
  try {
    for (let i = 0; i < plan.length; i += 1) {
      const p = plan[i];
      const dueAt = createdLocal + p.offsetSec * 1000;
      // eslint-disable-next-line no-await-in-loop
      await sleep(dueAt - Date.now());
      // eslint-disable-next-line no-await-in-loop
      const joined = await emitAck(sockets[i], 'rfq:join', { rfqId: rfq._id });
      if (!joined?.ok) throw new Error(`${p.key} could not join the auction room: ${joined?.error?.message}`);
      const sentAt = Date.now();
      // eslint-disable-next-line no-await-in-loop
      const ack = await emitAck(sockets[i], 'bid:place', { rfqId: rfq._id, price: p.price, leadTimeDays: p.leadTimeDays, notes: p.notes || '' });
      const ackAt = Date.now();
      const entry = {
        vendor: p.key,
        company: p.companyName,
        plannedAt: iso(dueAt),
        sentAt: iso(sentAt),
        lateByMs: Math.max(0, sentAt - dueAt),
        ackMs: ackAt - sentAt,
        price: p.price,
        leadTimeDays: p.leadTimeDays,
      };
      if (ack?.ok) note('bid-placed', { ...entry, rank: ack.result.rank, totalBids: ack.result.totalBids, extended: ack.result.extended, serverSubmittedAt: ack.result.myBid?.lastSubmittedAt });
      else {
        note('bid-failed', { ...entry, error: ack?.error });
        process.exitCode = 1;
      }
    }
  } finally {
    sockets.forEach((s) => s.close());
  }
  const file = writeResult(`seed-bids-${rfq.rfqCode}`, { rfq: { id: rfq._id, code: rfq.rfqCode }, scenario: args.scenario, plan: plan.map(({ token, ...p }) => p), log });
  console.log(`Saved ${path.relative(process.cwd(), file)}`);
}

main()
  // Exit explicitly: keep-alive HTTP connections must not keep the process running.
  .then(() => process.exit(process.exitCode || 0))
  .catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
