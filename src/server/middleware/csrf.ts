import type { Request, RequestHandler } from 'express';

/**
 * Enable this fallback only when any trusted proxy replaces the forwarded host
 * and protocol rather than passing client-supplied values through.
 */
function requestOrigin(req: Request): string | undefined {
  // Anything other than http(s) would serialize to the opaque origin "null".
  if (req.protocol !== 'http' && req.protocol !== 'https') return undefined;
  if (!req.host) return undefined;
  return URL.parse(`${req.protocol}://${req.host}`)?.origin;
}

export function csrfProtection(
  trustedOrigin: string,
  { allowRequestOrigin = false } = {},
): RequestHandler {
  return (req, res, next) => {
    if (
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      req.method === 'OPTIONS'
    ) {
      return next();
    }

    const origin = req.get('Origin');
    const referer = req.get('Referer');
    let source = origin;
    // Fall back only if Origin is absent, never when it is opaque or untrusted.
    if (origin === undefined && referer) {
      const url = URL.parse(referer);
      if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
        source = url.origin;
      }
    }

    const ownOrigin = allowRequestOrigin ? requestOrigin(req) : undefined;
    if (
      source !== undefined &&
      (source === trustedOrigin || source === ownOrigin)
    ) {
      return next();
    }

    const expected =
      ownOrigin && ownOrigin !== trustedOrigin
        ? `${trustedOrigin} or ${ownOrigin}`
        : trustedOrigin;
    // Header values are client-controlled; JSON.stringify quotes them and
    // keeps them on one line.
    console.warn(
      'CSRF: rejected %s %s with Origin %s and Referer %s; expected %s',
      req.method,
      req.path,
      JSON.stringify(origin ?? null),
      JSON.stringify(referer ?? null),
      expected,
    );
    res.status(403).json({ error: 'Invalid request origin' });
  };
}
