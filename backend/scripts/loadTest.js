/**
 * Real-time load test of one live auction on the STAGING deployment (NFR-01).
 *
 *   LOAD_TEST_PASSWORD=... API_URL=https://<staging-api> MONGO_URI=<staging db> \
 *   npm run load:test -- --vendors 5|10|20 [--bids 10] [--min-gap 500] [--max-gap 3000] [--sign-tokens]
 *
 * What it does
 *  1. Warm-up: waits for GET /api/health (so the free-tier cold start is not measured).
 *  2. Creates/resets N load-test vendors (all PERA locks pass) and one buyer in the staging database.
 *  3. The buyer launches one RFQ through the API; the buyer and the N vendors connect over Socket.IO
 *     and join the auction room (rfq:join).
 *  4. Each vendor places --bids bids (default 10) with bid:place at random intervals, always lowering its
 *     price, with a lead time at or above the platform minimum.
 *  5. During bidding, the buyer polls GET /api/rfqs/:id (REST latency).
 *  6. The buyer cancels the RFQ at the end, so no load-test auction stays open.
 *
 * Measured per bid (one client clock, so no clock skew):
 *  - rank latency: bid:place sent -> the bidder receives an auction:rank carrying this bid
 *    (matched on myBid.lastSubmittedAt from the acknowledgement);
 *  - leaderboard latency: bid:place sent -> the buyer receives an auction:leaderboard containing this bid.
 * Also: error rate (failed acks), lost events (acked bids with no rank or leaderboard event within
 * 10 s), duplicate events (the same leaderboard state delivered twice, or the same bid's rank event delivered
 * twice to its bidder while nothing else changed), and the number of auction:leaderboard events received by
 * vendor sockets (must be 0: rank-only privacy).
 *
 * Pass thresholds: p95 propagation <= 800 ms (5 vendors), <= 1,000 ms (10), <= 1,500 ms (20);
 * REST p95 <= 1,000 ms; error rate < 1 %; 0 vendor leaderboard events.
 * Writes scripts/results/load-<N>-<timestamp>.json and prints PASS or FAIL.
 * Refuses to run against production (see scripts/lib/evalCommon.js).
 */
const path = require('path');
const { assertRequiredEnv } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { AUCTION, ROLES } = require('../config/constants');
const { calculateExpectedDeliveryDays } = require('../utils/rfqCalculator');
const { parseArgs, assertSafeTarget, apiUrl, api, warmUp, login, connectSocket, emitAck, stats, writeResult, upsertPrequalifiedVendor } = require('./lib/evalCommon');

const THRESHOLDS = { propagationP95Ms: { 5: 800, 10: 1000, 20: 1500 }, restP95Ms: 1000, maxErrorRate: 0.01, vendorLeaderboardEvents: 0 };
const EVENT_TIMEOUT_MS = 10000;
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const pad = (n) => String(n).padStart(2, '0');

const RFQ_SPECS = {
  garmentType: 'Crew Neck',
  fabric: '100% Cotton',
  gsm: 180,
  color: '#1E3A8A',
  printType: 'Screen Printing',
  textLayers: [{ id: 'load-text', side: 'front', text: 'LOAD TEST', font: 'Montserrat', size: 28, color: '#FFFFFF', x: 50, y: 30, rotation: 0 }],
  imageLayers: [],
  sizeBreakdown: { S: 20, M: 30, L: 30, XL: 15, XXL: 5 }, // 100 pieces
};

