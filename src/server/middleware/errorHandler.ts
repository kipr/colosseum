import { Request, Response, NextFunction } from 'express';

interface HttpError extends Error {
  status?: number;
  statusCode?: number;
  expose?: boolean;
}

/**
 * Final Express error handler. Express 5 forwards rejected async route
 * handlers here, so routes only need their own catch when they map an error
 * to a specific 4xx response.
 *
 * Client errors that are marked safe to expose (e.g. body-parser's malformed
 * JSON or oversized payload) keep their status and message. A route param that
 * fails to percent-decode becomes a 400 with a fixed message. Everything else
 * becomes a generic 500 so database or internal error text never reaches the
 * client.
 */
export function errorHandler(
  err: HttpError,
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (res.headersSent) {
    next(err);
    return;
  }

  const status = err.status ?? err.statusCode;
  if (
    err.expose === true &&
    typeof status === 'number' &&
    status >= 400 &&
    status < 500
  ) {
    res.status(status).json({ error: err.message });
    return;
  }

  // Express's router marks a route param it cannot percent-decode as a 400
  // URIError but does not set `expose`. Its message echoes the raw param, so
  // reply with a fixed message instead.
  if (err instanceof URIError && status === 400) {
    res.status(400).json({ error: 'Malformed URL' });
    return;
  }

  // The query string is left out of the log because it can carry secrets,
  // such as the OAuth authorization code on /auth/google/callback. `err` is
  // passed after the format specifiers so Node inspects it in full.
  const path = req.originalUrl.split('?', 1)[0];
  console.error('Unhandled error on %s %s:', req.method, path, err);
  res.status(500).json({ error: 'Internal server error' });
}
