import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * CSP Middleware (issue #645).
 *
 * Generates a cryptographically random nonce for each request and injects a
 * strict Content-Security-Policy header with `script-src` and `style-src`
 * allowing only `self`, the generated nonce, and `strict-dynamic` for
 * trusted scripts. The nonce is also exposed via a custom header
 * `x-csp-nonce` so that client-side components can apply it to inline
 * scripts/styles if needed.
 *
 * The policy is strict: no `unsafe-inline`, no `unsafe-eval`, no `data:` or
 * `blob:` unless explicitly required. `strict-dynamic` allows trusted
 * scripts to load further scripts without additional nonces.
 */
export function middleware(request: NextRequest) {
  // Generate a cryptographically random nonce (16 bytes = 128 bits)
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = Buffer.from(nonceBytes).toString("base64");

  // Build a strict CSP with nonce-based script/style allowances.
  // `strict-dynamic` allows scripts loaded by a nonce'd script to execute
  // without their own nonce, but only if they are loaded via a trusted script.
  const cspHeader = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'nonce-${nonce}'`,
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self' https: wss:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

  const response = NextResponse.next();

  // Set the CSP header
  response.headers.set("Content-Security-Policy", cspHeader);

  // Expose the nonce to client-side code via a custom header (readable by JS)
  response.headers.set("x-csp-nonce", nonce);

  return response;
}

// Match all routes except static assets and API routes that don't need CSP
export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public folder files
     * - api routes (they may have their own CSP or none)
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.png$|.*\\.jpg$|.*\\.svg$|.*\\.ico$|api/).*)",
  ],
};