/** Load-test accounts: vendors load-vendor-01..N and one buyer, all with the same password. */
async function prepareAccounts(n, password) {
  const { User } = require('../models');
  const vendors = [];
  for (let i = 1; i <= n; i += 1) {
    const v = {
      email: `load-vendor-${pad(i)}@customt.test`,
      name: `Load Vendor ${pad(i)}`,
      companyName: `Load Test Printer ${pad(i)}`,
      phone: `+947000002${pad(i)}`,
      businessRegNo: `LOAD-${pad(i)}`,
      capabilities: ['Screen Printing', 'DTF'],
      maxCapacity: 500,
      trustScore: 3.5,
    };
    // eslint-disable-next-line no-await-in-loop
    const { issues } = await upsertPrequalifiedVendor(v, password);
    if (issues.length) throw new Error(`${v.email} is not prequalified: ${issues.join('; ')}`);
    vendors.push(v);
  }
  const buyerEmail = 'load-buyer@customt.test';
  let buyer = await User.findOne({ email: buyerEmail }).select('+passwordHash');
  if (!buyer) buyer = new User({ email: buyerEmail, name: 'Load Test Buyer', phone: '+94700000300', role: ROLES.BUYER });
  Object.assign(buyer, { role: ROLES.BUYER, isActive: true });
  await buyer.setPassword(password);
  await buyer.save();
  return { vendors, buyer: { email: buyerEmail, id: String(buyer._id) } };
}

async function tokensFor(emails, password, signLocally) {
  if (signLocally) {
    // Same signing code as the server (needs the staging JWT_SECRET); avoids the login rate limit on repeated runs.
    const { User } = require('../models');
    const { signToken } = require('../middleware/auth');
    const users = await User.find({ email: { $in: emails } });
    return emails.map((e) => signToken(users.find((u) => u.email === e)));
  }
  const out = [];
  for (const e of emails) {
    // eslint-disable-next-line no-await-in-loop
    out.push(await login(e, password));
  }
  return out;
}

