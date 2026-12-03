const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-unit-test-secret-1234';
delete process.env.JWT_EXPIRES_IN;
for (const k of ['AUTH_RATE_LIMIT_ACCOUNT', 'AUTH_RATE_LIMIT_IP', 'AUTH_RATE_LIMIT_WINDOW_MIN', 'API_RATE_LIMIT_PER_MIN']) delete process.env[k];

const { config, readRateLimits } = require('../config/env');
const { signToken, resolveUserFromToken } = require('../middleware/auth');
const { User } = require('../models');

const BACKEND = path.resolve(__dirname, '..');
const SECRET = process.env.JWT_SECRET;

/** A stand-in for a loaded User document (only what resolveUserFromToken reads). */
function fakeUser(over = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    role: 'buyer',
    isActive: true,
    tokenVersion: 0,
    tokenIssuedBeforePasswordChange: () => false,
    ...over,
  };
}
const rejectsWith = (promise, status, pattern, code) =>
  assert.rejects(promise, (err) => err.statusCode === status && pattern.test(err.message) && (code === undefined || err.code === code));

test('rate-limit settings: defaults, overrides and invalid values', () => {
  assert.deepEqual(readRateLimits({}), { authPerAccount: 10, authPerIp: 300, authWindowMinutes: 15, apiPerMinute: 600, errors: [] });
  assert.deepEqual(config.rateLimits, { authPerAccount: 10, authPerIp: 300, authWindowMinutes: 15, apiPerMinute: 600 });
  assert.deepEqual(readRateLimits({ AUTH_RATE_LIMIT_ACCOUNT: '5', AUTH_RATE_LIMIT_IP: '900', AUTH_RATE_LIMIT_WINDOW_MIN: '30', API_RATE_LIMIT_PER_MIN: '3000' }), {
    authPerAccount: 5,
    authPerIp: 900,
    authWindowMinutes: 30,
    apiPerMinute: 3000,
    errors: [],
  });
  const bad = readRateLimits({ AUTH_RATE_LIMIT_ACCOUNT: '0', AUTH_RATE_LIMIT_IP: 'many', API_RATE_LIMIT_PER_MIN: '-1' });
  assert.equal(bad.errors.length, 3);
  assert.equal(bad.authPerAccount, 10, 'defaults are kept for invalid values');
});

test('session tokens last 24 hours by default and carry the account\'s token version', () => {
  assert.equal(config.jwtExpiresIn, '24h');
  const user = fakeUser({ tokenVersion: 4 });
  const payload = jwt.decode(signToken(user));
  assert.equal(payload.exp - payload.iat, 24 * 60 * 60);
  assert.equal(payload.ver, 4);
  assert.equal(payload.sub, String(user._id));
  assert.equal(jwt.decode(signToken(fakeUser({ tokenVersion: undefined }))).ver, 0);
});

