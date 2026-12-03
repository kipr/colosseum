import type { RequestHandler } from 'express';

export function csrfProtection(trustedOrigin: string): RequestHandler {
  return (req, res, next) => {
    if (
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      req.method === 'OPTIONS'
    ) {
      return next();
    }

    const origin = req.get('Origin');
    if (origin === trustedOrigin) return next();

    // Fall back only if Origin is absent, never when it is opaque or untrusted.
    if (origin === undefined) {
      const referer = req.get('Referer');
      const url = referer && URL.parse(referer);
      if (
        url &&
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.origin === trustedOrigin
      ) {
        return next();
      }
    }

    res.status(403).json({ error: 'Invalid request origin' });
  };
}
