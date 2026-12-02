const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-unit-test-secret-1234';
delete process.env.SOFT_CLOSE_WINDOW_MS;
delete process.env.SOFT_CLOSE_EXTENSION_MS;

const { readSoftClose, config } = require('../config/env');
const { AUCTION } = require('../config/constants');
const { softCloseExtension } = require('../services/auctionService');

const BACKEND = path.resolve(__dirname, '..');

test('without the env vars the soft-close defaults are unchanged (2-minute window, 5-minute extension)', () => {
  assert.equal(AUCTION.SOFT_CLOSE_WINDOW_MS, 2 * 60 * 1000);
  assert.equal(AUCTION.SOFT_CLOSE_EXTENSION_MS, 5 * 60 * 1000);
  assert.deepEqual(readSoftClose({}), { windowMs: 120000, extensionMs: 300000, errors: [] });
  assert.deepEqual(readSoftClose({ SOFT_CLOSE_WINDOW_MS: '', SOFT_CLOSE_EXTENSION_MS: '  ' }), { windowMs: 120000, extensionMs: 300000, errors: [] });
  assert.equal(config.softCloseWindowMs, 120000);
  assert.equal(config.softCloseExtensionMs, 300000);

  const close = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(softCloseExtension(close, close - 120000), close + 300000, 'a bid exactly 2 minutes before the close extends it by 5');
  assert.equal(softCloseExtension(close, close - 120001), null, 'earlier bids do not');
});

test('SOFT_CLOSE_WINDOW_MS / SOFT_CLOSE_EXTENSION_MS override the defaults; an extension longer than the window is allowed', () => {
  assert.deepEqual(readSoftClose({ SOFT_CLOSE_WINDOW_MS: '30000', SOFT_CLOSE_EXTENSION_MS: '60000' }), { windowMs: 30000, extensionMs: 60000, errors: [] });
  assert.deepEqual(readSoftClose({ SOFT_CLOSE_WINDOW_MS: '60000', SOFT_CLOSE_EXTENSION_MS: '30000' }), { windowMs: 60000, extensionMs: 30000, errors: [] });
  const close = Date.parse('2026-12-10T12:00:00Z');
  assert.equal(softCloseExtension(close, close - 25000, { windowMs: 30000, extensionMs: 60000 }), close + 60000);
  assert.equal(softCloseExtension(close, close - 31000, { windowMs: 30000, extensionMs: 60000 }), null);
});

test('invalid soft-close values are reported and the defaults kept', () => {
  for (const bad of ['0', '-5', '1.5', 'abc', '2m', '1e5']) {
    const r = readSoftClose({ SOFT_CLOSE_WINDOW_MS: bad, SOFT_CLOSE_EXTENSION_MS: bad });
    assert.equal(r.windowMs, 120000);
    assert.equal(r.extensionMs, 300000);
    assert.equal(r.errors.length, 2, `"${bad}" is rejected`);
  }
});

/** Runs a small script in a fresh Node process with extra env vars; returns { status, stdout, stderr }. */
function runNode(script, env) {
  return spawnSync(process.execPath, ['-e', script], {
    cwd: BACKEND,
    env: { ...process.env, NODE_ENV: 'test', JWT_SECRET: 'child-secret-child-secret-child-secret-1', MONGO_URI: 'mongodb://127.0.0.1:1/unused_test', ...env },
    encoding: 'utf8',
    timeout: 30000,
  });
}

test('the override reaches the auction service and the public catalog API (fresh process)', () => {
  const script = `
    const http = require('http');
    const { createApp } = require('./server');
    const { config } = require('./config/env');
    const { softCloseExtension } = require('./services/auctionService');
    const server = http.createServer(createApp()).listen(0, async () => {
      const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/meta/catalog');
      const body = await res.json();
      console.log(JSON.stringify({ config: [config.softCloseWindowMs, config.softCloseExtensionMs], extendedBy: softCloseExtension(1000000, 990000) - 1000000, catalog: [body.auction.softCloseWindowMs, body.auction.softCloseExtensionMs] }));
      server.close();
    });`;
  const out = runNode(script, { SOFT_CLOSE_WINDOW_MS: '30000', SOFT_CLOSE_EXTENSION_MS: '60000' });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').pop()), { config: [30000, 60000], extendedBy: 60000, catalog: [30000, 60000] });
});

test('the server refuses to start with an invalid soft-close value', () => {
  const out = runNode("require('./config/env').assertRequiredEnv(); console.log('started');", { SOFT_CLOSE_WINDOW_MS: '-1' });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /SOFT_CLOSE_WINDOW_MS must be a positive whole number/);
  assert.ok(!out.stdout.includes('started'));
});
