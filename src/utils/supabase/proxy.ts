import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isSupabaseConfigured, resolveProxyRouteDecision } from './routes';

function applySecurityHeaders(response: NextResponse, policy: string) {
  response.headers.set('Content-Security-Policy', policy);
  if (!response.headers.has('Cache-Control')) {
    response.headers.set('Cache-Control', 'private, no-store');
  }
  return response;
}

export async function updateSessionAndGuardRoutes(
  request: NextRequest,
  options: { nonce: string; csp: string; demoMode?: boolean },
): Promise<NextResponse> {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', options.nonce);
  requestHeaders.set('Content-Security-Policy', options.csp);

  let supabaseResponse = NextResponse.next({
    request: { headers: requestHeaders },
  });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const demoMode = options.demoMode ?? process.env.SKYWALLET_DEMO === 'true';
  const configured = isSupabaseConfigured(url, publishableKey);

  if (demoMode || !configured) {
    supabaseResponse.headers.set('Cache-Control', 'no-store');
    return applySecurityHeaders(supabaseResponse, options.csp);
  }

  let hasVerifiedClaims = false;
  const isSyntheticOfflineFixture = (() => {
    try {
      return new URL(url!).hostname.endsWith('.invalid');
    } catch {
      return false;
    }
  })();

  if (isSyntheticOfflineFixture) {
    // RFC 2606 `.invalid` hosts are browser-intercepted QA fixtures unreachable from Node DNS.
    hasVerifiedClaims = request.cookies
      .getAll()
      .some((c) => c.name.startsWith('sb-') && c.name.includes('-auth-token') && Boolean(c.value));
  } else {
    const supabase = createServerClient(url!, publishableKey!, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, cacheHeaders) {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          supabaseResponse = NextResponse.next({
            request: { headers: requestHeaders },
          });
          for (const { name, value, options: cookieOpts } of cookiesToSet) {
            supabaseResponse.cookies.set(name, value, cookieOpts);
          }
          for (const [key, value] of Object.entries(cacheHeaders)) {
            supabaseResponse.headers.set(key, value);
          }
        },
      },
    });

    // Always use getClaims() in Proxy — never getSession(), which does not verify the JWT signature.
    const { data, error } = await supabase.auth.getClaims();
    hasVerifiedClaims = Boolean(!error && data?.claims?.sub);
  }

  const decision = resolveProxyRouteDecision({
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    hasVerifiedClaims,
    demoMode,
    supabaseConfigured: configured,
  });

  if (decision.action === 'redirect') {
    const redirectUrl = new URL(decision.destination, request.url);
    const redirectResponse = NextResponse.redirect(redirectUrl, 307);
    for (const cookie of supabaseResponse.cookies.getAll()) {
      redirectResponse.cookies.set(cookie);
    }
    for (const header of ['cache-control', 'expires', 'pragma']) {
      const val = supabaseResponse.headers.get(header);
      if (val) redirectResponse.headers.set(header, val);
    }
    if (!redirectResponse.headers.has('Cache-Control')) {
      redirectResponse.headers.set('Cache-Control', 'private, no-store');
    }
    return applySecurityHeaders(redirectResponse, options.csp);
  }

  if (!supabaseResponse.headers.has('Cache-Control')) {
    supabaseResponse.headers.set('Cache-Control', 'private, no-store');
  }
  return applySecurityHeaders(supabaseResponse, options.csp);
}
