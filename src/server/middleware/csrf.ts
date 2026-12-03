import type { Request, RequestHandler } from 'express';

/**
 * The origin the browser sent this request to: protocol plus Host, or plus
 * X-Forwarded-Host/-Proto when Express's "trust proxy" trusts the immediate
 * peer (Vite's dev proxy, Cloud Run's front end).
 *
 * Trusting these headers is safe for a CSRF check. A browser sets Host from
 * the URL it targets, and a cross-site page cannot add X-Forwarded-* headers
 * without a CORS preflight, which the server's CORS policy refuses for foreign
 * origins. Only non-browser clients can forge them, and those are not CSRF.
 */
function requestOrigin(req: Request): string | undefined {
  // Anything other than http(s) would serialize to the opaque origin "null".
  if (req.protocol !== 'http' && req.protocol !== 'https') return undefined;
  if (!req.host) return undefined;
  return URL.parse(`${req.protocol}://${req.host}`)?.origin;
}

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
    const referer = req.get('Referer');
    let source = origin;
    // Fall back only if Origin is absent, never when it is opaque or untrusted.
    if (origin === undefined && referer) {
      const url = URL.parse(referer);
      if (url && (url.protocol === 'http:' || url.protocol === 'https:')) {
        source = url.origin;
      }
    }

    const ownOrigin = requestOrigin(req);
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
