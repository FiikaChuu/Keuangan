import type { NextRequest } from 'next/server';
import { updateSessionAndGuardRoutes } from './src/utils/supabase/proxy';

export async function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  let connect = '';
  try {
    const u = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '');
    connect = `${u.origin} ${u.origin.replace('https:', 'wss:')}`;
  } catch {
    /* setup screen */
  }
  const policy = `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' ${connect}; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
  return updateSessionAndGuardRoutes(request, { nonce, csp: policy });
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|design|icon|icons|sw.js|manifest|favicon).*)'],
};