test('missing, tampered, unsigned (alg none), expired and reset tokens are rejected before any database lookup', async (t) => {
  const lookup = t.mock.method(User, 'findById', async () => {
    throw new Error('the database must not be reached for an invalid token');
  });
  const sub = String(new mongoose.Types.ObjectId());
  const good = jwt.sign({ sub, role: 'buyer', ver: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

  await rejectsWith(resolveUserFromToken(null), 401, /token missing/);
  const [h, p, sig] = good.split('.');
  const otherPayload = Buffer.from(JSON.stringify({ sub, role: 'admin', ver: 0, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  await rejectsWith(resolveUserFromToken(`${h}.${otherPayload}.${sig}`), 401, /Invalid authentication token/, undefined);
  await rejectsWith(resolveUserFromToken(`${h}.${p}.${sig.slice(0, -2)}xx`), 401, /Invalid authentication token/);
  const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${otherPayload}.`;
  await rejectsWith(resolveUserFromToken(none), 401, /Invalid authentication token/);
  await rejectsWith(resolveUserFromToken(jwt.sign({ sub, role: 'admin', ver: 0 }, 'another-secret-another-secret-123', { algorithm: 'HS256' })), 401, /Invalid authentication token/);
  const expired = jwt.sign({ sub, role: 'buyer', ver: 0, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET, { algorithm: 'HS256' });
  await rejectsWith(resolveUserFromToken(expired), 401, /Session expired/);
  const resetToken = jwt.sign({ sub, purpose: 'password-reset' }, SECRET, { algorithm: 'HS256', expiresIn: '15m' });
  await rejectsWith(resolveUserFromToken(resetToken), 401, /Invalid authentication token/);
  assert.equal(lookup.mock.callCount(), 0);
});

test('a token from before the user signed out (older tokenVersion) is rejected; the current version is accepted', async (t) => {
  const user = fakeUser({ tokenVersion: 2 });
  t.mock.method(User, 'findById', async () => user);
  const sign = (claims) => jwt.sign({ sub: String(user._id), role: 'buyer', ...claims }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

  await rejectsWith(resolveUserFromToken(sign({ ver: 1 })), 401, /signed out/, 'SESSION_ENDED');
  await rejectsWith(resolveUserFromToken(sign({})), 401, /signed out/, 'SESSION_ENDED');
  const ok = await resolveUserFromToken(sign({ ver: 2 }));
  assert.equal(ok.user, user);
  assert.equal(ok.version, 2);

  const legacy = fakeUser({ tokenVersion: 0 });
  t.mock.method(User, 'findById', async () => legacy);
  const old = jwt.sign({ sub: String(legacy._id), role: 'buyer' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  assert.equal((await resolveUserFromToken(old)).user, legacy, 'tokens issued before tokenVersion existed still work until they expire');

  const suspended = fakeUser({ isActive: false });
  t.mock.method(User, 'findById', async () => suspended);
  await rejectsWith(resolveUserFromToken(jwt.sign({ sub: String(suspended._id), ver: 0 }, SECRET, { algorithm: 'HS256' })), 403, /suspended/, 'ACCOUNT_SUSPENDED');

  const changed = fakeUser({ tokenIssuedBeforePasswordChange: () => true });
  t.mock.method(User, 'findById', async () => changed);
  await rejectsWith(resolveUserFromToken(jwt.sign({ sub: String(changed._id), ver: 0 }, SECRET, { algorithm: 'HS256' })), 401, /password was changed/, 'PASSWORD_CHANGED');
});

/** Starts the real app (no database needed for these routes) in a fresh process and runs `requests`. */
function runApp(env, requests) {
  const script = `
    const http = require('http');
    const { createApp } = require('./server');
    const server = http.createServer(createApp()).listen(0, async () => {
      const base = 'http://127.0.0.1:' + server.address().port;
      const out = [];
      for (const [method, path, body] of ${JSON.stringify(requests)}) {
        const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
        const json = await res.json().catch(() => ({}));
        out.push([res.status, json.code || null]);
      }
      console.log(JSON.stringify(out));
      server.close();
      process.exit(0);
    });`;
  const out = spawnSync(process.execPath, ['-e', script], {
    cwd: BACKEND,
    env: { ...process.env, NODE_ENV: 'test', JWT_SECRET: 'child-secret-child-secret-child-secret-1', MONGO_URI: 'mongodb://127.0.0.1:1/unused_test', ...env },
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(out.status, 0, out.stderr);
  return JSON.parse(out.stdout.trim().split('\n').pop());
}

test('failed sign-ins are limited per account (AUTH_RATE_LIMIT_ACCOUNT); other accounts are unaffected', () => {
  // An empty password is refused (400) before any database lookup, and counts as a failed attempt.
  const attempt = (email) => ['POST', '/api/auth/login', { email, password: '' }];
  const results = runApp({ AUTH_RATE_LIMIT_ACCOUNT: '3' }, [attempt('a@x.lk'), attempt('A@X.lk '), attempt('a@x.lk'), attempt('a@x.lk'), attempt('b@x.lk')]);
  assert.deepEqual(results, [
    [400, null],
    [400, null],
    [400, null],
    [429, 'AUTH_ACCOUNT_RATE_LIMIT'],
    [400, null],
  ]);
});

test('sign-up, sign-in and reset requests are limited per IP (AUTH_RATE_LIMIT_IP), and /api per minute (API_RATE_LIMIT_PER_MIN)', () => {
  const weak = (i) => ['POST', '/api/auth/register', { name: 'Test User', email: `u${i}@x.lk`, password: 'short', phone: '+94771234567' }];
  const auth = runApp({ AUTH_RATE_LIMIT_IP: '3' }, [weak(1), weak(2), ['POST', '/api/auth/login', { email: 'c@x.lk', password: '' }], weak(3)]);
  assert.deepEqual(auth, [
    [400, null],
    [400, null],
    [400, null],
    [429, 'AUTH_RATE_LIMIT'],
  ]);
  const api = runApp({ API_RATE_LIMIT_PER_MIN: '3' }, Array.from({ length: 4 }, () => ['GET', '/api/meta/catalog']));
  assert.deepEqual(api.map(([status]) => status), [200, 200, 200, 429]);
});

test('the server refuses to start with an invalid rate-limit value', () => {
  const out = spawnSync(process.execPath, ['-e', "require('./config/env').assertRequiredEnv(); console.log('started');"], {
    cwd: BACKEND,
    env: { ...process.env, NODE_ENV: 'test', JWT_SECRET: 'x'.repeat(40), MONGO_URI: 'mongodb://127.0.0.1:1/unused_test', AUTH_RATE_LIMIT_IP: 'lots' },
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /AUTH_RATE_LIMIT_IP must be a positive whole number/);
});
