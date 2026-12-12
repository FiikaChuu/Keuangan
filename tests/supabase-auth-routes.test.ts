import test from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import {
  PROTECTED_APP_PATHS,
  isSupabaseConfigured,
  resolveProxyRouteDecision,
  sanitizeNextPath,
} from '../src/utils/supabase/routes';
import { handleEmailOtpConfirm, handlePkceCallback } from '../src/utils/supabase/auth-handlers';
import { updateSessionAndGuardRoutes } from '../src/utils/supabase/proxy';

test('sanitizeNextPath blocks open redirects and auth loops while preserving valid internal destinations', () => {
  assert.equal(sanitizeNextPath('/dompet'), '/dompet');
  assert.equal(sanitizeNextPath('/expenses#laporan'), '/expenses#laporan');
  assert.equal(sanitizeNextPath('/?share=1234'), '/?share=1234');
  assert.equal(sanitizeNextPath('https://evil.example/phish'), '/');
  assert.equal(sanitizeNextPath('//evil.example/phish'), '/');
  assert.equal(sanitizeNextPath('/\\evil.example/phish'), '/');
  assert.equal(sanitizeNextPath('javascript:alert(1)'), '/');
  assert.equal(sanitizeNextPath('/login'), '/');
  assert.equal(sanitizeNextPath('/login?next=/dompet'), '/');
  assert.equal(sanitizeNextPath('/auth/callback?code=abc'), '/');
  assert.equal(sanitizeNextPath('/auth/confirm?token_hash=abc&type=signup'), '/');
  assert.equal(sanitizeNextPath(''), '/');
  assert.equal(sanitizeNextPath(null), '/');
});

test('isSupabaseConfigured rejects placeholders and secret keys in public config', () => {
  assert.equal(
    isSupabaseConfigured('https://YOUR-PROJECT.supabase.co', 'sb_publishable_abc'),
    false,
  );
  assert.equal(
    isSupabaseConfigured('https://nmrhkwrqrhailwgzlfkc.supabase.co', 'YOUR-PUBLISHABLE-KEY'),
    false,
  );
  assert.equal(
    isSupabaseConfigured('https://nmrhkwrqrhailwgzlfkc.supabase.co', 'sb_secret_leaked'),
    false,
  );
  assert.equal(
    isSupabaseConfigured('https://nmrhkwrqrhailwgzlfkc.supabase.co', 'sb_publishable_valid'),
    true,
  );
});

test('resolveProxyRouteDecision protects every app route when unauthenticated and preserves next destination', () => {
  for (const path of PROTECTED_APP_PATHS) {
    const decision = resolveProxyRouteDecision({
      pathname: path,
      search: '',
      hasVerifiedClaims: false,
      demoMode: false,
      supabaseConfigured: true,
    });
    assert.equal(decision.action, 'redirect', `expected ${path} to redirect when unauthenticated`);
    if (path === '/') {
      assert.equal(decision.destination, '/login');
    } else {
      assert.equal(decision.destination, `/login?next=${encodeURIComponent(path)}`);
    }
  }

  // Unauthenticated /login is allowed
  assert.deepEqual(
    resolveProxyRouteDecision({
      pathname: '/login',
      search: '?next=%2Fdompet',
      hasVerifiedClaims: false,
      demoMode: false,
      supabaseConfigured: true,
    }),
    { action: 'allow' },
  );

  // Authenticated /login redirects to sanitized next path
  assert.deepEqual(
    resolveProxyRouteDecision({
      pathname: '/login',
      search: '?next=%2Fsettings',
      hasVerifiedClaims: true,
      demoMode: false,
      supabaseConfigured: true,
    }),
    { action: 'redirect', destination: '/settings' },
  );

  // Authenticated /login blocks open redirect in next param
  assert.deepEqual(
    resolveProxyRouteDecision({
      pathname: '/login',
      search: '?next=%2F%2Fevil.example',
      hasVerifiedClaims: true,
      demoMode: false,
      supabaseConfigured: true,
    }),
    { action: 'redirect', destination: '/' },
  );

  // Root PKCE code or email OTP links automatically forward to server exchange endpoints
  assert.deepEqual(
    resolveProxyRouteDecision({
      pathname: '/',
      search: '?code=pkce-auth-code',
      hasVerifiedClaims: false,
      demoMode: false,
      supabaseConfigured: true,
    }),
    { action: 'redirect', destination: '/auth/callback?code=pkce-auth-code' },
  );
  assert.deepEqual(
    resolveProxyRouteDecision({
      pathname: '/',
      search: '?token_hash=otp123&type=invite',
      hasVerifiedClaims: false,
      demoMode: false,
      supabaseConfigured: true,
    }),
    { action: 'redirect', destination: '/auth/confirm?token_hash=otp123&type=invite' },
  );

  // Demo mode bypasses auth redirects
  assert.deepEqual(
    resolveProxyRouteDecision({
      pathname: '/dompet',
      search: '',
      hasVerifiedClaims: false,
      demoMode: true,
      supabaseConfigured: true,
    }),
    { action: 'allow' },
  );
});