async function main() {
  const args = parseArgs();
  const n = Number(args.vendors || 5);
  const bidsPerVendor = Number(args.bids || 10);
  const minGap = Number(args['min-gap'] || 500);
  const maxGap = Number(args['max-gap'] || 3000);
  if (![5, 10, 20].includes(n)) console.warn(`[load] --vendors ${n}: thresholds exist for 5, 10 and 20 only; the 20-vendor threshold is used.`);
  assertSafeTarget({ uses: ['db', 'api'] });
  assertRequiredEnv();
  const password = process.env.LOAD_TEST_PASSWORD || process.env.EXPERIMENT_VENDOR_PASSWORD;
  if (!password || !/^(?=.*[A-Za-z])(?=.*\d).{8,64}$/.test(password)) {
    console.error('Set LOAD_TEST_PASSWORD (8-64 characters, at least one letter and one number).');
    process.exit(1);
  }

  console.log(`[load] API ${apiUrl()}, ${n} vendors x ${bidsPerVendor} bids, gap ${minGap}-${maxGap} ms`);
  const warmUpMs = await warmUp();
  await connectDB(process.env.MONGO_URI);
  let accounts;
  let tokens;
  try {
    accounts = await prepareAccounts(n, password);
    tokens = await tokensFor([accounts.buyer.email, ...accounts.vendors.map((v) => v.email)], password, Boolean(args['sign-tokens']));
  } finally {
    await disconnectDB();
  }
  const [buyerToken, ...vendorTokens] = tokens;

  // RFQ + sockets
  const { data: created } = await api('POST', '/rfqs', { token: buyerToken, body: { title: `Load test ${n} vendors ${new Date().toISOString()}`, designSpecs: RFQ_SPECS } });
  const rfq = created.rfq;
  const minLead = Math.ceil(calculateExpectedDeliveryDays(rfq.designSpecs) * AUCTION.MIN_LEAD_TIME_RATIO);
  console.log(`[load] RFQ ${rfq.rfqCode} open until ${rfq.expiresAt}; minimum lead time ${minLead} days`);

  const now = () => performance.now();
  const buyerSocket = await connectSocket(buyerToken);
  const vendorSockets = await Promise.all(vendorTokens.map((t) => connectSocket(t)));
  const buyerBoards = []; // { at, payload }
  const rankEvents = vendorSockets.map(() => []); // per vendor: { at, payload }
  const vendorLeaderboardEvents = { count: 0 };
  buyerSocket.on('auction:leaderboard', (p) => p.rfqId === rfq._id && buyerBoards.push({ at: now(), payload: p }));
  vendorSockets.forEach((s, i) => {
    s.on('auction:rank', (p) => p.rfqId === rfq._id && rankEvents[i].push({ at: now(), payload: p }));
    s.on('auction:leaderboard', () => {
      vendorLeaderboardEvents.count += 1;
    });
  });
  for (const s of [buyerSocket, ...vendorSockets]) {
    // eslint-disable-next-line no-await-in-loop
    const joined = await emitAck(s, 'rfq:join', { rfqId: rfq._id });
    if (!joined?.ok) throw new Error(`rfq:join failed: ${joined?.error?.message}`);
  }

  // REST polling (buyer) while the vendors bid
  const restMs = [];
  const restErrors = [];
  let bidding = true;
  const restLoop = (async () => {
    while (bidding) {
      try {
        // eslint-disable-next-line no-await-in-loop
        restMs.push((await api('GET', `/rfqs/${rfq._id}`, { token: buyerToken })).ms);
      } catch (err) {
        restErrors.push(err.message);
      }
      // eslint-disable-next-line no-await-in-loop
      await sleep(500);
    }
  })();

  // Bidding
  const bids = []; // { vendor, seq, price, sentAt, ok, error, submittedAt }
  const startedAt = Date.now();
  await Promise.all(
    vendorSockets.map(async (socket, v) => {
      let price = 100000 + Math.round(Math.random() * 50000) + v; // distinct per vendor
      await sleep(Math.random() * maxGap);
      for (let seq = 1; seq <= bidsPerVendor; seq += 1) {
        price = Math.max(1000, Math.round(price * (1 - (0.005 + Math.random() * 0.015))));
        const leadTimeDays = minLead + (v % 5);
        const sentAt = now();
        // eslint-disable-next-line no-await-in-loop
        const ack = await emitAck(socket, 'bid:place', { rfqId: rfq._id, price, leadTimeDays });
        bids.push({ vendor: v, seq, price, sentAt, ackMs: now() - sentAt, ok: Boolean(ack?.ok), error: ack?.ok ? null : ack?.error?.message, submittedAt: ack?.result?.myBid?.lastSubmittedAt || null });
        // eslint-disable-next-line no-await-in-loop
        await sleep(minGap + Math.random() * (maxGap - minGap));
      }
    })
  );
  await sleep(EVENT_TIMEOUT_MS / 2); // let the last events arrive
  bidding = false;
  await restLoop;
  const durationSec = (Date.now() - startedAt) / 1000;

  // Match events to bids
  const rankMs = [];
  const boardMs = [];
  let lostRank = 0;
  let lostBoard = 0;
  const vendorIds = await Promise.all(vendorTokens.map(async (t) => (await api('GET', '/auth/me', { token: t })).data.user._id));
  for (const b of bids.filter((x) => x.ok)) {
    const rank = rankEvents[b.vendor].find((e) => e.payload.myBid?.lastSubmittedAt === b.submittedAt && e.at >= b.sentAt);
    if (rank && rank.at - b.sentAt <= EVENT_TIMEOUT_MS) rankMs.push(rank.at - b.sentAt);
    else lostRank += 1;
    const board = buyerBoards.find((e) => e.at >= b.sentAt && e.payload.leaderboard.some((row) => row.vendorId === vendorIds[b.vendor] && row.lastSubmittedAt === b.submittedAt));
    if (board && board.at - b.sentAt <= EVENT_TIMEOUT_MS) boardMs.push(board.at - b.sentAt);
    else lostBoard += 1;
  }
  const boardSignatures = buyerBoards.map((e) => JSON.stringify(e.payload.leaderboard.map((r) => [r.bidId, r.lastSubmittedAt, r.rank])));
  const duplicateBoards = boardSignatures.length - new Set(boardSignatures).size;
  // A bidder receives auction:rank after every bid in the room, so repeats of its own bid are normal; a
  // duplicate is the same rank payload (same bid, rank and bid count) delivered twice in a row.
  let duplicateRanks = 0;
  rankEvents.forEach((events) => {
    events.forEach((e, i) => {
      const prev = events[i - 1];
      if (prev && prev.payload.myBid?.lastSubmittedAt === e.payload.myBid?.lastSubmittedAt && prev.payload.rank === e.payload.rank && prev.payload.totalBids === e.payload.totalBids) duplicateRanks += 1;
    });
  });

  // Clean up: cancel the load-test RFQ and close the sockets.
  try {
    await api('POST', `/rfqs/${rfq._id}/cancel`, { token: buyerToken, body: { reason: 'Load test finished' } });
  } catch (err) {
    console.warn(`[load] could not cancel ${rfq.rfqCode}: ${err.message}`);
  }
  [buyerSocket, ...vendorSockets].forEach((s) => s.close());

  const failed = bids.filter((b) => !b.ok);
  const errorRate = bids.length ? failed.length / bids.length : 1;
  const propagation = stats([...rankMs, ...boardMs]);
  const rest = stats(restMs);
  const p95Limit = THRESHOLDS.propagationP95Ms[n] ?? THRESHOLDS.propagationP95Ms[20];
  const checks = {
    propagationP95: { value: propagation.p95, limit: p95Limit, pass: propagation.p95 !== null && propagation.p95 <= p95Limit },
    restP95: { value: rest.p95, limit: THRESHOLDS.restP95Ms, pass: rest.p95 !== null && rest.p95 <= THRESHOLDS.restP95Ms },
    errorRate: { value: Math.round(errorRate * 10000) / 100, limitPct: THRESHOLDS.maxErrorRate * 100, pass: errorRate < THRESHOLDS.maxErrorRate },
    vendorLeaderboardEvents: { value: vendorLeaderboardEvents.count, limit: 0, pass: vendorLeaderboardEvents.count === 0 },
    lostEvents: { value: lostRank + lostBoard, pass: lostRank + lostBoard === 0 },
  };
  const pass = Object.values(checks).every((c) => c.pass);
  const result = {
    api: apiUrl(),
    rfq: { id: rfq._id, code: rfq.rfqCode },
    vendors: n,
    bidsPerVendor,
    gapMs: [minGap, maxGap],
    warmUpMs,
    durationSec,
    bids: { sent: bids.length, failed: failed.length, errors: [...new Set(failed.map((b) => b.error))] },
    latencyMs: { rank: stats(rankMs), leaderboard: stats(boardMs), propagation, ack: stats(bids.map((b) => b.ackMs)), restGetRfq: rest },
    restErrors: restErrors.length,
    events: { buyerLeaderboards: buyerBoards.length, lostRank, lostLeaderboard: lostBoard, duplicateLeaderboards: duplicateBoards, duplicateRanks, vendorLeaderboardEvents: vendorLeaderboardEvents.count },
    thresholds: THRESHOLDS,
    checks,
    pass,
  };
  const file = writeResult(`load-${n}`, result);
  console.log(JSON.stringify(result.latencyMs, null, 2));
  console.log(`[load] events: ${JSON.stringify(result.events)}`);
  console.log(`[load] saved ${path.relative(process.cwd(), file)}`);
  console.log(
    `${pass ? 'PASS' : 'FAIL'}  N=${n}  propagation p95 ${propagation.p95} ms (<= ${p95Limit})  REST p95 ${rest.p95} ms (<= ${THRESHOLDS.restP95Ms})  ` +
      `errors ${checks.errorRate.value}% (< 1%)  lost ${lostRank + lostBoard}  vendor leaderboard events ${vendorLeaderboardEvents.count} (= 0)`
  );
  process.exitCode = pass ? 0 : 1;
}

main()
  // Exit explicitly: keep-alive HTTP connections must not keep the process running.
  .then(() => process.exit(process.exitCode || 0))
  .catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
