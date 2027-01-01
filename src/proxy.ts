import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

function makeNonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // base64 for CSP nonces
  return Buffer.from(bytes).toString('base64');
}

function isAuthorized(req: NextRequest, password: string) {
  const auth = req.headers.get('authorization') ?? '';
  if (!auth.startsWith('Basic ')) return false;
  try {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const supplied = decoded.slice(decoded.indexOf(':') + 1);
    const a = Buffer.from(supplied);
    const b = Buffer.from(password);
    // Length-equalized XOR compare to avoid a timing oracle.
    let diff = a.length ^ b.length;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      diff |= (a[i % a.length] ?? 0) ^ (b[i % b.length] ?? 0);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

export function proxy(req: NextRequest) {
  // Signature admin/stats pages sit behind basic auth (any username,
  // password = SIG_ADMIN_PASSWORD). No password configured → locked shut.
  const { pathname } = req.nextUrl;
  if (pathname.startsWith('/sig/admin') || pathname.startsWith('/sig/stats')) {
    const password = process.env.SIG_ADMIN_PASSWORD;
    if (!password || !isAuthorized(req, password)) {
      return new NextResponse('Authentication required', {
        status: 401,
        headers: { 'WWW-Authenticate': 'Basic realm="signature-admin"' },
      });
    }
  }

  const nonce = makeNonce();

  // Forward nonce and pathname to server components (layout can read them)
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set('x-csp-nonce', nonce);
  requestHeaders.set('x-pathname', req.nextUrl.pathname);

  // Strict CSP with nonce — allows:
  // - our own scripts ('self') that carry the matching nonce
  // - Vercel Insights & Analytics
  // - Google Analytics endpoints
  // Note: style-src 'unsafe-inline' required for Next.js styled-jsx and Tailwind
  // This is Low risk (styles can't execute code) vs. script-src which is nonce-protected
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''} https://vercel.live https://*.vercel-insights.com https://*.vercel-analytics.com https://www.googletagmanager.com https://www.google-analytics.com https://analytics.google.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https://*.google-analytics.com https://*.googletagmanager.com",
    "font-src 'self' data:",
    "connect-src 'self' https://vercel.live https://*.vercel-insights.com https://*.vercel-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://analytics.google.com https://stats.g.doubleclick.net https://vitals.vercel-insights.com",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    'upgrade-insecure-requests',
  ].join('; ');

  // Next.js reads the nonce from the CSP on the *request* and puts it on its own
  // inline scripts. Without this the browser blocks them in production and the
  // page never becomes interactive. `next start` copies response headers onto
  // the request, so leaving this out only fails once deployed.
  requestHeaders.set('Content-Security-Policy', csp);

  const res = NextResponse.next({ request: { headers: requestHeaders } });
  res.headers.set('Content-Security-Policy', csp);

  // Strict HTTPS transport (HSTS)
  res.headers.set(
    'Strict-Transport-Security',
    'max-age=63072000; includeSubDomains; preload'
  );

  // Referrer policy
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  // Frame protection
  res.headers.set('X-Frame-Options', 'DENY');

  // MIME type sniffing protection
  res.headers.set('X-Content-Type-Options', 'nosniff');

  // Permissions policy (formerly Feature-Policy)
  res.headers.set(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), interest-cohort=()'
  );

  // Legacy XSS auditor — modern guidance is to disable it (it introduced its own
  // XS-Leaks in old browsers); CSP above is the real protection.
  res.headers.set('X-XSS-Protection', '0');

  return res;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - api (API routes)
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     */
    '/((?!api|_next/static|_next/image|favicon.ico).*)',
  ],
};
