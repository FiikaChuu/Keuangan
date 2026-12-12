import { handlePkceCallback } from '../../../src/utils/supabase/auth-handlers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  return handlePkceCallback(request);
}
