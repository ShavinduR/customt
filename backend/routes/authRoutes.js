const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { User } = require('../models');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { signToken, protect } = require('../middleware/auth');
const { config } = require('../config/env');
const { ROLES, PRINT_TYPES } = require('../config/constants');
const realtime = require('../services/realtime');
const { requestPasswordReset, userFromResetToken } = require('../services/passwordReset');
const facebookAuth = require('../services/facebookAuth');
const { containsContactInfo } = require('../utils/contactFilter');

const router = express.Router();

// ───────────────────────────── Rate limits ─────────────────────────────
// Two layers (config/env.js: AUTH_RATE_LIMIT_ACCOUNT, AUTH_RATE_LIMIT_IP, AUTH_RATE_LIMIT_WINDOW_MIN):
//  - per IP, generous (default 300 per 15 min): a lab or office shares one public IP address;
//  - per account, strict (default 10 FAILED attempts per 15 min): stops password guessing against one
//    account from any number of IPs. Successful sign-ins do not count, so a user is never locked out by
//    signing in often.
const { authPerAccount, authPerIp, authWindowMinutes } = config.rateLimits;
const AUTH_WINDOW_MS = authWindowMinutes * 60 * 1000;
const tooMany = (message, code = 'AUTH_RATE_LIMIT') => ({ success: false, code, message });
const normalisedEmail = (req) => String(req.body?.email || '').toLowerCase().trim();

const authIpLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  limit: authPerIp,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: tooMany(`Too many attempts from this network. Please try again in ${authWindowMinutes} minutes.`),
});

const loginAccountLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  limit: authPerAccount,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `login:${normalisedEmail(req)}`,
  message: tooMany(`Too many failed sign-in attempts for this account. Please wait ${authWindowMinutes} minutes, or reset your password.`, 'AUTH_ACCOUNT_RATE_LIMIT'),
});

// Changing the password needs the current one: limit failed guesses per account, like sign-in.
const passwordChangeLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  limit: authPerAccount,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `password:${req.user._id}`,
  message: tooMany(`Too many failed attempts. Please wait ${authWindowMinutes} minutes and try again.`, 'AUTH_ACCOUNT_RATE_LIMIT'),
});

// Reset e-mails could be used to flood an inbox: at most 5 per e-mail address per window (plus the per-IP limit).
const resetRequestLimiter = rateLimit({
  windowMs: AUTH_WINDOW_MS,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `reset:${normalisedEmail(req)}`,
  message: tooMany(`Too many reset requests for this e-mail. Please wait ${authWindowMinutes} minutes and try again.`),
});

// bcrypt hash (cost 12) of a random string; used only to equalise login timing for unknown e-mails.
const DUMMY_HASH = bcrypt.hashSync(require('crypto').randomBytes(16).toString('hex'), 12);

const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,64}$/;
const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function authResponse(user) {
  return {
    success: true,
    token: signToken(user),
    user: user.toJSON(),
  };
}

/**
 * Names and company names are shown to the other party (leaderboard, chat, orders), so they must not
 * carry phone numbers, e-mails, links or messaging handles that would bypass the chat filter.
 */
function assertCleanDisplayName(label, value) {
  if (value !== undefined && value !== null && containsContactInfo(String(value))) {
    throw ApiError.badRequest(`${label} must not contain phone numbers, e-mail addresses, links or messaging handles`, {
      code: 'CONTACT_INFO_IN_NAME',
    });
  }
}

/** Disconnects every open Socket.IO connection of a user (after a password change or reset). */
function disconnectUserSockets(userId) {
  const io = realtime.getIO();
  if (io) io.in(realtime.rooms.user(String(userId))).disconnectSockets(true);
}

function parseCapabilities(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const clean = [...new Set(list.map((c) => String(c).trim()).filter(Boolean))];
  const invalid = clean.filter((c) => !PRINT_TYPES.includes(c));
  if (invalid.length) throw ApiError.badRequest(`Unknown capabilities: ${invalid.join(', ')}. Allowed: ${PRINT_TYPES.join(', ')}`);
  return clean;
}

function parseLicenseDate(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) throw ApiError.badRequest('licenseExpiryDate must be a valid date (YYYY-MM-DD)');
  return date;
}

/**
 * POST /api/auth/register { name, email, password, phone }
 * Unified registration: every account starts as a BUYER. Selling requires a KYB application
 * (/api/kyb) approved by an administrator; "role" in the body is ignored except to give a clear error.
 */
