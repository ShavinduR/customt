/**
 * Shared helpers for the evaluation scripts (seedExperimentVendors, seedBids, loadTest, reconcileLedger).
 *
 * Safety: every script that WRITES data calls assertSafeTarget() first. It refuses to run when
 *   - NODE_ENV=production, or
 *   - MONGO_URI equals PRODUCTION_MONGO_URI (set it in your shell so production can be recognised), or
 *   - API_URL equals PRODUCTION_API_URL (default: the public production API), or
 *   - PRODUCTION_MONGO_URI is not set and the database name does not look like a test/staging database,
 * unless --i-know-this-is-staging is passed. See docs/evaluation/STAGING.md.
 */
const path = require('path');
const fs = require('fs');

const STAGING_FLAG = '--i-know-this-is-staging';
const DEFAULT_PRODUCTION_API_URL = 'https://customt-api.onrender.com';

/** --name value / --name=value / --flag → { name: value, flag: true }. */
function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const [key, inline] = arg.slice(2).split(/=(.*)/s);
    if (inline !== undefined) out[key] = inline;
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) out[key] = argv[(i += 1)];
    else out[key] = true;
  }
  return out;
}

const normaliseUri = (uri) => String(uri || '').trim().replace(/\/+$/, '').replace(/\?.*$/, '').toLowerCase();
const dbNameOf = (uri) => {
  const match = /^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/i.exec(String(uri || ''));
  return match ? decodeURIComponent(match[1]) : '';
};

/**
 * Refuses to touch production. `uses` lists what the script writes through: 'db' (MONGO_URI) and/or 'api'.
 * Returns silently when the target is safe; otherwise prints why and exits with code 2.
 */
function assertSafeTarget({ uses = ['db'], argv = process.argv, env = process.env } = {}) {
  if (argv.includes(STAGING_FLAG)) {
    console.warn(`[safety] ${STAGING_FLAG} given: production checks skipped.`);
    return;
  }
  const problems = [];
  if (env.NODE_ENV === 'production') problems.push('NODE_ENV is "production".');
  if (uses.includes('db')) {
    const uri = env.MONGO_URI;
    if (!uri) problems.push('MONGO_URI is not set.');
    else if (env.PRODUCTION_MONGO_URI && normaliseUri(env.PRODUCTION_MONGO_URI) === normaliseUri(uri)) problems.push('MONGO_URI is the production database (equals PRODUCTION_MONGO_URI).');
    else if (!env.PRODUCTION_MONGO_URI && !/(staging|experiment|eval|test|e2e)/i.test(dbNameOf(uri)) && !/localhost|127\.0\.0\.1/.test(uri)) {
      problems.push(`PRODUCTION_MONGO_URI is not set and the database "${dbNameOf(uri) || '(none)'}" does not look like a staging/test database.`);
    }
  }
  if (uses.includes('api')) {
    const prodApi = (env.PRODUCTION_API_URL || DEFAULT_PRODUCTION_API_URL).replace(/\/+$/, '');
    if (apiUrl(env) === prodApi) problems.push(`API_URL is the production API (${prodApi}).`);
  }
  if (problems.length) {
    console.error(`[safety] Refusing to write data:\n  - ${problems.join('\n  - ')}\n  Point the script at staging, or pass ${STAGING_FLAG} if you are sure it is staging.`);
    process.exit(2);
  }
}

const apiUrl = (env = process.env) => String(env.API_URL || env.PUBLIC_API_URL || 'http://localhost:5000').replace(/\/+$/, '');

