const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-unit-test-secret-1234';

const { Order, User } = require('../models');
const orderService = require('../services/orderService');
const { assertLedgerBalanced, walletDiscrepancies } = require('../utils/ledgerCheck');
const { ESCROW } = require('../config/constants');

const oid = () => new mongoose.Types.ObjectId();

test('assertLedgerBalanced accepts a balanced ledger and reports every kind of imbalance', () => {
  const buyerId = oid();
  const vendorId = oid();
  const base = { orderCode: 'ORD-T', buyerId, vendorId };
  const deposit = { type: 'ESCROW_DEPOSIT', amount: 100000 };
  const advance = { type: 'ADVANCE_RELEASE', amount: 30000, toUserId: vendorId };
  const final = { type: 'FINAL_RELEASE', amount: 70000, toUserId: vendorId };

  assert.doesNotThrow(() => assertLedgerBalanced({ ...base, escrowHeld: 0, escrowLedger: [] }), 'an unpaid order holds nothing');
  assert.doesNotThrow(() => assertLedgerBalanced({ ...base, escrowHeld: 70000, escrowLedger: [deposit, advance] }));
  assert.equal(assertLedgerBalanced({ ...base, escrowHeld: 0, escrowLedger: [deposit, advance, final] }).vendorReleased, 100000);

  const fails = (order, pattern) => assert.throws(() => assertLedgerBalanced({ ...base, ...order }), (err) => err.problems.some((p) => pattern.test(p)));
  fails({ escrowHeld: 0, escrowLedger: [deposit, advance] }, /deposit 100000 != /);
  fails({ escrowHeld: -1, escrowLedger: [] }, /negative/);
  fails({ escrowHeld: 0, escrowLedger: [deposit, advance, { ...final, toUserId: buyerId }] }, /not paid to the order's vendor/);
  fails({ escrowHeld: 0, escrowLedger: [deposit, { type: 'REFUND', amount: 100000, toUserId: vendorId }] }, /REFUND is not paid to the order's buyer/);
  fails({ escrowHeld: 0, escrowLedger: [deposit, deposit, advance, final, final] }, /more than one ESCROW_DEPOSIT/);
});

test('walletDiscrepancies compares each wallet with the ledger entries paid to that user', () => {
  const vendorId = oid();
  const buyerId = oid();
  const orders = [
    { buyerId, vendorId, escrowLedger: [{ type: 'ADVANCE_RELEASE', amount: 300, toUserId: vendorId }, { type: 'FINAL_RELEASE', amount: 700, toUserId: vendorId }] },
    { buyerId, vendorId, escrowLedger: [{ type: 'REFUND', amount: 50, toUserId: buyerId }] },
  ];
  assert.deepEqual(walletDiscrepancies(orders, [{ _id: vendorId, walletBalance: 1000 }, { _id: buyerId, walletBalance: 50 }]), []);
  const off = walletDiscrepancies(orders, [{ _id: vendorId, walletBalance: 1300, name: 'V' }]);
  assert.deepEqual(off, [{ userId: String(vendorId), name: 'V', wallet: 1300, ledger: 1000 }]);
});

// ── Each dispute resolution, through the real orderService.resolveDispute ─────────────────────
// The database is replaced by an in-memory order: Order.findById returns it, save() is a no-op and
// wallet credits (User.updateOne $inc) are recorded, so the ledger and the wallets can be checked.

const PRICE = 100000;
const ADVANCE = PRICE * ESCROW.ADVANCE_RATIO;

/** A paid order with an open dispute. `advanced`: the 30% advance was already released (AWAITING_O2O). */
function disputedOrder({ advanced }) {
  const buyer = new User({ name: 'Buyer', email: 'b@x.lk', role: 'buyer' });
  const vendor = new User({ name: 'Vendor', companyName: 'Vendor Prints', email: 'v@x.lk', role: 'vendor' });
  const ledger = [{ type: 'ESCROW_DEPOSIT', amount: PRICE, reference: 'TXN-1', note: 'Buyer funded escrow' }];
  if (advanced) ledger.push({ type: 'ADVANCE_RELEASE', amount: ADVANCE, toUserId: vendor._id, note: '30% booking advance' });
  const order = new Order({
    orderCode: `ORD-${advanced ? 'A' : 'B'}`,
    rfqId: oid(),
    bidId: oid(),
    buyerId: buyer,
    vendorId: vendor,
    specSnapshot: { title: 'Tees', rfqCode: 'RFQ-T', garmentType: 'Crew Neck', fabric: '100% Cotton', gsm: 180, printType: 'DTF', totalQuantity: 100 },
    agreedPrice: PRICE,
    unitPrice: PRICE / 100,
    leadTimeDays: 10,
    advanceAmount: ADVANCE,
    finalAmount: PRICE - ADVANCE,
    advanceReleased: advanced,
    escrowHeld: advanced ? PRICE - ADVANCE : PRICE,
    escrowLedger: ledger,
    orderStatus: 'DISPUTED',
    escrowStatus: 'FROZEN',
    productionStatus: advanced ? 'READY_FOR_INSPECTION' : 'MATERIAL_SOURCED',
    dispute: {
      isOpen: true,
      category: Object.keys(require('../config/constants').DISPUTE_CATEGORIES)[0],
      desiredResolution: require('../config/constants').DISPUTE_DESIRED_RESOLUTIONS[0],
      description: 'The print does not match the approved design at all.',
      raisedAt: new Date(),
      previousEscrowStatus: advanced ? 'PARTIALLY_RELEASED' : 'ESCROW_LOCKED',
      previousOrderStatus: advanced ? 'AWAITING_O2O' : 'IN_PROGRESS',
    },
  });
  return { order, buyer, vendor };
}

async function resolveInMemory(t, setup, body) {
  const { order, buyer, vendor } = setup;
  const wallets = new Map([[String(buyer._id), 0], [String(vendor._id), advancedAmount(order)]]);
  order.save = async () => order;
  const query = { select: () => query, populate: () => query, then: (res, rej) => Promise.resolve(order).then(res, rej) };
  t.mock.method(Order, 'findById', () => query);
  t.mock.method(User, 'updateOne', async (filter, update) => {
    const id = String(filter._id);
    wallets.set(id, (wallets.get(id) || 0) + (update.$inc?.walletBalance || 0));
    return { modifiedCount: 1 };
  });
  const admin = { _id: oid(), role: 'admin', name: 'Admin' };
  await orderService.resolveDispute(admin, String(order._id), body);
  const users = [...wallets].map(([id, walletBalance]) => ({ _id: id, walletBalance }));
  return { order, users };
}
// The advance was credited to the vendor's wallet when it was released (before the dispute).
const advancedAmount = (order) => (order.advanceReleased ? ADVANCE : 0);

const cases = [
  { resolution: 'RELEASE_TO_VENDOR', advanced: true, expect: { escrowStatus: 'FUNDS_RELEASED', vendor: PRICE, buyer: 0 } },
  { resolution: 'REFUND_BUYER', advanced: true, expect: { escrowStatus: 'REFUNDED', vendor: ADVANCE, buyer: PRICE - ADVANCE } },
  { resolution: 'REFUND_BUYER', advanced: false, expect: { escrowStatus: 'REFUNDED', vendor: 0, buyer: PRICE } },
  { resolution: 'SPLIT', vendorPercent: 60, advanced: true, expect: { escrowStatus: 'SPLIT_SETTLED', vendor: ADVANCE + 0.6 * (PRICE - ADVANCE), buyer: 0.4 * (PRICE - ADVANCE) } },
  { resolution: 'RESUME_PRODUCTION', advanced: true, expect: { escrowStatus: 'PARTIALLY_RELEASED', vendor: ADVANCE, buyer: 0, held: PRICE - ADVANCE } },
];

for (const c of cases) {
  test(`dispute resolution ${c.resolution}${c.advanced ? ' after the 30% advance' : ' before any release'} keeps the escrow ledger balanced`, async (t) => {
    const setup = disputedOrder({ advanced: c.advanced });
    const { order, users } = await resolveInMemory(t, setup, { resolution: c.resolution, vendorPercent: c.vendorPercent, notes: 'Mediated' });
    const summary = assertLedgerBalanced(order);
    assert.equal(order.escrowStatus, c.expect.escrowStatus);
    assert.equal(order.escrowHeld, c.expect.held || 0);
    assert.equal(summary.deposit, PRICE);
    const wallet = (u) => users.find((x) => x._id === String(u._id)).walletBalance;
    assert.equal(wallet(setup.vendor), c.expect.vendor, 'vendor wallet');
    assert.equal(wallet(setup.buyer), c.expect.buyer, 'buyer wallet');
    assert.deepEqual(walletDiscrepancies([order], users), [], 'wallets equal what the ledger paid');
  });
}