router.post(
  '/register',
  authIpLimiter,
  asyncHandler(async (req, res) => {
    const { name, email, password, phone } = req.body;
    if (req.body.role !== undefined && req.body.role !== ROLES.BUYER) {
      throw ApiError.badRequest('Everyone registers as a buyer. To sell on CustomT, sign in and apply from "Sell on CustomT".', {
        code: 'REGISTER_BUYER_ONLY',
      });
    }
    if (!PASSWORD_RULE.test(String(password || ''))) {
      throw ApiError.badRequest('Password must be 8-64 characters and contain at least one letter and one number');
    }
    assertCleanDisplayName('Name', name);
    if (await User.exists({ email: String(email || '').toLowerCase().trim() })) {
      throw ApiError.conflict('An account with this email already exists');
    }

    const user = new User({ name, email, phone, role: ROLES.BUYER });
    await user.setPassword(password);
    await user.save();

    res.status(201).json({ ...authResponse(user), message: 'Welcome to CustomT!' });
  })
);

/** POST /api/auth/login { email, password } */
router.post(
  '/login',
  authIpLimiter,
  loginAccountLimiter,
  asyncHandler(async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    const password = String(req.body.password || '');
    if (!email || !password) throw ApiError.badRequest('Email and password are required');

    const user = await User.findOne({ email }).select('+passwordHash');
    // Compare against a dummy hash when the account doesn't exist, so response time doesn't reveal which e-mails are registered.
    const passwordOk = user ? await user.comparePassword(password) : await bcrypt.compare(password, DUMMY_HASH).then(() => false);
    if (!user || !passwordOk) {
      throw ApiError.unauthorized('Incorrect email or password');
    }
    if (!user.isActive) throw ApiError.forbidden('Your account has been suspended. Please contact support.', { code: 'ACCOUNT_SUSPENDED' });

    user.lastLoginAt = new Date();
    await user.save({ validateModifiedOnly: true });
    res.json(authResponse(user));
  })
);

/** GET /api/auth/me */
router.get(
  '/me',
  protect,
  asyncHandler(async (req, res) => {
    const user = req.user.toJSON();
    user.hasPassword = Boolean(await User.exists({ _id: req.user._id, passwordHash: { $type: 'string' } }));
    user.facebookAvailable = facebookAuth.isEnabled();
    if (req.user.role === ROLES.VENDOR) {
      user.qualificationIssues = req.user.qualificationIssues();
    }
    res.json({ success: true, user });
  })
);

/**
 * PATCH /api/auth/me - update own profile.
 * Vendors expanding capabilities or capacity lose verification until an admin re-approves (PERA integrity).
 */
router.patch(
  '/me',
  protect,
  asyncHandler(async (req, res) => {
    const user = req.user;
    assertCleanDisplayName('Name', req.body.name);
    if (req.body.name !== undefined) user.name = req.body.name;
    if (req.body.phone !== undefined) user.phone = req.body.phone;

    let requiresReverification = false;
    if (user.role === ROLES.VENDOR) {
      if (req.body.companyName !== undefined) {
        assertCleanDisplayName('Company name', req.body.companyName);
        const next = String(req.body.companyName).trim();
        // The verified business identity changes: an administrator must confirm it again.
        if (next !== user.companyName) requiresReverification = true;
        user.companyName = next;
      }
      if (req.body.capabilities !== undefined) {
        const next = parseCapabilities(req.body.capabilities);
        if (next.some((c) => !user.capabilities.includes(c))) requiresReverification = true;
        user.capabilities = next;
      }
      if (req.body.maxCapacity !== undefined) {
        const next = Number(req.body.maxCapacity);
        if (next > user.maxCapacity) requiresReverification = true;
        user.maxCapacity = next;
      }
      if (req.body.licenseExpiryDate !== undefined) {
        const next = parseLicenseDate(req.body.licenseExpiryDate);
        if (!user.licenseExpiryDate || !next || next.getTime() !== user.licenseExpiryDate.getTime()) requiresReverification = true;
        user.licenseExpiryDate = next;
      }
      if (requiresReverification && user.isVerified) {
        user.isVerified = false;
        user.verificationNotes = 'Profile changes require re-verification by an administrator.';
        realtime.emitToRole(ROLES.ADMIN, 'vendor:registered', {
          vendorId: String(user._id),
          name: user.name,
          companyName: user.companyName,
          reverification: true,
        });
      }
    }

    await user.save();
    res.json({
      success: true,
      user: user.toJSON(),
      message: requiresReverification ? 'Profile updated. Your new capabilities will be active after admin re-verification.' : 'Profile updated.',
    });
  })
);

/** PATCH /api/auth/me/password { currentPassword, newPassword } */
router.patch(
  '/me/password',
  protect,
  passwordChangeLimiter,
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findById(req.user._id).select('+passwordHash');
    if (!user.passwordHash) {
      throw ApiError.badRequest('Your account signs in with Facebook and has no password yet. Use "Forgot password" on the sign-in page to set one.', {
        code: 'NO_PASSWORD',
      });
    }
    if (!(await user.comparePassword(String(currentPassword || '')))) {
      throw ApiError.badRequest('Current password is incorrect');
    }
    if (!PASSWORD_RULE.test(String(newPassword || ''))) {
      throw ApiError.badRequest('New password must be 8-64 characters and contain at least one letter and one number');
    }
    await user.setPassword(newPassword);
    await user.save({ validateModifiedOnly: true });
    // Live sockets were authenticated with the old token: close them (this tab reconnects with the new token).
    disconnectUserSockets(user._id);
    // Older sessions are now rejected, so hand this one a fresh token to stay logged in.
    res.json({ success: true, message: 'Password changed successfully. Other devices have been signed out.', token: signToken(user) });
  })
);

