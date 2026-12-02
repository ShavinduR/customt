/**
 * Module 1 + Module 2: RFQ lifecycle and the real-time reverse auction engine.
 */
const { User, RFQ, Bid, Order } = require('../models');
const ApiError = require('../utils/ApiError');
const { config } = require('../config/env');
const { ROLES, RFQ_STATUS, BID_STATUS, AUCTION, VENDOR_STATUS } = require('../config/constants');
const { generateCode, roundMoney, idEquals, assertObjectId, formatDurationMs } = require('../utils/helpers');
const { buildDesignSpecs, calculateExpectedDeliveryDays } = require('../utils/rfqCalculator');
const { scoreBids, computePriceDiagnostic } = require('./scoringEngine');
const { auctionMutex } = require('../utils/keyedMutex');
const { maskContactInfo } = require('../utils/contactFilter');
const realtime = require('./realtime');
const { vendorOrderStats, EMPTY_VENDOR_STATS } = require('./vendorStats');

// Fields of a bidding vendor the RFQ owner (and admins) may see. Never contact details.
const VENDOR_PUBLIC_FIELDS = 'name companyName skillBadges trustScore ratingCount vendorStatus isVerified';

/** KYB-verified: approved through KYB (or grandfathered) and currently verified by an administrator. */
const isKybVerified = (vendor) => Boolean(vendor && vendor.vendorStatus === VENDOR_STATUS.APPROVED && vendor.isVerified === true);

// ───────────────────────────────────────────────────────────────────────────
// View builders (Rank-Based Partial Visibility)
// ───────────────────────────────────────────────────────────────────────────

/**
 * Full ranked leaderboard - buyer (owner) and admin only. EVERY bid on the RFQ is returned (no truncation).
 * Ranking is the multi-attribute score (scoringEngine.scoreBids), unchanged. `statsByVendor` adds each
 * vendor's order history (see vendorStats.js); without it the counts are zero.
 */
function buildLeaderboard(bids, statsByVendor = new Map()) {
  const scored = scoreBids(
    bids.map((b) => ({
      id: String(b._id),
      price: b.price,
      leadTimeDays: b.leadTimeDays,
      trustScore: b.trustScoreSnapshot,
      submittedAt: b.lastSubmittedAt,
    }))
  );
  const byId = new Map(bids.map((b) => [String(b._id), b]));
  return scored.map((s) => {
    const bid = byId.get(s.id);
    const vendor = bid.vendorId && bid.vendorId._id ? bid.vendorId : null;
    const vendorId = vendor ? String(vendor._id) : String(bid.vendorId);
    const companyName = bid.companyName || (vendor && vendor.companyName) || '';
    const stats = statsByVendor.get(vendorId) || EMPTY_VENDOR_STATS;
    return {
      bidId: s.id,
      rank: s.rank,
      score: s.score,
      scoreBreakdown: s.breakdown,
      vendorId,
      vendorName: bid.vendorName,
      companyName,
      businessName: companyName || bid.vendorName,
      kybVerified: isKybVerified(vendor),
      skillBadges: vendor ? vendor.skillBadges : [],
      // trustScore is the snapshot the score was computed with; currentTrustScore is the live value.
      trustScore: bid.trustScoreSnapshot,
      currentTrustScore: vendor ? vendor.trustScore : bid.trustScoreSnapshot,
      ratingCount: vendor ? vendor.ratingCount || 0 : 0,
      reviewCount: vendor ? vendor.ratingCount || 0 : 0,
      totalOrders: stats.totalOrders,
      completedOrders: stats.completedOrders,
      completionRate: stats.completionRate,
      price: bid.price,
      unitPrice: bid.unitPrice,
      leadTimeDays: bid.leadTimeDays,
      notes: bid.notes,
      status: bid.status,
      revisionCount: bid.revisionCount,
      submittedAt: bid.lastSubmittedAt,
      lastSubmittedAt: bid.lastSubmittedAt,
    };
  });
}

