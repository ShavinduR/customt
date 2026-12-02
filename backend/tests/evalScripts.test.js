const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const { parseArgs, percentile, stats, dbNameOf } = require('../scripts/lib/evalCommon');

const BACKEND = path.resolve(__dirname, '..');

test('parseArgs reads --name value, --name=value and bare flags', () => {
  assert.deepEqual(parseArgs(['--vendors', '10', '--rfq=RFQ-1', '--sign-tokens', '--offsets', '30,60,90']), { vendors: '10', rfq: 'RFQ-1', 'sign-tokens': true, offsets: '30,60,90' });
});

test('percentile uses nearest rank; stats summarise p50/p95/max', () => {
  const values = Array.from({ length: 100 }, (_, i) => i + 1); // 1..100
  assert.equal(percentile(values, 50), 50);
  assert.equal(percentile(values, 95), 95);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([], 95), null);
  assert.deepEqual(stats([300, 100, 200]), { count: 3, p50: 200, p95: 300, max: 300 });
});

test('dbNameOf extracts the database name from a MongoDB URI', () => {
  assert.equal(dbNameOf('mongodb+srv://u:p@cluster0.x.mongodb.net/customt_staging?retryWrites=true'), 'customt_staging');
  assert.equal(dbNameOf('mongodb://localhost:27017/customt'), 'customt');
  assert.equal(dbNameOf('mongodb://localhost:27017'), '');
});

/** Runs assertSafeTarget in a fresh process (it exits the process when it refuses). */
function safety(env, { uses = ['db'], flag = false } = {}) {
  const script = `require('./scripts/lib/evalCommon').assertSafeTarget({ uses: ${JSON.stringify(uses)} }); console.log('allowed');`;
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['NODE_ENV', 'MONGO_URI', 'PRODUCTION_MONGO_URI', 'API_URL', 'PUBLIC_API_URL', 'PRODUCTION_API_URL'].includes(k)));
  return spawnSync(process.execPath, ['-e', script, '--', ...(flag ? ['--i-know-this-is-staging'] : [])], { cwd: BACKEND, env: { ...clean, ...env }, encoding: 'utf8', timeout: 20000 });
}

test('scripts that write data refuse production targets unless --i-know-this-is-staging is given', () => {
  const PROD = 'mongodb+srv://u:p@cluster0.x.mongodb.net/customt?retryWrites=true';
  const STAGING = 'mongodb+srv://u:p@cluster0.x.mongodb.net/customt_staging?retryWrites=true';

  const refused = (out, why) => {
    assert.equal(out.status, 2, out.stdout + out.stderr);
    assert.match(out.stderr, why);
    assert.ok(!out.stdout.includes('allowed'));
  };
  refused(safety({ NODE_ENV: 'production', MONGO_URI: STAGING, PRODUCTION_MONGO_URI: PROD }), /NODE_ENV is "production"/);
  refused(safety({ MONGO_URI: PROD, PRODUCTION_MONGO_URI: PROD }), /equals PRODUCTION_MONGO_URI/);
  refused(safety({ MONGO_URI: `${PROD}&w=majority`, PRODUCTION_MONGO_URI: PROD }), /equals PRODUCTION_MONGO_URI/);
  refused(safety({ MONGO_URI: PROD }), /PRODUCTION_MONGO_URI is not set/);
  refused(safety({ API_URL: 'https://customt-api.onrender.com/' }, { uses: ['api'] }), /production API/);

  assert.equal(safety({ MONGO_URI: STAGING, PRODUCTION_MONGO_URI: PROD }).status, 0);
  assert.equal(safety({ MONGO_URI: STAGING }).status, 0, 'a staging-named database is accepted');
  assert.equal(safety({ MONGO_URI: 'mongodb://localhost:27017/customt' }).status, 0, 'a local database is accepted');
  assert.equal(safety({ API_URL: 'https://customt-api-staging.onrender.com' }, { uses: ['api'] }).status, 0);
  const forced = safety({ MONGO_URI: PROD, PRODUCTION_MONGO_URI: PROD }, { flag: true });
  assert.equal(forced.status, 0);
  assert.match(forced.stderr, /production checks skipped/);
});
