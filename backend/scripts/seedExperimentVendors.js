/**
 * Creates (or resets) the experiment vendors on the STAGING database.
 *
 *   EXPERIMENT_VENDOR_PASSWORD=... npm run seed:experiment-vendors -- [--config scripts/experiment/vendors.json]
 *
 * Each vendor passes all three PERA locks: verified with a licence valid for a year (qualification lock),
 * capabilities covering Screen Printing and DTF (participant lock, capability) and capacity >= 100
 * (participant lock, capacity), so an experiment RFQ always has eligible vendors (event lock).
 * Trust scores come from the config file, so every session starts from the same state.
 * Idempotent: vendors are matched by e-mail and their profile, trust score and password are reset.
 * Refuses to run against production (see scripts/lib/evalCommon.js).
 */
const path = require('path');
const { assertRequiredEnv } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { parseArgs, assertSafeTarget, readJson, upsertPrequalifiedVendor } = require('./lib/evalCommon');

const REQUIRED_CAPABILITIES = ['Screen Printing', 'DTF'];
const MIN_CAPACITY = 100;

function validateVendor(v) {
  const problems = [];
  for (const key of ['email', 'name', 'companyName', 'phone', 'businessRegNo']) if (!v[key]) problems.push(`${key} is missing`);
  const missing = REQUIRED_CAPABILITIES.filter((c) => !(v.capabilities || []).includes(c));
  if (missing.length) problems.push(`capabilities must include ${missing.join(' and ')}`);
  if (!(Number(v.maxCapacity) >= MIN_CAPACITY)) problems.push(`maxCapacity must be at least ${MIN_CAPACITY}`);
  if (!(Number(v.trustScore) >= 1 && Number(v.trustScore) <= 5)) problems.push('trustScore must be between 1 and 5');
  return problems;
}

async function main() {
  const args = parseArgs();
  assertSafeTarget({ uses: ['db'] });
  assertRequiredEnv();
  const password = process.env.EXPERIMENT_VENDOR_PASSWORD;
  if (!password || !/^(?=.*[A-Za-z])(?=.*\d).{8,64}$/.test(password)) {
    console.error('Set EXPERIMENT_VENDOR_PASSWORD (8-64 characters, at least one letter and one number).');
    process.exit(1);
  }
  const file = args.config || path.join(__dirname, 'experiment', 'vendors.json');
  const { vendors } = readJson(file);
  const invalid = vendors.map((v) => [v.email || v.key, validateVendor(v)]).filter(([, p]) => p.length);
  if (invalid.length) {
    invalid.forEach(([who, p]) => console.error(`${who}: ${p.join('; ')}`));
    process.exit(1);
  }

  await connectDB(process.env.MONGO_URI);
  try {
    for (const v of vendors) {
      // eslint-disable-next-line no-await-in-loop
      const { user, created, issues } = await upsertPrequalifiedVendor(v, password);
      const status = issues.length ? `NOT prequalified: ${issues.join('; ')}` : 'prequalified';
      console.log(`${created ? 'created' : 'updated'}  ${v.key || ''} ${user.email}  "${user.companyName}"  trust ${user.trustScore}  capacity ${user.maxCapacity}  ${status}`);
      if (issues.length) process.exitCode = 1;
    }
  } finally {
    await disconnectDB();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
