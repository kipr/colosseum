// Load environment variables FIRST, before any other imports.
// ESM/TS import hoisting would otherwise evaluate connection code before
// dotenv.config() if it lived in this file's body.
import './loadEnv';

import express, { Request, Response, NextFunction } from 'express';
import { Server } from 'http';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import passport from 'passport';
import cors from 'cors';
import path from 'path';
import { setupPassport } from './config/passport';
import { initializeDatabase } from './database/init';
import { getDatabase, getPostgresPool } from './database/connection';
import authRoutes from './routes/auth';
import adminRoutes from './routes/admin';
import scoresheetRoutes from './routes/scoresheet';
import fieldTemplatesRoutes from './routes/fieldTemplates';
import apiRoutes from './routes/api';
import scoresRoutes from './routes/scores';
import chatRoutes from './routes/chat';
import eventsRoutes from './routes/events';
import teamsRoutes from './routes/teams';
import seedingRoutes from './routes/seeding';
import doubleSeedingRoutes from './routes/doubleSeeding';
import bracketsRoutes from './routes/brackets';
import queueRoutes from './routes/queue';
import auditRoutes from './routes/audit';
import documentationScoresRoutes from './routes/documentationScores';
import awardsRoutes from './routes/awards';
import { csrfProtection } from './middleware/csrf';
import { errorHandler } from './middleware/errorHandler';

const app = express();
const PORT = process.env.PORT || 3000;

const isProduction = process.env.NODE_ENV === 'production';
const browserUrl = isProduction
  ? process.env.APP_URL
  : process.env.CLIENT_URL || 'http://localhost:5173';
const browserUrlParsed = browserUrl && URL.parse(browserUrl);
if (
  !browserUrlParsed ||
  (browserUrlParsed.protocol !== 'https:' &&
    (isProduction || browserUrlParsed.protocol !== 'http:'))
) {
  throw new Error(
    isProduction
      ? 'APP_URL must be a valid HTTPS URL in production.'
      : 'CLIENT_URL must be a valid HTTP or HTTPS URL.',
  );
}
const trustedOrigin = browserUrlParsed.origin;

// Keep health checks DB-free by handling them before session/auth middleware.
app.get('/health', (req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Trust Cloud Run's load balancer in production. In development, trust Vite's
// proxy on the same machine, which forwards the browser's Host and client IP.
app.set('trust proxy', isProduction ? 1 : 'loopback');

// Middleware
app.use(
  cors({
    origin: trustedOrigin,
    credentials: true,
  }),
);
// In production, use APP_URL alone rather than relying on ingress to sanitize
// the forwarded host and scheme. Vite replaces those headers in development.
app.use(csrfProtection(trustedOrigin, { allowRequestOrigin: !isProduction }));
// Increase body size limit to 10MB for image uploads (game areas images stored as base64)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Session configuration
const sessionConfig: session.SessionOptions = {
  secret:
    process.env.SESSION_SECRET || 'colosseum-secret-key-change-in-production',
  resave: false,
  saveUninitialized: false,
  proxy: isProduction, // Trust the reverse proxy (Cloud Run)
  cookie: {
    secure: isProduction, // Require HTTPS in production
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  },
};

const PgSession = connectPgSimple(session);
const pgPool = getPostgresPool();
const disableTouch = process.env.SESSION_DISABLE_TOUCH !== 'false';
const pruneIntervalRaw = Number.parseInt(
  process.env.SESSION_PRUNE_INTERVAL_SECONDS || '3600',
  10,
);
const pruneSessionInterval =
  Number.isFinite(pruneIntervalRaw) && pruneIntervalRaw > 0
    ? pruneIntervalRaw
    : false;
sessionConfig.store = new PgSession({
  pool: pgPool,
  tableName: 'session',
  createTableIfMissing: true,
  disableTouch,
  pruneSessionInterval,
});
console.log('Using PostgreSQL session store');
app.use(session(sessionConfig));

// Passport initialization
app.use(passport.initialize());
app.use(passport.session());
setupPassport();

// Activity tracking middleware - updates last_activity for authenticated users
interface UserWithActivity {
  id: number;
  _lastActivityUpdate?: number;
}
app.use(async (req: Request, res: Response, next: NextFunction) => {
  if (req.isAuthenticated() && req.user) {
    const user = req.user as UserWithActivity;
    // Update last activity (throttled to once per minute to reduce DB writes)
    const now = Date.now();
    const lastUpdate = user._lastActivityUpdate || 0;
    if (now - lastUpdate > 60000) {
      // Only update once per minute
      user._lastActivityUpdate = now;
      try {
        const db = await getDatabase();
        await db.run(
          'UPDATE users SET last_activity = CURRENT_TIMESTAMP WHERE id = ?',
          [user.id],
        );
      } catch (error) {
        // Silently fail - don't break requests if activity tracking fails
        console.error('Failed to update last activity:', error);
      }
    }
  }
  next();
});

// Static files - serve React build in production
if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(__dirname, '../client')));
} else {
  // Outside production, Vite serves the React app
  // Keep legacy HTML files for gradual migration
  app.use(express.static(path.join(__dirname, '../../public')));
}
app.use('/static', express.static(path.join(__dirname, '../../static')));
app.use('/images', express.static(path.join(__dirname, '../../static/images')));

