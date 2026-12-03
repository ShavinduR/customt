const path = require('path');

require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

const REQUIRED = ['MONGO_URI', 'JWT_SECRET'];

function assertRequiredEnv() {
  const missing = REQUIRED.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    // eslint-disable-next-line no-console
    console.error(
      `[config] Missing required environment variable(s): ${missing.join(', ')}. ` +
        'Copy .env.example to .env and fill them in.'
    );
    process.exit(1);
  }
  const configErrors = [...softClose.errors, ...rateLimits.errors];
  if (configErrors.length) {
    // eslint-disable-next-line no-console
    console.error(`[config] ${configErrors.join('; ')}`);
    process.exit(1);
  }
  if (process.env.NODE_ENV === 'production' && process.env.JWT_SECRET.length < 32) {
    // eslint-disable-next-line no-console
    console.error('[config] JWT_SECRET must be at least 32 characters in production.');
    process.exit(1);
  }
}

const { AUCTION } = require('./constants');

/**
 * Soft-close timing (experiment / staging setting). Defaults are the research defaults in
 * config/constants.js (2-minute window, 5-minute extension). Values are whole milliseconds > 0;
 * an extension longer than the window is allowed. Invalid values are reported by assertRequiredEnv
 * (the server refuses to start) and the defaults are used meanwhile.
 */
function readSoftClose(env = process.env) {
  const errors = [];
  const read = (name, fallback) => {
    const raw = env[name];
    if (raw === undefined || String(raw).trim() === '') return fallback;
    const text = String(raw).trim();
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value <= 0) {
      errors.push(`${name} must be a positive whole number of milliseconds (got "${raw}")`);
      return fallback;
    }
    return value;
  };
  return {
    windowMs: read('SOFT_CLOSE_WINDOW_MS', AUCTION.SOFT_CLOSE_WINDOW_MS),
    extensionMs: read('SOFT_CLOSE_EXTENSION_MS', AUCTION.SOFT_CLOSE_EXTENSION_MS),
    errors,
  };
}
const softClose = readSoftClose();

/**
 * Rate limits (staging may raise them for a lab where every participant shares one IP address).
 *  AUTH_RATE_LIMIT_ACCOUNT   failed sign-in / password-change attempts per account per window (default 10)
 *  AUTH_RATE_LIMIT_IP        sign-in, sign-up and password-reset requests per IP per window (default 300)
 *  AUTH_RATE_LIMIT_WINDOW_MIN window length in minutes (default 15)
 *  API_RATE_LIMIT_PER_MIN    all /api requests per IP per minute (default 600)
 * Whole numbers > 0; an invalid value is reported by assertRequiredEnv (the server refuses to start).
 */
function readRateLimits(env = process.env) {
  const errors = [];
  const read = (name, fallback) => {
    const raw = env[name];
    if (raw === undefined || String(raw).trim() === '') return fallback;
    const text = String(raw).trim();
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value <= 0) {
      errors.push(`${name} must be a positive whole number (got "${raw}")`);
      return fallback;
    }
    return value;
  };
  return {
    authPerAccount: read('AUTH_RATE_LIMIT_ACCOUNT', 10),
    authPerIp: read('AUTH_RATE_LIMIT_IP', 300),
    authWindowMinutes: read('AUTH_RATE_LIMIT_WINDOW_MIN', 15),
    apiPerMinute: read('API_RATE_LIMIT_PER_MIN', 600),
    errors,
  };
}
const rateLimits = readRateLimits();

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  port: toInt(process.env.PORT, 5000),
  mongoUri: process.env.MONGO_URI,
  jwtSecret: process.env.JWT_SECRET,
  // Session length. 24 hours by default; POST /api/auth/logout also ends sessions on the server (tokenVersion).
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',
  rateLimits: { authPerAccount: rateLimits.authPerAccount, authPerIp: rateLimits.authPerIp, authWindowMinutes: rateLimits.authWindowMinutes, apiPerMinute: rateLimits.apiPerMinute },
  clientUrls: (process.env.CLIENT_URL || 'http://localhost:5173')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean),
  // The Android app (Capacitor) loads its bundled files from https://localhost, so that origin must be allowed
  // to call the API. Override with NATIVE_APP_ORIGINS (comma-separated); set it to "" to block the app.
  nativeAppOrigins: (process.env.NATIVE_APP_ORIGINS ?? 'https://localhost')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean),
  publicApiUrl: (process.env.PUBLIC_API_URL || '').replace(/\/+$/, ''),
  auctionDurationMinutes: toInt(process.env.AUCTION_DURATION_MINUTES, 24 * 60),
  // Soft-close: a bid in the last softCloseWindowMs extends the auction by softCloseExtensionMs.
  softCloseWindowMs: softClose.windowMs,
  softCloseExtensionMs: softClose.extensionMs,
  auctionSchedulerIntervalMs: toInt(process.env.AUCTION_SCHEDULER_INTERVAL_MS, 10000),
  allowBidPriceIncrease: String(process.env.ALLOW_BID_PRICE_INCREASE).toLowerCase() === 'true',
  mockGatewayLatencyMs: toInt(process.env.MOCK_GATEWAY_LATENCY_MS, 800),
  maxUploadMb: toInt(process.env.MAX_UPLOAD_MB, 2),
  uploadDir: path.resolve(__dirname, '..', 'uploads'),

  // Password reset e-mails. Without SMTP_HOST, mail is not sent (development prints the link instead).
  smtp: {
    host: (process.env.SMTP_HOST || '').trim(),
    port: toInt(process.env.SMTP_PORT, 587),
    secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || toInt(process.env.SMTP_PORT, 587) === 465,
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
  },
  mailFrom: process.env.MAIL_FROM || 'CustomT <no-reply@customt.lk>',
  // Base URL of the web app, used in e-mailed links. Defaults to the first CLIENT_URL.
  appUrl: (process.env.APP_URL || (process.env.CLIENT_URL || 'http://localhost:5173').split(',')[0]).trim().replace(/\/+$/, ''),
  passwordResetMinutes: toInt(process.env.PASSWORD_RESET_MINUTES, 15),

  // Facebook Login (server-side OAuth 2.0). Disabled unless both values are set.
  facebook: {
    appId: (process.env.FACEBOOK_APP_ID || '').trim(),
    appSecret: (process.env.FACEBOOK_APP_SECRET || '').trim(),
    graphVersion: (process.env.FACEBOOK_GRAPH_VERSION || 'v23.0').trim(),
  },
};

module.exports = { config, assertRequiredEnv, readSoftClose, readRateLimits };
