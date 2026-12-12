export const PROTECTED_APP_PATHS = [
  '/',
  '/dompet',
  '/expenses',
  '/reports',
  '/rencana-uang',
  '/ruang-bersama',
  '/settings',
  '/update-password',
] as const;

export const PUBLIC_AUTH_PATHS = ['/login', '/auth/callback', '/auth/confirm'] as const;

const VALID_OTP_TYPES = new Set([
  'signup',
  'invite',
  'magiclink',
  'recovery',
  'email_change',
  'email',
]);

export type SupportedEmailOtpType =
  'signup' | 'invite' | 'magiclink' | 'recovery' | 'email_change' | 'email';

export function isSupportedEmailOtpType(value: string | null): value is SupportedEmailOtpType {
  return Boolean(value && VALID_OTP_TYPES.has(value));
}

export function isSupabaseConfigured(
  url = process.env.NEXT_PUBLIC_SUPABASE_URL,
  publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
): boolean {
  if (!url || !publishableKey) return false;
  if (
    url.includes('YOUR-PROJECT') ||
    publishableKey.includes('YOUR-PUBLISHABLE-KEY') ||
    publishableKey.startsWith('sb_secret_')
  )
    return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isPublicAuthPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/$/, '') || '/';
  return (PUBLIC_AUTH_PATHS as readonly string[]).includes(normalized);
}

/**
 * Prevents open-redirect attacks on `?next=` parameters after sign-in or PKCE/OTP callbacks.
 * Allows only same-origin relative app paths starting with a single `/` and never `/login` or `/auth/*`.
 */
export function sanitizeNextPath(next: string | null | undefined, fallback = '/'): string {
  if (!next || typeof next !== 'string') return fallback;
  const trimmed = next.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  try {
    const base = 'https://skywallet.internal';
    const parsed = new URL(trimmed, base);
    if (parsed.origin !== base) return fallback;
    const cleanPath = parsed.pathname.replace(/\/$/, '') || '/';
    if (cleanPath === '/login' || cleanPath.startsWith('/auth/')) return fallback;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}

export type RouteGuardInput = {
  pathname: string;
  search: string;
  hasVerifiedClaims: boolean;
  demoMode: boolean;
  supabaseConfigured: boolean;
};

export type RouteGuardDecision = { action: 'allow' } | { action: 'redirect'; destination: string };

export function resolveProxyRouteDecision(input: RouteGuardInput): RouteGuardDecision {
  if (input.demoMode || !input.supabaseConfigured) {
    return { action: 'allow' };
  }

  const normalized = input.pathname.replace(/\/$/, '') || '/';
  const params = new URLSearchParams(input.search);

  // Catch root/non-callback PKCE or OTP links (e.g. Supabase Dashboard default Invite redirect to Site URL)
  if (!normalized.startsWith('/auth/')) {
    const code = params.get('code');
    if (code) {
      return { action: 'redirect', destination: `/auth/callback${input.search}` };
    }
    const tokenHash = params.get('token_hash');
    const otpType = params.get('type');
    if (tokenHash && isSupportedEmailOtpType(otpType)) {
      return { action: 'redirect', destination: `/auth/confirm${input.search}` };
    }
  }

  if (normalized.startsWith('/auth/')) {
    return { action: 'allow' };
  }

  if (!input.hasVerifiedClaims) {
    if (normalized === '/login') {
      return { action: 'allow' };
    }
    const target = `${normalized}${input.search}`;
    const loginUrl =
      target === '/'
        ? '/login'
        : `/login?next=${encodeURIComponent(sanitizeNextPath(target, '/'))}`;
    return { action: 'redirect', destination: loginUrl };
  }

  if (normalized === '/login') {
    const recovery = params.get('recovery') === '1';
    if (recovery) {
      return { action: 'redirect', destination: '/update-password' };
    }
    return { action: 'redirect', destination: sanitizeNextPath(params.get('next'), '/') };
  }

  return { action: 'allow' };
}