// Routes
app.use('/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/scoresheet', scoresheetRoutes);
app.use('/field-templates', fieldTemplatesRoutes);
app.use('/api', apiRoutes);
app.use('/scores', scoresRoutes);
app.use('/chat', chatRoutes);
app.use('/events', eventsRoutes);
app.use('/teams', teamsRoutes);
app.use('/seeding', seedingRoutes);
app.use('/double-seeding', doubleSeedingRoutes);
app.use('/brackets', bracketsRoutes);
app.use('/queue', queueRoutes);
app.use('/audit', auditRoutes);
app.use('/documentation-scores', documentationScoresRoutes);
app.use('/awards', awardsRoutes);

// In production, serve React app for all non-API routes
if (process.env.NODE_ENV === 'production') {
  // These are the React SPA routes - serve index.html for these exact paths
  const spaRoutes = ['/', '/admin', '/judge', '/scoresheet', '/spectator'];

  spaRoutes.forEach((route) => {
    app.get(route, (req: Request, res: Response) => {
      res.sendFile(path.join(__dirname, '../client/index.html'));
    });
  });

  // Catch-all for any other non-API routes (e.g., direct asset requests that miss static)
  app.get('/{*path}', (req: Request, res: Response, next: NextFunction) => {
    // Only serve React for paths that aren't handled by API routes
    const apiPrefixes = [
      '/api/',
      '/auth/',
      '/scoresheet/',
      '/scores/',
      '/chat/',
      '/field-templates/',
      '/events/',
      '/teams/',
      '/seeding/',
      '/brackets/',
      '/queue/',
      '/audit/',
      '/documentation-scores/',
      '/awards/',
      '/health',
    ];
    const isApiRoute = apiPrefixes.some((prefix) =>
      req.path.startsWith(prefix),
    );

    if (!isApiRoute) {
      res.sendFile(path.join(__dirname, '../client/index.html'));
    } else {
      // If it's an API route that wasn't matched, return 404
      next();
    }
  });
}

// Error handling middleware
app.use(errorHandler);

let server: Server | null = null;
const SHUTDOWN_TIMEOUT_MS = 10000;
let isShuttingDown = false;

function shutdown(signal: string, exitCode = 0) {
  if (isShuttingDown) return;
  if (!server) {
    process.exit(exitCode);
    return;
  }
  isShuttingDown = true;
  console.log(`\n${signal} received, shutting down gracefully...`);
  server.close(() => {
    console.log('Server closed');
    process.exit(exitCode);
  });
  setTimeout(() => {
    console.error('Shutdown timeout reached, forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  shutdown('uncaughtException', 1);
});

// Initialize database and start server
async function startServer() {
  try {
    await initializeDatabase();
    server = app.listen(PORT);
    // Express invokes an app.listen() callback even when the bind fails, so the
    // banner has to hang off the socket's own event to stay truthful.
    server.on('listening', () => {
      const timestamp = new Date().toLocaleString('en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
      console.log(`\n🏛️  Colosseum server running on http://localhost:${PORT}`);
      console.log(`⏰  Server started at: ${timestamp}\n`);
    });
    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        console.error(
          `Port ${PORT} is already in use. Another Colosseum server is ` +
            'probably running; stop it or set PORT to a free port.',
        );
      } else {
        console.error('Server error:', error);
      }
      process.exit(1);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();
