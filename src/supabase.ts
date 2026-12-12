import { createSupabaseBrowserClient } from './utils/supabase/client';

// Capture invitation/recovery mode from either server callback route (/update-password)
// or legacy URL hash fragments before the SDK consumes them.
export function detectAuthRecoveryMode(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.pathname.replace(/\/$/, '') === '/update-password') return true;
  if (new URLSearchParams(window.location.search).get('recovery') === '1') return true;
  return /type=(recovery|invite)/.test(window.location.hash);
}

export const initialAuthRecovery = detectAuthRecoveryMode();
export const supabase = createSupabaseBrowserClient();
