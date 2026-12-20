import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const supabaseUrl = env.VITE_SUPABASE_URL?.trim() ?? '';
const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

function isValidSupabaseUrl(url: string): boolean {
  if (!url || url.includes('your-project-ref')) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isValidAnonKey(key: string): boolean {
  return Boolean(key && !key.includes('your-supabase-anon-key') && key.length > 20);
}

export const isSupabaseConfigured: boolean =
  isValidSupabaseUrl(supabaseUrl) && isValidAnonKey(supabaseAnonKey);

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