/** What a vendor is allowed to see: their own bid + rank. Never others' prices/identities. */
function buildVendorBidView(bid, totalBids) {
  if (!bid) return { myBid: null, rank: null, totalBids, rankLabel: null };
  return {
    myBid: {
      bidId: String(bid._id),
      price: bid.price,
      unitPrice: bid.unitPrice,
      leadTimeDays: bid.leadTimeDays,
      notes: bid.notes,
      status: bid.status,
      revisionCount: bid.revisionCount,
      revisions: (bid.revisions || []).map((r) => ({
        price: r.price,
        leadTimeDays: r.leadTimeDays,
        submittedAt: r.submittedAt,
      })),
      lastSubmittedAt: bid.lastSubmittedAt,
    },
    rank: bid.rank,
    totalBids,
    rankLabel: bid.rank ? `Your Rank: #${bid.rank} of ${totalBids}` : null,
  };
}

/** RFQ fields any eligible vendor may see (no buyer identity, no diagnostics). */
function publicRfqView(rfq) {
  return {
    _id: String(rfq._id),
    rfqCode: rfq.rfqCode,
    title: rfq.title,
    description: rfq.description,
    designSpecs: rfq.designSpecs,
    expectedDeliveryDays: rfq.expectedDeliveryDays,
    status: rfq.status,
    isLocked: rfq.isLocked,
    expiresAt: rfq.expiresAt,
    timeRemainingMs: rfq.timeRemainingMs,
    extensionCount: rfq.extensionCount,
    bidCount: rfq.bidCount,
    isDirect: Boolean(rfq.directVendorId),
    createdAt: rfq.createdAt,
  };
}

function ownerRfqView(rfq) {
  const obj = rfq.toJSON();
  obj.timeRemainingMs = rfq.timeRemainingMs;
  return obj;
}

async function loadBidsWithVendors(rfqId) {
  return Bid.find({ rfqId }).populate('vendorId', VENDOR_PUBLIC_FIELDS);
}

/** Leaderboard with every bidder's order history: one aggregation for all vendors on it. */
async function buildBuyerLeaderboard(bids) {
  const stats = await vendorOrderStats(bids.map((b) => (b.vendorId && b.vendorId._id) || b.vendorId));
  return buildLeaderboard(bids, stats);
}

/**
 * Role-aware auction snapshot used by REST (GET /api/rfqs/:id) and Socket.IO (rfq:join).
 * Enforces access: buyer owner, admin, or a vendor who is eligible / already bid.
 */
async function getAuctionSnapshot(rfqOrId, user) {
  const rfq = rfqOrId instanceof RFQ ? rfqOrId : await findRfqOr404(rfqOrId);

  if (user.role === ROLES.ADMIN || (user.role === ROLES.BUYER && idEquals(rfq.buyerId, user._id))) {
    const bids = await loadBidsWithVendors(rfq._id);
    return {
      viewer: user.role,
      rfq: ownerRfqView(rfq),
      leaderboard: await buildBuyerLeaderboard(bids),
      priceDiagnostic: rfq.priceDiagnostic,
    };
  }

  if (user.role === ROLES.VENDOR) {
    if (rfq.directVendorId && !idEquals(rfq.directVendorId, user._id)) {
      throw ApiError.forbidden('This is a Direct Quote request for another vendor', { code: 'DIRECT_RFQ_OTHER_VENDOR' });
    }
    const myBid = await Bid.findOne({ rfqId: rfq._id, vendorId: user._id });
    const eligibility = user.checkRfqEligibility(rfq);
    if (!myBid && !eligibility.eligible) {
      throw ApiError.forbidden('You are not eligible for this auction room', {
        code: 'PERA_PARTICIPANT_LOCK',
        details: eligibility.reasons,
      });
    }
    return {
      viewer: ROLES.VENDOR,
      rfq: publicRfqView(rfq),
      eligibility,
      isWinner: rfq.status === RFQ_STATUS.AWARDED && idEquals(rfq.awardedVendorId, user._id),
      ...buildVendorBidView(myBid, rfq.bidCount),
    };
  }

  throw ApiError.forbidden('You do not have access to this RFQ');
}

