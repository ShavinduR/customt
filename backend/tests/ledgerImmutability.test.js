const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-unit-test-secret-1234';

const { Order } = require('../models');
const { ledgerRewrite } = require('../models/Order');

const oid = () => new mongoose.Types.ObjectId();
const vendorId = oid();

/** An order as loaded from MongoDB (init hooks run, isNew = false), with a deposit and the 30% advance. */
function storedOrder() {
  return Order.hydrate({
    _id: oid(),
    orderCode: 'ORD-LEDGER',
    rfqId: oid(),
    buyerId: oid(),
    vendorId,
    bidId: oid(),
    agreedPrice: 100000,
    unitPrice: 1000,
    leadTimeDays: 10,
    advanceAmount: 30000,
    finalAmount: 70000,
    escrowHeld: 70000,
    escrowLedger: [
      { type: 'ESCROW_DEPOSIT', amount: 100000, reference: 'TXN-1', note: 'Buyer funded escrow', at: new Date('2026-11-20T10:00:00Z') },
      { type: 'ADVANCE_RELEASE', amount: 30000, toUserId: vendorId, note: '30% booking advance', at: new Date('2026-11-21T10:00:00Z') },
    ],
    __v: 3,
  });
}

/** Runs the schema's pre('save') middleware only (no database). Resolves, or rejects with the hook's error. */
function runSaveHooks(doc) {
  return new Promise((resolve, reject) => {
    Order.schema.s.hooks.execPre('save', doc, [{}], (err) => (err ? reject(err) : resolve()));
  });
}
const rejectsAppendOnly = (promise, pattern) =>
  assert.rejects(promise, (err) => err.code === 'LEDGER_APPEND_ONLY' && (!pattern || pattern.test(err.message)));

test('appending a ledger entry to a stored order is allowed', async () => {
  const order = storedOrder();
  order.escrowLedger.push({ type: 'FINAL_RELEASE', amount: 70000, toUserId: vendorId, note: '70% final settlement via PIN' });
  order.escrowHeld = 0;
  await assert.doesNotReject(runSaveHooks(order));
});

test('saving other changes to an order is unaffected', async () => {
  const order = storedOrder();
  order.orderStatus = 'AWAITING_O2O';
  order.productionTimeline.push({ status: 'READY_FOR_INSPECTION' });
  await assert.doesNotReject(runSaveHooks(order));
});

test('changing the amount, type or recipient of a stored entry is refused', async () => {
  const amount = storedOrder();
  amount.escrowLedger[1].amount = 1;
  await rejectsAppendOnly(runSaveHooks(amount), /entry 1 was changed/);

  const type = storedOrder();
  type.escrowLedger[0].type = 'REFUND';
  await rejectsAppendOnly(runSaveHooks(type), /entry 0 was changed/);

  const recipient = storedOrder();
  recipient.escrowLedger[1].toUserId = oid();
  await rejectsAppendOnly(runSaveHooks(recipient), /entry 1 was changed/);

  const swapped = storedOrder();
  swapped.escrowLedger = [swapped.escrowLedger[1].toObject(), swapped.escrowLedger[0].toObject()];
  await rejectsAppendOnly(runSaveHooks(swapped), /was changed/);
});

test('removing a stored entry is refused, even when another entry is added', async () => {
  const removed = storedOrder();
  removed.escrowLedger.pull(removed.escrowLedger[1]);
  await rejectsAppendOnly(runSaveHooks(removed), /removed/);

  const cleared = storedOrder();
  cleared.escrowLedger = [];
  await rejectsAppendOnly(runSaveHooks(cleared), /removed/);

  const replaced = storedOrder();
  replaced.escrowLedger.splice(1, 1, { type: 'REFUND', amount: 30000, toUserId: oid() });
  await rejectsAppendOnly(runSaveHooks(replaced), /entry 1 was changed/);
});

test('query updates that would rewrite escrowLedger are refused before reaching the database', async () => {
  const filter = { _id: oid() };
  await rejectsAppendOnly(Order.updateOne(filter, { $set: { escrowLedger: [] } }));
  await rejectsAppendOnly(Order.updateOne(filter, { $set: { 'escrowLedger.0.amount': 1 } }));
  await rejectsAppendOnly(Order.updateMany({}, { $unset: { escrowLedger: 1 } }));
  await rejectsAppendOnly(Order.updateOne(filter, { $pull: { escrowLedger: { type: 'REFUND' } } }));
  await rejectsAppendOnly(Order.updateOne(filter, { $pop: { escrowLedger: 1 } }));
  await rejectsAppendOnly(Order.updateOne(filter, { $inc: { 'escrowLedger.1.amount': 5 } }));
  await rejectsAppendOnly(Order.findOneAndUpdate(filter, { $push: { escrowLedger: { $each: [{ type: 'REFUND', amount: 1 }], $position: 0 } } }));
  await rejectsAppendOnly(Order.updateOne(filter, { $push: { escrowLedger: { $each: [], $slice: -1 } } }));
  await rejectsAppendOnly(Order.updateOne(filter, { escrowLedger: [] }), /direct assignment/);
  await rejectsAppendOnly(Order.updateOne(filter, [{ $set: { escrowLedger: [] } }]), /pipeline/);
  await rejectsAppendOnly(Order.replaceOne(filter, { orderCode: 'X', escrowLedger: [] }), /replacement/);
  await rejectsAppendOnly(Order.findOneAndReplace(filter, { escrowLedger: [] }), /replacement/);
});

test('query updates that only append, or do not touch the ledger, are allowed', () => {
  assert.equal(ledgerRewrite({ $push: { escrowLedger: { type: 'REFUND', amount: 10 } } }), null);
  assert.equal(ledgerRewrite({ $push: { escrowLedger: { $each: [{ type: 'REFUND', amount: 10 }] } } }), null);
  assert.equal(ledgerRewrite({ $set: { orderStatus: 'COMPLETED', escrowHeld: 0 }, $inc: { __v: 1 } }), null);
  assert.equal(ledgerRewrite({ $set: { escrowStatus: 'FROZEN' } }), null);
  assert.equal(ledgerRewrite({ $set: { escrowLedgerNote: 'x' } }), null, 'only escrowLedger itself and its sub-paths count');
});
