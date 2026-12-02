/**
 * Escrow conservation checks for the simulated escrow ledger (Order.escrowLedger).
 *
 * For every order the money paid in must equal the money paid out plus what is still held:
 *
 *   ESCROW_DEPOSIT = ADVANCE_RELEASE + FINAL_RELEASE + DISPUTE_RELEASE + REFUND + escrowHeld
 *
 * with escrowHeld >= 0, releases paid to the order's vendor and refunds paid to the order's buyer.
 * Across orders, every user's walletBalance must equal the sum of the ledger entries paid to them
 * (wallets are only credited from ledger entries; see orderService).
 *
 * Used by the E2E test, the unit tests and scripts/reconcileLedger.js.
 */
const { roundMoney } = require('./helpers');

const RELEASE_TYPES = ['ADVANCE_RELEASE', 'FINAL_RELEASE', 'DISPUTE_RELEASE'];
const OUT_TYPES = [...RELEASE_TYPES, 'REFUND'];
const EPSILON = 0.005; // half a cent: amounts are rounded to 2 decimals

const idOf = (value) => String((value && value._id) || value || '');

/** Totals and problems for one order (a Mongoose document or a plain object). */
function ledgerSummary(order) {
  const entries = order.escrowLedger || [];
  const sum = (types) => roundMoney(entries.filter((e) => types.includes(e.type)).reduce((s, e) => s + Number(e.amount || 0), 0));
  const deposit = sum(['ESCROW_DEPOSIT']);
  const advance = sum(['ADVANCE_RELEASE']);
  const final = sum(['FINAL_RELEASE']);
  const disputeRelease = sum(['DISPUTE_RELEASE']);
  const refund = sum(['REFUND']);
  const held = roundMoney(Number(order.escrowHeld || 0));
  const paidOut = roundMoney(advance + final + disputeRelease + refund);

  const problems = [];
  const code = order.orderCode || idOf(order._id);
  if (held < 0) problems.push(`${code}: escrowHeld is negative (${held})`);
  if (Math.abs(deposit - (paidOut + held)) > EPSILON) {
    problems.push(`${code}: deposit ${deposit} != released ${roundMoney(advance + final + disputeRelease)} + refunded ${refund} + held ${held}`);
  }
  if (entries.filter((e) => e.type === 'ESCROW_DEPOSIT').length > 1) problems.push(`${code}: more than one ESCROW_DEPOSIT`);
  for (const e of entries) {
    if (!(Number(e.amount) > 0)) problems.push(`${code}: ${e.type} has a non-positive amount (${e.amount})`);
    if (RELEASE_TYPES.includes(e.type) && idOf(e.toUserId) !== idOf(order.vendorId)) problems.push(`${code}: ${e.type} is not paid to the order's vendor`);
    if (e.type === 'REFUND' && idOf(e.toUserId) !== idOf(order.buyerId)) problems.push(`${code}: REFUND is not paid to the order's buyer`);
  }
  return { orderCode: code, deposit, advance, final, disputeRelease, refund, held, vendorReleased: roundMoney(advance + final + disputeRelease), problems };
}

/** Throws (with every problem listed) unless the order's ledger balances. Returns the summary. */
function assertLedgerBalanced(order) {
  const summary = ledgerSummary(order);
  if (summary.problems.length) {
    const err = new Error(`Escrow ledger does not balance:\n- ${summary.problems.join('\n- ')}`);
    err.problems = summary.problems;
    throw err;
  }
  return summary;
}

/** Sum of ledger entries paid to each user id, across orders: Map<userId, amount>. */
function creditsByUser(orders) {
  const totals = new Map();
  for (const order of orders) {
    for (const e of order.escrowLedger || []) {
      if (!OUT_TYPES.includes(e.type) || !e.toUserId) continue;
      const id = idOf(e.toUserId);
      totals.set(id, roundMoney((totals.get(id) || 0) + Number(e.amount || 0)));
    }
  }
  return totals;
}

/**
 * Users whose walletBalance differs from what the ledger paid them.
 * `users` are { _id, walletBalance, ... }; returns [{ userId, name, wallet, ledger }].
 */
function walletDiscrepancies(orders, users) {
  const credits = creditsByUser(orders);
  const out = [];
  for (const user of users) {
    const ledger = credits.get(idOf(user._id)) || 0;
    const wallet = roundMoney(Number(user.walletBalance || 0));
    if (Math.abs(wallet - ledger) > EPSILON) out.push({ userId: idOf(user._id), name: user.companyName || user.name || '', wallet, ledger });
  }
  return out;
}

module.exports = { ledgerSummary, assertLedgerBalanced, creditsByUser, walletDiscrepancies, RELEASE_TYPES };
