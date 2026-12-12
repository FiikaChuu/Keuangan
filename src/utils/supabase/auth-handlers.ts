import { NextResponse } from 'next/server';
import { createSupabaseServerClient } from './server';
import { isSupportedEmailOtpType, sanitizeNextPath, type SupportedEmailOtpType } from './routes';

type AuthExchangeClient = {
  auth: {
    exchangeCodeForSession: (code: string) => Promise<{ error: unknown | null }>;
    verifyOtp: (params: {
      type: SupportedEmailOtpType;
      token_hash: string;
    }) => Promise<{ error: unknown | null }>;
  };
};

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-cache, no-store, must-revalidate, max-age=0',
  Pragma: 'no-cache',
  Expires: '0',
};

function redirectNoStore(destination: string, requestUrl: string) {
  const response = NextResponse.redirect(new URL(destination, requestUrl), 303);
  for (const [k, v] of Object.entries(NO_STORE_HEADERS)) {
    response.headers.set(k, v);
  }
  return response;
}

export async function handlePkceCallback(
  request: Request,
  clientFactory: () => Promise<AuthExchangeClient | null> = createSupabaseServerClient,
): Promise<NextResponse> {
  const url = new URL(request.url);
  const code = url.searchParams.get('code');
  const type = url.searchParams.get('type');
  const next = sanitizeNextPath(url.searchParams.get('next'), '/');

  if (!code) {
    return redirectNoStore('/login?auth_error=missing_code', request.url);
  }

  const supabase = await clientFactory();
  if (!supabase) {
    return redirectNoStore('/login?auth_error=not_configured', request.url);
  }

  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) {
    return redirectNoStore('/login?auth_error=callback_failed', request.url);
  }

  const target = type === 'recovery' || type === 'invite' ? '/update-password' : next;
  return redirectNoStore(target, request.url);
}

export async function handleEmailOtpConfirm(
  request: Request,
  clientFactory: () => Promise<AuthExchangeClient | null> = createSupabaseServerClient,
): Promise<NextResponse> {
  const url = new URL(request.url);
  const tokenHash = url.searchParams.get('token_hash');
  const type = url.searchParams.get('type');
  const next = sanitizeNextPath(url.searchParams.get('next'), '/');

  if (!tokenHash || !isSupportedEmailOtpType(type)) {
    return redirectNoStore('/login?auth_error=invalid_link', request.url);
  }

  const supabase = await clientFactory();
  if (!supabase) {
    return redirectNoStore('/login?auth_error=not_configured', request.url);
  }

  const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (error) {
    return redirectNoStore('/login?auth_error=otp_expired', request.url);
  }

  const target = type === 'recovery' || type === 'invite' ? '/update-password' : next;
  return redirectNoStore(target, request.url);
}