async function findRfqOr404(rfqId) {
  assertObjectId(rfqId, 'RFQ id');
  const rfq = await RFQ.findById(rfqId);
  if (!rfq) throw ApiError.notFound('RFQ not found');
  return rfq;
}

/**
 * GET /api/rfqs/:id/vendors/:vendorId - credibility profile of a vendor who bid on this RFQ, for the
 * RFQ owner (or an admin) comparing bids. Scoped to bidders of this RFQ, so it cannot be used to browse
 * vendors. Returns order history, KYB status, trust and recent reviews (anonymous, contact details were
 * masked when written). Never phone, e-mail, business registration number or links.
 */
async function getBidderProfile(rfqId, vendorId, user) {
  const rfq = await findRfqOr404(rfqId);
  assertObjectId(vendorId, 'vendor id');
  if (!(user.role === ROLES.ADMIN || (user.role === ROLES.BUYER && idEquals(rfq.buyerId, user._id)))) {
    throw ApiError.forbidden('Only the buyer who owns this RFQ can view its bidders');
  }
  const bid = await Bid.findOne({ rfqId: rfq._id, vendorId }).select('_id');
  if (!bid) throw ApiError.notFound('This vendor has not bid on this RFQ');

  const [vendor, stats, reviews] = await Promise.all([
    User.findById(vendorId).select(`${VENDOR_PUBLIC_FIELDS} capabilities maxCapacity createdAt storefront.bio storefront.coverUrl role isActive licenseExpiryDate`),
    vendorOrderStats([vendorId]),
    Order.find({ vendorId, 'buyerRating.rating': { $gte: 1 } })
      .sort({ 'buyerRating.ratedAt': -1 })
      .limit(10)
      .select('buyerRating.rating buyerRating.review buyerRating.ratedAt specSnapshot.garmentType specSnapshot.printType specSnapshot.totalQuantity')
      .lean(),
  ]);
  if (!vendor || vendor.role !== ROLES.VENDOR) throw ApiError.notFound('Vendor not found');

  return {
    vendorId: String(vendor._id),
    businessName: vendor.companyName || vendor.name,
    kybVerified: isKybVerified(vendor),
    // The full storefront page is only available while the vendor passes the PERA qualification lock.
    storefrontAvailable: vendor.isPrequalified,
    trustScore: vendor.trustScore,
    reviewCount: vendor.ratingCount || 0,
    skillBadges: vendor.skillBadges || [],
    capabilities: vendor.capabilities || [],
    maxCapacity: vendor.maxCapacity || 0,
    memberSince: vendor.createdAt,
    bio: vendor.storefront?.bio || '',
    coverUrl: vendor.storefront?.coverUrl || '',
    ...(stats.get(String(vendor._id)) || EMPTY_VENDOR_STATS),
    reviews: reviews.map((o) => ({
      rating: o.buyerRating.rating,
      review: o.buyerRating.review || '',
      ratedAt: o.buyerRating.ratedAt,
      garmentType: o.specSnapshot?.garmentType || null,
      printType: o.specSnapshot?.printType || null,
      quantity: o.specSnapshot?.totalQuantity || null,
    })),
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Module 1 - RFQ generation (with PERA event-level lock)
// ───────────────────────────────────────────────────────────────────────────

async function countEligibleVendors(printType, totalQuantity) {
  return User.countDocuments(User.prequalifiedVendorFilter(printType, totalQuantity));
}

/**
 * Direct RFQ (Phase 5): loads the chosen vendor and checks every lock for this design.
 * Returns { vendor, eligibility } - the vendor must pass PERA (qualification + capability + capacity)
 * and must not be the buyer's own vendor account (self-dealing).
 */
async function resolveDirectVendor(directVendorId, buyer, designSpecs) {
  assertObjectId(directVendorId, 'vendor id');
  const vendor = await User.findById(directVendorId);
  if (!vendor || vendor.role !== ROLES.VENDOR) throw ApiError.notFound('Vendor not found');
  if (buyer && samePhone(vendor.phone, buyer.phone)) {
    throw ApiError.forbidden('You cannot request a quote from a vendor account linked to your own phone number', { code: 'SELF_DEALING' });
  }
  return { vendor, eligibility: vendor.checkRfqEligibility({ designSpecs }) };
}

/** Compares phone numbers by their last 9 digits (same rule as bid acceptance). */
function samePhone(a, b) {
  const tail = (p) => String(p || '').replace(/\D/g, '').slice(-9);
  return tail(a).length === 9 && tail(a) === tail(b);
}

/** Dry-run used by the configurator to show quantity / delivery / eligible vendor count live. */
async function previewRfq(input, { directVendorId, buyer } = {}) {
  const designSpecs = buildDesignSpecs(input);
  const expectedDeliveryDays = calculateExpectedDeliveryDays(designSpecs);
  const base = { designSpecs, totalQuantity: designSpecs.totalQuantity, expectedDeliveryDays, auctionDurationMinutes: config.auctionDurationMinutes };

  if (directVendorId) {
    const { vendor, eligibility } = await resolveDirectVendor(directVendorId, buyer, designSpecs);
    return {
      ...base,
      eligibleVendorCount: eligibility.eligible ? 1 : 0,
      canLaunch: eligibility.eligible,
      directVendor: { _id: String(vendor._id), companyName: vendor.companyName || vendor.name, eligible: eligibility.eligible, reasons: eligibility.reasons },
    };
  }
  const eligibleVendorCount = await countEligibleVendors(designSpecs.printType, designSpecs.totalQuantity);
  return { ...base, eligibleVendorCount, canLaunch: eligibleVendorCount > 0 };
}

async function createRfq(buyer, input) {
  // Title and description are shown to every eligible vendor: mask contact details (keep deals on-platform).
  const title = typeof input.title === 'string' ? maskContactInfo(input.title.trim()).slice(0, 120) : '';
  if (title.length < 3) throw ApiError.badRequest('Please give your RFQ a title of at least 3 characters');

  const designSpecs = buildDesignSpecs(input.designSpecs || input);
  const minimumDays = calculateExpectedDeliveryDays(designSpecs);
  let expectedDeliveryDays = minimumDays;
  if (input.expectedDeliveryDays !== undefined && input.expectedDeliveryDays !== null && input.expectedDeliveryDays !== '') {
    const requested = Number(input.expectedDeliveryDays);
    if (!Number.isInteger(requested) || requested < minimumDays) {
      throw ApiError.badRequest(
        `For this specification the earliest realistic delivery is ${minimumDays} days. Choose ${minimumDays} days or more.`,
        { code: 'DELIVERY_TOO_SHORT' }
      );
    }
    expectedDeliveryDays = requested;
  }

  // Direct RFQ: exclusive to one vendor, who must pass every PERA lock for this design.
  // It still runs as an auction room (with one bidder) and ends in the same escrow + O2O order flow.
  let directVendorId = null;
  let eligibleVendors;
  if (input.directVendorId) {
    const { vendor, eligibility } = await resolveDirectVendor(input.directVendorId, buyer, designSpecs);
    if (!eligibility.eligible) {
      throw ApiError.unprocessable(`${vendor.companyName || vendor.name} can't take this order: ${eligibility.reasons.join('; ')}`, {
        code: 'PERA_DIRECT_VENDOR_LOCK',
        details: eligibility.reasons,
      });
    }
    directVendorId = vendor._id;
    eligibleVendors = [{ _id: vendor._id }];
  } else {
    // PERA Event-Level Lock - no auction is launched unless a qualified supplier exists.
    eligibleVendors = await User.find(User.prequalifiedVendorFilter(designSpecs.printType, designSpecs.totalQuantity), '_id').lean();
  }
  if (eligibleVendors.length === 0) {
    throw ApiError.unprocessable(
      `No prequalified vendor can currently fulfil ${designSpecs.totalQuantity} pcs of ${designSpecs.printType}. ` +
        'Try a different print type or a smaller quantity.',
      { code: 'PERA_EVENT_LOCK' }
    );
  }

  const now = Date.now();
  const expiresAt = new Date(now + config.auctionDurationMinutes * 60 * 1000);
  const rfq = await RFQ.create({
    rfqCode: generateCode('RFQ'),
    buyerId: buyer._id,
    title,
    description: typeof input.description === 'string' ? maskContactInfo(input.description.trim().slice(0, 1000)) : '',
    designSpecs,
    expectedDeliveryDays,
    status: RFQ_STATUS.OPEN,
    isLocked: true,
    lockedAt: new Date(now),
    expiresAt,
    originalExpiresAt: expiresAt,
    eligibleVendorCount: eligibleVendors.length,
    directVendorId,
  });

  const announcement = { rfq: publicRfqView(rfq) };
  realtime.emitToUsers(
    eligibleVendors.map((v) => v._id),
    'rfq:new',
    announcement
  );
  realtime.emitToRole(ROLES.ADMIN, 'rfq:new', { rfq: ownerRfqView(rfq), buyerName: buyer.name, direct: Boolean(directVendorId) });

  return rfq;
}

async function cancelRfq(buyer, rfqId, reason) {
  return auctionMutex.run(String(rfqId), async () => {
    const rfq = await findRfqOr404(rfqId);
    if (!idEquals(rfq.buyerId, buyer._id)) throw ApiError.forbidden('Only the RFQ owner can cancel it');
    if (![RFQ_STATUS.OPEN, RFQ_STATUS.CLOSED, RFQ_STATUS.EXPIRED].includes(rfq.status)) {
      throw ApiError.conflict(`An RFQ that is ${rfq.status} cannot be cancelled`);
    }
    rfq.status = RFQ_STATUS.CANCELLED;
    rfq.cancelledAt = new Date();
    rfq.cancellationReason = typeof reason === 'string' ? reason.trim().slice(0, 300) : '';
    await rfq.save();

    const payload = { rfqId: String(rfq._id), rfqCode: rfq.rfqCode, status: rfq.status };
    realtime.emitToRfqRoom(rfq._id, 'auction:closed', payload);
    const bidders = await Bid.find({ rfqId: rfq._id }).distinct('vendorId');
    realtime.emitToUsers(bidders, 'auction:closed', payload);
    realtime.emitToRole(ROLES.ADMIN, 'auction:closed', payload);
    return rfq;
  });
}

/**
 * Soft-close rule: a bid received within `windowMs` of the close extends the close by `extensionMs`.
 * Defaults come from config (SOFT_CLOSE_WINDOW_MS / SOFT_CLOSE_EXTENSION_MS, falling back to 2 / 5 minutes).
 * Returns the new close time in ms, or null when the bid is outside the window.
 */
function softCloseExtension(expiresAtMs, nowMs, { windowMs = config.softCloseWindowMs, extensionMs = config.softCloseExtensionMs } = {}) {
  return expiresAtMs - nowMs <= windowMs ? expiresAtMs + extensionMs : null;
}

// ───────────────────────────────────────────────────────────────────────────
// Module 2 - Bidding, scoring, soft-close, broadcasting
// ───────────────────────────────────────────────────────────────────────────

function validateBidInput({ price, leadTimeDays, notes }) {
  const errors = [];
  const numericPrice = Number(price);
  if (!Number.isFinite(numericPrice) || numericPrice <= 0) errors.push('price must be a positive number (total LKR for the full quantity)');
  if (numericPrice > 100000000) errors.push('price is unrealistically high');
  const lead = Number(leadTimeDays);
  if (!Number.isInteger(lead) || lead < 1 || lead > AUCTION.MAX_LEAD_TIME_DAYS) {
    errors.push(`leadTimeDays must be a whole number between 1 and ${AUCTION.MAX_LEAD_TIME_DAYS}`);
  }
  // Notes are shown to the buyer, so contact details are masked like chat messages.
  const cleanNotes = typeof notes === 'string' ? maskContactInfo(notes.trim()) : '';
  if (cleanNotes.length > AUCTION.MAX_NOTES_LENGTH) errors.push(`notes must be ${AUCTION.MAX_NOTES_LENGTH} characters or fewer`);
  if (errors.length) throw ApiError.badRequest('Invalid bid', { details: errors });
  return { price: roundMoney(numericPrice), leadTimeDays: lead, notes: cleanNotes };
}

/** Recalculates score + rank for every bid on the RFQ and persists them. Call inside the RFQ mutex. */
async function recomputeRankings(rfq) {
  const bids = await loadBidsWithVendors(rfq._id);
  const scored = scoreBids(
    bids.map((b) => ({
      id: String(b._id),
      price: b.price,
      leadTimeDays: b.leadTimeDays,
      trustScore: b.trustScoreSnapshot,
      submittedAt: b.lastSubmittedAt,
    }))
  );

  if (scored.length) {
    await Bid.bulkWrite(
      scored.map((s) => ({
        updateOne: { filter: { _id: s.id }, update: { $set: { score: s.score, rank: s.rank } } },
      }))
    );
  }
  const rankById = new Map(scored.map((s) => [s.id, s]));
  bids.forEach((b) => {
    const s = rankById.get(String(b._id));
    b.score = s.score;
    b.rank = s.rank;
  });

  const diagnostic = computePriceDiagnostic(bids.map((b) => b.price));
  rfq.bidCount = bids.length;
  rfq.priceDiagnostic = { ...diagnostic, evaluatedAt: new Date() };
  await rfq.save();

  return { bids, diagnostic };
}

/**
 * Pushes role-appropriate state to every party. The leaderboard goes ONLY to the RFQ owner and admins,
 * never to the shared rfq room; each vendor gets their own bid and rank (buildVendorBidView) and nothing else.
 */
async function broadcastAuctionState(rfq, bids) {
  const rfqId = String(rfq._id);
  const leaderboard = await buildBuyerLeaderboard(bids);
  const ownerPayload = {
    rfqId,
    rfqCode: rfq.rfqCode,
    status: rfq.status,
    expiresAt: rfq.expiresAt,
    extensionCount: rfq.extensionCount,
    bidCount: bids.length,
    leaderboard,
    priceDiagnostic: rfq.priceDiagnostic,
  };
  realtime.emitToUser(rfq.buyerId, 'auction:leaderboard', ownerPayload);
  realtime.emitToRole(ROLES.ADMIN, 'auction:leaderboard', ownerPayload);

  bids.forEach((bid) => {
    realtime.emitToUser(bid.vendorId._id || bid.vendorId, 'auction:rank', {
      rfqId,
      rfqCode: rfq.rfqCode,
      status: rfq.status,
      expiresAt: rfq.expiresAt,
      ...buildVendorBidView(bid, bids.length),
    });
  });

  realtime.emitToRfqRoom(rfqId, 'auction:activity', {
    rfqId,
    status: rfq.status,
    bidCount: bids.length,
    expiresAt: rfq.expiresAt,
    extensionCount: rfq.extensionCount,
    at: new Date(),
  });
}

/**
 * Place a new bid or revise an existing one (multi-round re-bidding).
 * Shared by REST (POST /api/rfqs/:id/bids) and Socket.IO (bid:place).
 */
async function placeBid(vendorId, rfqId, input) {
  assertObjectId(rfqId, 'RFQ id');
  const clean = validateBidInput(input || {});

  return auctionMutex.run(String(rfqId), async () => {
    const [rfq, vendor] = await Promise.all([RFQ.findById(rfqId), User.findById(vendorId)]);
    if (!rfq) throw ApiError.notFound('RFQ not found');
    if (!vendor) throw ApiError.unauthorized('Vendor account not found');

    const now = Date.now();
    if (rfq.status !== RFQ_STATUS.OPEN || rfq.expiresAt.getTime() <= now) {
      throw ApiError.conflict('This auction is closed for bidding', { code: 'AUCTION_CLOSED' });
    }

    if (rfq.directVendorId && !idEquals(rfq.directVendorId, vendor._id)) {
      throw ApiError.forbidden('This is a Direct Quote request for another vendor', { code: 'DIRECT_RFQ_OTHER_VENDOR' });
    }
    const eligibility = vendor.checkRfqEligibility(rfq);
    if (!eligibility.eligible) {
      throw ApiError.forbidden('You are not eligible to bid on this RFQ', {
        code: vendor.qualificationIssues().length ? 'PERA_QUALIFICATION_LOCK' : 'PERA_PARTICIPANT_LOCK',
        details: eligibility.reasons,
      });
    }

    // Anti-gaming: lead time is 20% of the score, so an impossible "1 day" quote would buy rank.
    // Quotes below half of the platform's realistic production estimate are rejected.
    const minLeadTime = Math.ceil(calculateExpectedDeliveryDays(rfq.designSpecs) * AUCTION.MIN_LEAD_TIME_RATIO);
    if (clean.leadTimeDays < minLeadTime) {
      throw ApiError.badRequest(`For this order the shortest credible lead time is ${minLeadTime} days`, { code: 'LEAD_TIME_TOO_SHORT' });
    }

    const unitPrice = roundMoney(clean.price / rfq.designSpecs.totalQuantity);
    let bid = await Bid.findOne({ rfqId: rfq._id, vendorId: vendor._id });
    let isRevision = false;

    if (bid) {
      const unchanged =
        bid.price === clean.price && bid.leadTimeDays === clean.leadTimeDays && bid.notes === clean.notes;
      if (unchanged) throw ApiError.badRequest('Your bid is unchanged - adjust the price, lead time or notes to re-bid');
      if (!config.allowBidPriceIncrease && clean.price > bid.price) {
        throw ApiError.badRequest(
          `In a reverse auction a re-bid cannot raise your price (current: LKR ${bid.price.toFixed(2)})`,
          { code: 'PRICE_INCREASE_NOT_ALLOWED' }
        );
      }
      bid.revisions.push({
        price: bid.price,
        leadTimeDays: bid.leadTimeDays,
        notes: bid.notes,
        rankBefore: bid.rank,
        submittedAt: bid.lastSubmittedAt,
      });
      bid.revisionCount += 1;
      Object.assign(bid, clean, {
        unitPrice,
        trustScoreSnapshot: vendor.trustScore,
        vendorName: vendor.name,
        companyName: vendor.companyName,
        lastSubmittedAt: new Date(now),
      });
      await bid.save();
      isRevision = true;
    } else {
      bid = await Bid.create({
        rfqId: rfq._id,
        vendorId: vendor._id,
        vendorName: vendor.name,
        companyName: vendor.companyName,
        ...clean,
        unitPrice,
        trustScoreSnapshot: vendor.trustScore,
        lastSubmittedAt: new Date(now),
      });
    }

    // Soft-close: activity in the final window (default 2 minutes) extends the auction (default 5 minutes).
    let extended = false;
    const extendedTo = softCloseExtension(rfq.expiresAt.getTime(), now);
    if (extendedTo !== null) {
      rfq.expiresAt = new Date(extendedTo);
      rfq.extensionCount += 1;
      extended = true;
    }

    const { bids } = await recomputeRankings(rfq);
    await broadcastAuctionState(rfq, bids);

    if (extended) {
      const extensionPayload = {
        rfqId: String(rfq._id),
        expiresAt: rfq.expiresAt,
        extensionCount: rfq.extensionCount,
        extendedByMs: config.softCloseExtensionMs,
        message: `Late bid received — auction extended by ${formatDurationMs(config.softCloseExtensionMs)} (soft-close).`,
      };
      realtime.emitToRfqRoom(rfq._id, 'auction:extended', extensionPayload);
      realtime.emitToUser(rfq.buyerId, 'auction:extended', extensionPayload);
      realtime.emitToRole(ROLES.ADMIN, 'auction:extended', extensionPayload);
    }

    const myBid = bids.find((b) => idEquals(b._id, bid._id));
    return {
      isRevision,
      extended,
      expiresAt: rfq.expiresAt,
      rfqId: String(rfq._id),
      ...buildVendorBidView(myBid, bids.length),
    };
  });
}

// ───────────────────────────────────────────────────────────────────────────
// Auction expiry scheduler
// ───────────────────────────────────────────────────────────────────────────

async function closeExpiredAuctions() {
  const due = await RFQ.find({ status: RFQ_STATUS.OPEN, expiresAt: { $lte: new Date() } }, '_id').limit(100).lean();
  for (const { _id } of due) {
    // eslint-disable-next-line no-await-in-loop
    await auctionMutex.run(String(_id), async () => {
      const rfq = await RFQ.findById(_id);
      if (!rfq || rfq.status !== RFQ_STATUS.OPEN || rfq.expiresAt.getTime() > Date.now()) return;
      rfq.status = rfq.bidCount > 0 ? RFQ_STATUS.CLOSED : RFQ_STATUS.EXPIRED;
      rfq.closedAt = new Date();
      await rfq.save();

      const bids = await loadBidsWithVendors(rfq._id);
      await broadcastAuctionState(rfq, bids);
      const payload = {
        rfqId: String(rfq._id),
        rfqCode: rfq.rfqCode,
        status: rfq.status,
        message:
          rfq.status === RFQ_STATUS.CLOSED
            ? 'Bidding has ended. The buyer is reviewing the ranked bids.'
            : 'The auction ended without any bids.',
      };
      realtime.emitToRfqRoom(rfq._id, 'auction:ended', payload);
      realtime.emitToUser(rfq.buyerId, 'auction:ended', payload);
      realtime.emitToRole(ROLES.ADMIN, 'auction:ended', payload);
    });
  }
  return due.length;
}

let schedulerHandle = null;

function startAuctionScheduler() {
  if (schedulerHandle) return;
  const tick = () =>
    closeExpiredAuctions().catch((err) => {
      // eslint-disable-next-line no-console
      console.error('[auction-scheduler] failed:', err.message);
    });
  tick();
  schedulerHandle = setInterval(tick, config.auctionSchedulerIntervalMs);
  if (schedulerHandle.unref) schedulerHandle.unref();
}

function stopAuctionScheduler() {
  if (schedulerHandle) clearInterval(schedulerHandle);
  schedulerHandle = null;
}

/** Bids are frozen once the auction ends: mark winner / non-winners. Used by orderService. */
async function settleBidsForAward(rfqId, winningBidId) {
  await Bid.updateOne({ _id: winningBidId }, { $set: { status: BID_STATUS.ACCEPTED } });
  await Bid.updateMany({ rfqId, _id: { $ne: winningBidId } }, { $set: { status: BID_STATUS.REJECTED } });
}

module.exports = {
  buildLeaderboard,
  buildBuyerLeaderboard,
  getBidderProfile,
  isKybVerified,
  buildVendorBidView,
  publicRfqView,
  ownerRfqView,
  getAuctionSnapshot,
  findRfqOr404,
  countEligibleVendors,
  previewRfq,
  createRfq,
  cancelRfq,
  placeBid,
  softCloseExtension,
  recomputeRankings,
  broadcastAuctionState,
  closeExpiredAuctions,
  startAuctionScheduler,
  stopAuctionScheduler,
  settleBidsForAward,
  loadBidsWithVendors,
};