/** Small JSON client for the CustomT REST API. Throws with the server's message on non-2xx. */
async function api(method, urlPath, { token, body, base = apiUrl() } = {}) {
  const started = performance.now();
  const res = await fetch(`${base}/api${urlPath}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const ms = performance.now() - started;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { message: text.slice(0, 200) };
  }
  if (!res.ok) {
    const err = new Error(`${method} ${urlPath} -> ${res.status}: ${data?.message || res.statusText}`);
    err.status = res.status;
    err.body = data;
    err.ms = ms;
    throw err;
  }
  return { data, ms, date: res.headers.get('date') };
}

/** Waits until GET /api/health answers 200 (wakes a sleeping free-tier server). Returns the wait in ms. */
async function warmUp({ base = apiUrl(), timeoutMs = 120000, log = console.log } = {}) {
  const started = Date.now();
  for (let attempt = 1; Date.now() - started < timeoutMs; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(30000) });
      if (res.ok) {
        const ms = Date.now() - started;
        log(`[warm-up] ${base} is up after ${(ms / 1000).toFixed(1)} s (${attempt} request(s)).`);
        return ms;
      }
    } catch {
      /* still waking */
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`[warm-up] ${base} did not answer /api/health within ${timeoutMs / 1000} s`);
}

/** Logs in through the real API (POST /api/auth/login) and returns the session token. */
async function login(email, password) {
  const { data } = await api('POST', '/auth/login', { body: { email, password } });
  return data.token;
}

/** Opens an authenticated Socket.IO client (same transport as the web app). */
function connectSocket(token, { base = apiUrl() } = {}) {
  // socket.io-client is a devDependency (also used by the E2E test): install dev dependencies to run the scripts.
  const { io } = require('socket.io-client');
  return new Promise((resolve, reject) => {
    const socket = io(base, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 20000 });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => reject(new Error(`socket connect failed: ${err.message}`)));
  });
}

/** emit with acknowledgement → Promise of the ack payload (or { ok:false } on timeout). */
function emitAck(socket, event, payload, timeoutMs = 15000) {
  return new Promise((resolve) => {
    socket.timeout(timeoutMs).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: { message: 'ack timeout' } } : res));
  });
}

/** p-th percentile (nearest-rank) of an array of numbers; null for an empty array. */
function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}
const round1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
function stats(values) {
  return { count: values.length, p50: round1(percentile(values, 50)), p95: round1(percentile(values, 95)), max: round1(values.length ? Math.max(...values) : null) };
}

/** Writes a JSON result file under scripts/results/ and returns its path. */
function writeResult(name, data) {
  const dir = path.join(__dirname, '..', 'results');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
  return file;
}

const readJson = (file) => JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));

/**
 * Creates or updates a vendor that passes all three PERA locks (verified + valid licence, capability,
 * capacity). Idempotent: matched by e-mail; profile, trust and password are (re)set every run.
 */
async function upsertPrequalifiedVendor(v, password) {
  const { User } = require('../../models');
  const { ROLES, VENDOR_STATUS } = require('../../config/constants');
  const licence = new Date();
  licence.setFullYear(licence.getFullYear() + 1);
  let user = await User.findOne({ email: v.email.toLowerCase() }).select('+passwordHash');
  const created = !user;
  if (!user) user = new User({ email: v.email.toLowerCase() });
  Object.assign(user, {
    name: v.name,
    phone: v.phone,
    role: ROLES.VENDOR,
    companyName: v.companyName,
    businessRegNo: v.businessRegNo,
    capabilities: v.capabilities,
    maxCapacity: v.maxCapacity,
    trustScore: v.trustScore,
    ratingCount: v.ratingCount ?? 0,
    skillBadges: v.skillBadges || [],
    isVerified: true,
    verifiedAt: new Date(),
    vendorStatus: VENDOR_STATUS.APPROVED,
    licenseExpiryDate: licence,
    isActive: true,
  });
  await user.setPassword(password);
  await user.save();
  return { user, created, issues: user.qualificationIssues() };
}

module.exports = {
  STAGING_FLAG,
  parseArgs,
  assertSafeTarget,
  apiUrl,
  api,
  warmUp,
  login,
  connectSocket,
  emitAck,
  percentile,
  stats,
  writeResult,
  readJson,
  upsertPrequalifiedVendor,
  dbNameOf,
};
