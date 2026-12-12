import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const envPath = join(process.cwd(), '.env.local');
const env = { ...process.env };

if (existsSync(envPath)) {
  for (const raw of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line
      .slice(eq + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
    if (!(key in env)) env[key] = val;
  }
}

const checks = [];
const record = (ok, label, detail) => checks.push({ ok, label, detail });

record(
  existsSync(envPath),
  'Berkas .env.local',
  existsSync(envPath) ? 'Tersedia di root project.' : 'Belum ada. Salin dari .env.example.',
);

for (const forbidden of ['NEXT_PUBLIC_GEMINI_API_KEY', 'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY']) {
  if (env[forbidden]) {
    record(
      false,
      `Keamanan ${forbidden}`,
      'Jangan pernah mengekspos secret server dengan awalan NEXT_PUBLIC_.',
    );
  }
}

const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? '';
const supabaseKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? '';
const geminiKey = env.GEMINI_API_KEY?.trim() ?? '';
const geminiModel = env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';

const isPlaceholder = (v) =>
  !v ||
  /YOUR-PROJECT|YOUR-PUBLISHABLE-KEY|YOUR-GOOGLE-AI-STUDIO-KEY|ISI_MILIK_ANDA|ISI_KUNCI/i.test(v);

const validUrl = (() => {
  try {
    const u = new URL(supabaseUrl);
    return u.protocol === 'https:' && !isPlaceholder(supabaseUrl);
  } catch {
    return false;
  }
})();

record(
  validUrl,
  'NEXT_PUBLIC_SUPABASE_URL',
  validUrl
    ? `Valid (${new URL(supabaseUrl).host})`
    : 'Masih placeholder atau bukan URL HTTPS valid.',
);

const secretLookingInPublic = /^sb_secret_|service_role/i.test(supabaseKey);
record(
  !isPlaceholder(supabaseKey) && !secretLookingInPublic,
  'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY',
  secretLookingInPublic
    ? 'BERBAHAYA: terdeteksi secret/service_role key pada variabel publik!'
    : !isPlaceholder(supabaseKey)
      ? 'Terisi (format kunci publik).'
      : 'Masih placeholder.',
);

record(
  !isPlaceholder(geminiKey),
  'GEMINI_API_KEY',
  !isPlaceholder(geminiKey) ? 'Terisi (khusus server).' : 'Masih placeholder.',
);

const validModel = /^[a-z0-9][a-z0-9.-]{1,63}$/.test(geminiModel);
record(
  validModel,
  'Model Gemini OCR',
  validModel ? `Target model: ${geminiModel}` : 'Format GEMINI_MODEL tidak valid.',
);

if (validUrl && !isPlaceholder(supabaseKey) && !secretLookingInPublic) {
  try {
    const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/settings`, {
      headers: { apikey: supabaseKey },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const settings = await res.json().catch(() => ({}));
      const signupOff = settings?.disable_signup === true || settings?.external?.email === true;
      record(
        true,
        'Koneksi Supabase Auth',
        `Terhubung (HTTP ${res.status}${settings?.disable_signup === true ? ' · public signup terkunci' : ' · periksa Allow new users to sign up di dashboard'}).`,
      );
      void signupOff;
    } else {
      record(
        false,
        'Koneksi Supabase Auth',
        `Gagal verifikasi kunci/project (HTTP ${res.status}).`,
      );
    }
  } catch {
    record(false, 'Koneksi Supabase Auth', 'Tidak dapat menghubungi endpoint Supabase.');
  }
}

if (!isPlaceholder(geminiKey) && validModel) {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}`,
      {
        headers: { 'x-goog-api-key': geminiKey },
        signal: AbortSignal.timeout(8000),
      },
    );
    record(
      res.ok,
      `Akses Gemini (${geminiModel})`,
      res.ok
        ? 'Terhubung & model tersedia untuk API key ini.'
        : `Gagal mengakses model (HTTP ${res.status}). Periksa API key atau GEMINI_MODEL.`,
    );
  } catch {
    record(false, `Akses Gemini (${geminiModel})`, 'Tidak dapat menghubungi endpoint Google AI.');
  }
}

console.log('\n=== Audit Kesiapan Environment SkyWallet ===');
for (const item of checks) {
  console.log(`${item.ok ? '[OK]  ' : '[TODO]'} ${item.label}: ${item.detail}`);
}
const failed = checks.filter((c) => !c.ok).length;
console.log(
  failed === 0
    ? '\nSemua konfigurasi live siap digunakan!\n'
    : `\nMasih ada ${failed} poin konfigurasi yang perlu diisi di .env.local.\n`,
);
process.exitCode = failed === 0 ? 0 : 1;