/**
 * POST /api/auth/logout - ends the session on the server, not only in this browser: tokenVersion is
 * incremented, so every token issued so far (this device and any other) is rejected from now on, and open
 * real-time connections are closed.
 */
router.post(
  '/logout',
  protect,
  asyncHandler(async (req, res) => {
    await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
    disconnectUserSockets(req.user._id);
    res.json({ success: true, message: 'You have been signed out on all devices.' });
  })
);

/**
 * POST /api/auth/forgot-password { email }
 * Always answers the same way, whether or not the account exists, so it can't be used to probe e-mails.
 */
router.post(
  '/forgot-password',
  authIpLimiter,
  resetRequestLimiter,
  asyncHandler(async (req, res) => {
    const email = String(req.body.email || '').toLowerCase().trim();
    if (!EMAIL_RULE.test(email)) throw ApiError.badRequest('Enter a valid email address');
    await requestPasswordReset(email);
    res.json({
      success: true,
      message: 'If an account exists for that email, we have sent a link to reset the password. Check your inbox and spam folder.',
    });
  })
);

/** POST /api/auth/reset-password { token, password } */
router.post(
  '/reset-password',
  authIpLimiter,
  asyncHandler(async (req, res) => {
    const password = String(req.body.password || '');
    if (!PASSWORD_RULE.test(password)) {
      throw ApiError.badRequest('Password must be 8-64 characters and contain at least one letter and one number');
    }
    const user = await userFromResetToken(req.body.token);
    await user.setPassword(password); // also invalidates this link and signs out every existing session
    await user.save({ validateModifiedOnly: true });
    disconnectUserSockets(user._id);
    res.json({ success: true, message: 'Your password has been reset. You can now log in with the new password.' });
  })
);

// ───────────────────────────── Facebook Login ─────────────────────────────

// Its own budget, so a Facebook round trip (start + callback + exchange) doesn't eat into password logins.
const facebookLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many sign-in attempts. Please try again in a few minutes.' },
});

/** GET /api/auth/facebook[?link=<ticket>] - full-page navigation: redirects to Facebook's login dialog. */
router.get(
  '/facebook',
  facebookLimiter,
  asyncHandler(async (req, res) => {
    const { redirect, cookie } = await facebookAuth.startLogin(req, { linkTicket: typeof req.query.link === 'string' ? req.query.link : undefined });
    if (cookie) res.append('Set-Cookie', cookie);
    res.set('Cache-Control', 'no-store').redirect(302, redirect);
  })
);

/** GET /api/auth/facebook/callback?code&state - Facebook redirects here; we redirect back to the web app. */
router.get(
  '/facebook/callback',
  facebookLimiter,
  asyncHandler(async (req, res) => {
    const { redirect, clearCookie } = await facebookAuth.handleCallback(req);
    if (clearCookie) res.append('Set-Cookie', facebookAuth.stateCookie('', 0));
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }).redirect(302, redirect);
  })
);

/** POST /api/auth/exchange { code } - one-time login code (60 s) -> normal session token. */
router.post(
  '/exchange',
  facebookLimiter,
  asyncHandler(async (req, res) => {
    const user = await facebookAuth.exchangeLoginCode(req.body.code);
    res.json(authResponse(user));
  })
);

/** GET /api/auth/facebook/signup?ticket= - name and e-mail from Facebook, to show on the "add your phone" step. */
router.get(
  '/facebook/signup',
  facebookLimiter,
  asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store').json({ success: true, ...(await facebookAuth.signupPreview(req.query.ticket)) });
  })
);

/** POST /api/auth/facebook/complete { ticket, name?, phone } - creates the buyer account and signs in. */
router.post(
  '/facebook/complete',
  facebookLimiter,
  asyncHandler(async (req, res) => {
    const user = await facebookAuth.completeSignup(req.body, { assertCleanDisplayName });
    res.status(201).json({ ...authResponse(user), message: 'Welcome to CustomT!' });
  })
);

/** POST /api/auth/facebook/link - signed-in user starts linking Facebook (returns a 5-minute ticket). */
router.post(
  '/facebook/link',
  protect,
  asyncHandler(async (req, res) => {
    res.json({ success: true, ...(await facebookAuth.createLinkTicket(req.user)) });
  })
);

/** DELETE /api/auth/facebook - unlink (only when the account has a password). */
router.delete(
  '/facebook',
  protect,
  asyncHandler(async (req, res) => {
    const user = await facebookAuth.unlink(req.user._id);
    res.json({ success: true, message: 'Facebook has been unlinked from your account.', user: user.toJSON() });
  })
);

module.exports = router;