test('Next.js Proxy enforces getClaims() verification, blocks forged cookies, and preserves CSP + no-store headers', async () => {
  const originalFetch = globalThis.fetch;
  const envBackup = {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    demo: process.env.SKYWALLET_DEMO,
  };
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://proxy-test.supabase.co';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test_key';
  process.env.SKYWALLET_DEMO = 'false';

  globalThis.fetch = async () => Response.json({ message: 'Invalid JWT' }, { status: 401 });

  try {
    // 1. Unauthenticated request without cookies -> 307 to /login?next=%2Fdompet
    const unauthReq = new NextRequest('https://skywallet.example/dompet');
    const unauthRes = await updateSessionAndGuardRoutes(unauthReq, {
      nonce: 'test-nonce',
      csp: "default-src 'self'",
    });
    assert.equal(unauthRes.status, 307);
    assert.equal(
      unauthRes.headers.get('location'),
      'https://skywallet.example/login?next=%2Fdompet',
    );
    assert.equal(unauthRes.headers.get('content-security-policy'), "default-src 'self'");
    assert.match(unauthRes.headers.get('cache-control') ?? '', /no-store/);

    // 2. Forged/expired session cookie -> getClaims() fails -> still redirected to /login
    const forgedPayload = Buffer.from(
      JSON.stringify({
        access_token:
          'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhdHRhY2tlciIsImV4cCI6OTk5OTk5OTk5OX0.forged',
        refresh_token: 'forged-refresh',
      }),
    ).toString('base64url');
    const forgedReq = new NextRequest('https://skywallet.example/settings', {
      headers: { cookie: `sb-proxy-test-auth-token=base64-${forgedPayload}` },
    });
    const forgedRes = await updateSessionAndGuardRoutes(forgedReq, {
      nonce: 'test-nonce',
      csp: "default-src 'self'",
    });
    assert.equal(forgedRes.status, 307);
    assert.equal(
      forgedRes.headers.get('location'),
      'https://skywallet.example/login?next=%2Fsettings',
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (envBackup.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = envBackup.url;
    if (envBackup.key === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = envBackup.key;
    if (envBackup.demo === undefined) delete process.env.SKYWALLET_DEMO;
    else process.env.SKYWALLET_DEMO = envBackup.demo;
  }
});

test('PKCE /auth/callback and OTP /auth/confirm routes exchange sessions safely and guard redirects', async () => {
  let exchangedCode = '';
  let verifiedOtp: { type: string; token_hash: string } | null = null;
  let shouldFail = false;

  const mockFactory = async () => ({
    auth: {
      exchangeCodeForSession: async (code: string) => {
        exchangedCode = code;
        return { error: shouldFail ? new Error('invalid code') : null };
      },
      verifyOtp: async (params: { type: string; token_hash: string }) => {
        verifiedOtp = params;
        return { error: shouldFail ? new Error('expired otp') : null };
      },
    },
  });

  // PKCE normal sign-in with valid next path
  const okCallback = await handlePkceCallback(
    new Request('https://skywallet.example/auth/callback?code=valid-code&next=%2Fdompet'),
    mockFactory,
  );
  assert.equal(exchangedCode, 'valid-code');
  assert.equal(okCallback.status, 303);
  assert.equal(okCallback.headers.get('location'), 'https://skywallet.example/dompet');
  assert.match(okCallback.headers.get('cache-control') ?? '', /no-store/);

  // PKCE recovery flow forces /update-password
  const recoveryCallback = await handlePkceCallback(
    new Request(
      'https://skywallet.example/auth/callback?code=rec-code&type=recovery&next=%2F%2Fevil.com',
    ),
    mockFactory,
  );
  assert.equal(
    recoveryCallback.headers.get('location'),
    'https://skywallet.example/update-password',
  );

  // PKCE failure routes to /login?auth_error=callback_failed
  shouldFail = true;
  const badCallback = await handlePkceCallback(
    new Request('https://skywallet.example/auth/callback?code=expired'),
    mockFactory,
  );
  assert.equal(
    badCallback.headers.get('location'),
    'https://skywallet.example/login?auth_error=callback_failed',
  );

  // Email OTP invite verification routes to /update-password
  shouldFail = false;
  const inviteConfirm = await handleEmailOtpConfirm(
    new Request('https://skywallet.example/auth/confirm?token_hash=hash123&type=invite'),
    mockFactory,
  );
  assert.deepEqual(verifiedOtp, { type: 'invite', token_hash: 'hash123' });
  assert.equal(inviteConfirm.headers.get('location'), 'https://skywallet.example/update-password');

  // Email OTP signup with malicious next falls back to /
  const signupConfirm = await handleEmailOtpConfirm(
    new Request(
      'https://skywallet.example/auth/confirm?token_hash=hash456&type=signup&next=https://evil.com',
    ),
    mockFactory,
  );
  assert.equal(signupConfirm.headers.get('location'), 'https://skywallet.example/');
});
