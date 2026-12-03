/**
 * CustomT API server
 * Express REST API + Socket.IO real-time reverse auction engine on a single HTTP server.
 */
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const { config, assertRequiredEnv } = require('./config/env');
const { connectDB, disconnectDB } = require('./config/db');
require('./models');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const realtime = require('./services/realtime');
const { registerSocketHandlers } = require('./sockets');
const { startAuctionScheduler, stopAuctionScheduler } = require('./services/auctionService');
const { startRetentionScheduler, stopRetentionScheduler } = require('./services/kybService');
const { flagLostPostPhotos } = require('./services/feedService');

const authRoutes = require('./routes/authRoutes');
const rfqRoutes = require('./routes/rfqRoutes');
const orderRoutes = require('./routes/orderRoutes');
const vendorRoutes = require('./routes/vendorRoutes');
const adminRoutes = require('./routes/adminRoutes');
const metaRoutes = require('./routes/metaRoutes');
const uploadRoutes = require('./routes/uploadRoutes');
const postRoutes = require('./routes/postRoutes');
const storefrontRoutes = require('./routes/storefrontRoutes');
const kybRoutes = require('./routes/kybRoutes');
const adminKybRoutes = require('./routes/adminKybRoutes');
const uploadFiles = require('./routes/uploadFiles');

/** Browser origins allowed to call the API: the web frontends (CLIENT_URL) and the Android app. */
const allowedOrigins = () => [...config.clientUrls, ...config.nativeAppOrigins];

function corsOrigin(origin, callback) {
  // Allow same-origin / server-to-server requests (no Origin header) and configured frontends.
  if (!origin || allowedOrigins().includes(origin)) return callback(null, true);
  return callback(new Error(`Origin ${origin} is not allowed by CORS`));
}

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  // Uploaded images: public files with their own open CORS header and a database fallback (routes/uploadFiles.js).
  app.use('/uploads', uploadFiles);
  app.use(cors({ origin: corsOrigin, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  if (config.nodeEnv !== 'test') app.use(morgan(config.isProduction ? 'combined' : 'dev'));

  app.use(
    '/api',
    rateLimit({
      windowMs: 60 * 1000,
      limit: config.rateLimits.apiPerMinute, // API_RATE_LIMIT_PER_MIN, default 600
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { success: false, message: 'Too many requests, please slow down.' },
    })
  );

  app.get('/', (_req, res) => res.json({ success: true, service: 'CustomT API', docs: '/api/meta/catalog', health: '/api/health' }));
  app.use('/api/meta', metaRoutes);
  app.get('/api/health', metaRoutes.health);
  app.use('/api/auth', authRoutes);
  app.use('/api/rfqs', rfqRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/vendor', vendorRoutes);
  app.use('/api/admin/vendor-applications', adminKybRoutes); // before /api/admin so its router handles these paths
  app.use('/api/admin', adminRoutes);
  app.use('/api/uploads', uploadRoutes);
  app.use('/api/posts', postRoutes);
  app.use('/api/vendors', storefrontRoutes);
  app.use('/api/kyb', kybRoutes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

function createRealtimeServer(app) {
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: allowedOrigins(), credentials: true },
    pingInterval: 20000,
    pingTimeout: 20000,
  });
  realtime.setIO(io);
  registerSocketHandlers(io);
  return { server, io };
}

async function start() {
  assertRequiredEnv();
  await connectDB(config.mongoUri);

  const app = createApp();
  const { server, io } = createRealtimeServer(app);

  server.listen(config.port, () => {
    // eslint-disable-next-line no-console
    console.log(`[server] CustomT API + Socket.IO listening on port ${config.port} (${config.nodeEnv})`);
    // eslint-disable-next-line no-console
    console.log(`[server] Allowed client origins: ${allowedOrigins().join(', ')}`);
  });

  startAuctionScheduler();
  startRetentionScheduler();
  // Hide posts whose photos were all lost before uploads were kept in MongoDB (runs once, in the background).
  flagLostPostPhotos()
    .then((n) => n && console.log(`[feed] ${n} post(s) hidden from buyers until their photos are replaced`)) // eslint-disable-line no-console
    .catch((err) => console.error('[feed] photo check failed:', err.message)); // eslint-disable-line no-console

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    // eslint-disable-next-line no-console
    console.log(`[server] ${signal} received - shutting down gracefully`);
    stopAuctionScheduler();
    stopRetentionScheduler();
    io.close();
    server.close(async () => {
      await disconnectDB();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    // eslint-disable-next-line no-console
    console.error('[server] Unhandled promise rejection:', reason);
  });

  return { app, server, io };
}

if (require.main === module) {
  start().catch((err) => {
    // eslint-disable-next-line no-console
    console.error('[server] Failed to start:', err.isDbConnectionError ? `could not connect to MongoDB\n${err.message}` : err);
    process.exit(1);
  });
}

module.exports = { createApp, createRealtimeServer, start };
