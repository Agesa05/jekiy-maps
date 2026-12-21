import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const rawSupabaseUrl = env.VITE_SUPABASE_URL ?? '';
const rawSupabaseAnonKey = env.VITE_SUPABASE_ANON_KEY ?? '';

const SUPABASE_SERVICE_PATH_REGEX =
  /\/(?:rest|auth|storage|functions|realtime)\/v\d+(?:\/.*)?$/i;

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function normalizeSupabaseUrl(
  rawUrl: string
): { url: string; warning?: string } | null {
  const cleaned = stripWrappingQuotes(rawUrl);
  if (!cleaned || cleaned.includes('your-project-ref')) return null;

  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }

    const originalPath = parsed.pathname;
    const hasServiceSubpath = SUPABASE_SERVICE_PATH_REGEX.test(originalPath);
    const normalizedPath = hasServiceSubpath
      ? originalPath.replace(SUPABASE_SERVICE_PATH_REGEX, '')
      : originalPath.replace(/\/+$/, '');

    const cleanBase = `${parsed.origin}${normalizedPath}`.replace(/\/+$/, '');
    const hadExtraQueryOrHash = Boolean(parsed.search || parsed.hash);

    if (hasServiceSubpath || hadExtraQueryOrHash) {
      return {
        url: cleanBase,
        warning:
          'VITE_SUPABASE_URL mengandung path/query/hash tambahan. Pastikan hanya diisi base URL proyek (contoh: https://<project-ref>.supabase.co) tanpa /rest/v1 atau /auth/v1.',
      };
    }

    return { url: cleanBase };
  } catch {
    return null;
  }
}

function isValidAnonKey(key: string): boolean {
  return Boolean(key && !key.includes('your-supabase-anon-key') && key.length > 20);
}

const normalizedUrlResult = normalizeSupabaseUrl(rawSupabaseUrl);
const supabaseUrl = normalizedUrlResult?.url ?? '';
const supabaseAnonKey = stripWrappingQuotes(rawSupabaseAnonKey);

if (normalizedUrlResult?.warning && typeof console !== 'undefined') {
  console.warn(`[JEKIY Supabase] ${normalizedUrlResult.warning}`);
}

export const isSupabaseConfigured: boolean =
  Boolean(normalizedUrlResult) && isValidAnonKey(supabaseAnonKey);

/**
 * Browser-safe Supabase client using ONLY the public anon key.
 * Never store or reference service_role keys in frontend code.
 */
export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

export function requireSupabaseClient(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      'Konfigurasi Supabase belum tersedia di environment aplikasi (VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY).'
    );
  }
  return supabase;
}
