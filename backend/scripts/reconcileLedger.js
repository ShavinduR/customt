/**
 * Escrow reconciliation (read-only): checks every order's ledger and every wallet.
 *
 *   MONGO_URI=<database> npm run reconcile:ledger [-- --json]
 *
 * For every order: assertLedgerBalanced (deposit = advance + final + dispute releases + refunds + held,
 * held >= 0, releases paid to the order's vendor, refunds to its buyer; see utils/ledgerCheck.js).
 * For every user: walletBalance must equal the sum of the ledger entries paid to them.
 * Prints the discrepancies and exits with code 1 if there are any (0 when everything reconciles).
 * It only reads, so it may also be run against production to audit it.
 */
const { connectDB, disconnectDB } = require('../config/db');
const { parseArgs } = require('./lib/evalCommon');
const { ledgerSummary, walletDiscrepancies } = require('../utils/ledgerCheck');
const { roundMoney } = require('../utils/helpers');

async function main() {
  const args = parseArgs();
  if (!process.env.MONGO_URI) {
    console.error('Set MONGO_URI to the database to check.');
    process.exit(1);
  }
  await connectDB(process.env.MONGO_URI);
  const { Order, User } = require('../models');
  try {
    const orders = await Order.find().select('orderCode buyerId vendorId escrowHeld escrowLedger orderStatus').lean();
    const users = await User.find().select('name companyName role walletBalance').lean();
    const summaries = orders.map(ledgerSummary);
    const orderProblems = summaries.flatMap((s) => s.problems);
    const wallets = walletDiscrepancies(orders, users);
    const totals = summaries.reduce(
      (t, s) => ({ deposited: roundMoney(t.deposited + s.deposit), released: roundMoney(t.released + s.vendorReleased), refunded: roundMoney(t.refunded + s.refund), held: roundMoney(t.held + s.held) }),
      { deposited: 0, released: 0, refunded: 0, held: 0 }
    );
    const report = { orders: orders.length, users: users.length, totals, orderProblems, walletDiscrepancies: wallets, ok: !orderProblems.length && !wallets.length };
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`Orders checked: ${orders.length}   users checked: ${users.length}`);
      console.log(`Deposited ${totals.deposited}  = released ${totals.released} + refunded ${totals.refunded} + held ${totals.held}`);
      orderProblems.forEach((p) => console.log(`ORDER   ${p}`));
      wallets.forEach((w) => console.log(`WALLET  ${w.name || w.userId}: wallet ${w.wallet} != ledger ${w.ledger}`));
      console.log(report.ok ? 'RECONCILED: no discrepancies.' : `NOT RECONCILED: ${orderProblems.length} order problem(s), ${wallets.length} wallet discrepancy(ies).`);
    }
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    await disconnectDB();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
