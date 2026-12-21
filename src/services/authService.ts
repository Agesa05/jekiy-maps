import type { AuthError, Session, User } from '@supabase/supabase-js';
import { requireSupabaseClient, supabase } from '@/src/lib/supabase';
import {
  validateEmail,
  validateFullName,
  validatePassword,
  validatePhone,
} from '@/src/lib/validation';
import type { ProfileRow, SelfAssignableRole } from '@/src/types';
import { uploadScopedImage } from './storageService';

export interface RegisterPayload {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  role: SelfAssignableRole;
}

export interface RegisterResult {
  outcome: 'signed_in' | 'needs_confirmation' | 'already_registered';
  user: User | null;
  session: Session | null;
  email: string;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export type AuthErrorCode =
  | 'rate_limited'
  | 'already_registered'
  | 'email_not_confirmed'
  | 'invalid_credentials'
  | 'weak_password'
  | 'unknown';

export class JekiyAuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(message: string, code: AuthErrorCode = 'unknown') {
    super(message);
    this.name = 'JekiyAuthError';
    this.code = code;
  }
}

let activeSignUpPromise: Promise<RegisterResult> | null = null;
let signUpRateLimitUntilMs = 0;

export function getSignUpRateLimitRemainingSeconds(): number {
  const remaining = Math.ceil((signUpRateLimitUntilMs - Date.now()) / 1000);
  return remaining > 0 ? remaining : 0;
}

function mapSupabaseAuthError(error: AuthError): JekiyAuthError {
  const rawCode = (error.code ?? '').toLowerCase();
  const msg = (error.message ?? '').toLowerCase();

  if (
    error.status === 429 ||
    rawCode.includes('rate_limit') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('email rate limit exceeded')
  ) {
    signUpRateLimitUntilMs = Date.now() + 60_000;
    return new JekiyAuthError(
      'Batas pengiriman email verifikasi dari server sedang tercapai. Mohon tunggu sekitar 1 menit sebelum mencoba lagi, atau langsung masuk jika akun Anda sudah terdaftar.',
      'rate_limited'
    );
  }

  if (
    rawCode === 'user_already_exists' ||
    rawCode === 'email_exists' ||
    msg.includes('already registered') ||
    msg.includes('already exists')
  ) {
    return new JekiyAuthError(
      'Email ini sudah terdaftar di JEKIY. Silakan masuk menggunakan akun Anda atau periksa email untuk menyelesaikan verifikasi.',
      'already_registered'
    );
  }

  if (
    rawCode === 'email_not_confirmed' ||
    msg.includes('email not confirmed')
  ) {
    return new JekiyAuthError(
      'Email Anda belum dikonfirmasi. Silakan buka tautan verifikasi pada kotak masuk atau folder spam email Anda terlebih dahulu.',
      'email_not_confirmed'
    );
  }

  if (
    rawCode === 'invalid_credentials' ||
    msg.includes('invalid login credentials')
  ) {
    return new JekiyAuthError(
      'Email atau kata sandi tidak sesuai. Periksa kembali data masuk Anda.',
      'invalid_credentials'
    );
  }

  if (rawCode === 'weak_password' || msg.includes('password')) {
    return new JekiyAuthError(
      'Kata sandi belum memenuhi syarat keamanan. Gunakan minimal 8 karakter.',
      'weak_password'
    );
  }

  if (rawCode === 'signup_disabled' || msg.includes('signups not allowed')) {
    return new JekiyAuthError(
      'Pendaftaran akun baru sedang tidak tersedia untuk sementara.',
      'unknown'
    );
  }

  if (
    rawCode === 'pgrst125' ||
    msg.includes('invalid path specified in request url')
  ) {
    return new JekiyAuthError(
      'Alamat endpoint Supabase tidak valid (PGRST125). Periksa nilai VITE_SUPABASE_URL pada environment deployment — gunakan URL dasar proyek saja (https://<project-ref>.supabase.co) tanpa tambahan /rest/v1 atau /auth/v1.',
      'unknown'
    );
  }

  return new JekiyAuthError(
    error.message || 'Terjadi kendala saat memproses autentikasi. Silakan coba beberapa saat lagi.',
    'unknown'
  );
}

export function getAuthEmailRedirectUrl(targetPath: string = '/masuk'): string | undefined {
  if (typeof window === 'undefined' || !window.location?.origin) return undefined;
  const origin = window.location.origin.trim();
  if (!origin || origin === 'null') return undefined;
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
      return undefined;
    }
    const safePath = targetPath.startsWith('/') ? targetPath : `/${targetPath}`;
    return new URL(safePath, parsedOrigin.origin).toString();
  } catch {
    return undefined;
  }
}

export async function signUpWithEmail(
  payload: RegisterPayload
): Promise<RegisterResult> {
  const emailError = validateEmail(payload.email);
  if (emailError) throw new JekiyAuthError(emailError);

  const passError = validatePassword(payload.password);
  if (passError) throw new JekiyAuthError(passError);

  const nameError = validateFullName(payload.fullName);
  if (nameError) throw new JekiyAuthError(nameError);

  if (payload.phone) {
    const phoneError = validatePhone(payload.phone);
    if (phoneError) throw new JekiyAuthError(phoneError);
  }

  const remainingCooldown = getSignUpRateLimitRemainingSeconds();
  if (remainingCooldown > 0) {
    throw new JekiyAuthError(
      `Mohon tunggu ${remainingCooldown} detik sebelum mengirim permintaan pendaftaran lagi.`,
      'rate_limited'
    );
  }

  // Deduplicate concurrent signUp invocations so double submissions cannot trigger duplicate emails
  if (activeSignUpPromise) {
    return activeSignUpPromise;
  }

  // Strictly enforce non-admin role on client submission as well as DB trigger/RLS
  const safeRole: SelfAssignableRole =
    payload.role === 'umkm_owner' ? 'umkm_owner' : 'customer';

  const normalizedEmail = payload.email.trim().toLowerCase();
  const client = requireSupabaseClient();
  const emailRedirectTo = getAuthEmailRedirectUrl('/masuk');

  activeSignUpPromise = (async (): Promise<RegisterResult> => {
    const { data, error } = await client.auth.signUp({
      email: normalizedEmail,
      password: payload.password,
      options: {
        ...(emailRedirectTo ? { emailRedirectTo } : {}),
        data: {
          full_name: payload.fullName.trim(),
          phone: payload.phone?.trim() || null,
          role: safeRole,
        },
      },
    });

    if (error) {
      throw mapSupabaseAuthError(error);
    }

    // When Confirm Email is enabled, Supabase returns a user with empty identities[]
    // if the email is already registered, rather than sending another confirmation email.
    const isExistingAccount =
      Boolean(data.user) &&
      Array.isArray(data.user?.identities) &&
      data.user.identities.length === 0;

    if (isExistingAccount) {
      return {
        outcome: 'already_registered',
        user: data.user,
        session: null,
        email: normalizedEmail,
      };
    }

    if (data.user && !data.session) {
      return {
        outcome: 'needs_confirmation',
        user: data.user,
        session: null,
        email: normalizedEmail,
      };
    }

    return {
      outcome: 'signed_in',
      user: data.user,
      session: data.session,
      email: normalizedEmail,
    };
  })();

  try {
    return await activeSignUpPromise;
  } finally {
    activeSignUpPromise = null;
  }
}

export async function resendConfirmationEmail(email: string): Promise<void> {
  const emailError = validateEmail(email);
  if (emailError) throw new JekiyAuthError(emailError);

  const remainingCooldown = getSignUpRateLimitRemainingSeconds();
  if (remainingCooldown > 0) {
    throw new JekiyAuthError(
      `Mohon tunggu ${remainingCooldown} detik sebelum meminta pengiriman ulang email verifikasi.`,
      'rate_limited'
    );
  }

  const client = requireSupabaseClient();
  const emailRedirectTo = getAuthEmailRedirectUrl('/masuk');

  const { error } = await client.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    options: emailRedirectTo ? { emailRedirectTo } : undefined,
  });

  if (error) {
    throw mapSupabaseAuthError(error);
  }

  // Enforce a 60s client-side cooldown after sending a confirmation email
  signUpRateLimitUntilMs = Date.now() + 60_000;
}

export async function signInWithEmail(payload: LoginPayload): Promise<{
  user: User;
  session: Session;
}> {
  const emailError = validateEmail(payload.email);
  if (emailError) throw new JekiyAuthError(emailError);
  if (!payload.password) throw new JekiyAuthError('Kata sandi wajib diisi.');

  const client = requireSupabaseClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: payload.email.trim().toLowerCase(),
    password: payload.password,
  });

  if (error) {
    throw mapSupabaseAuthError(error);
  }

  if (!data.user || !data.session) {
    throw new JekiyAuthError('Gagal memulai sesi masuk.');
  }

  return { user: data.user, session: data.session };
}

export async function signOut(): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new Error(error.message);
  }
}

export async function getCurrentSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) return null;
  return data.session;
}

export class ProfileFetchError extends Error {
  readonly kind: 'permission_denied' | 'network' | 'invalid_role' | 'unknown';
  readonly dbCode?: string;

  constructor(
    message: string,
    kind: 'permission_denied' | 'network' | 'invalid_role' | 'unknown' = 'unknown',
    dbCode?: string
  ) {
    super(message);
    this.name = 'ProfileFetchError';
    this.kind = kind;
    this.dbCode = dbCode;
  }
}

export async function fetchUserProfile(userId: string): Promise<ProfileRow | null> {
  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('profiles')
    .select('id, full_name, phone, avatar_url, role, created_at')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    const code = (error as { code?: string }).code ?? '';
    const msg = error.message ?? '';
    if (code === '42501' || msg.toLowerCase().includes('permission denied')) {
      throw new ProfileFetchError(
        'Akses ke tabel profil ditolak oleh izin database (42501). Pastikan hak akses SELECT/RLS pada public.profiles untuk peran authenticated sudah aktif di Supabase.',
        'permission_denied',
        code
      );
    }
    throw new ProfileFetchError(
      `Gagal memuat profil dari database: ${msg}`,
      'unknown',
      code
    );
  }

  if (!data) {
    return null;
  }

  const rawRole = typeof data.role === 'string' ? data.role.trim().toLowerCase() : '';
  const validRoles = ['customer', 'umkm_owner', 'driver', 'admin'];
  if (!validRoles.includes(rawRole)) {
    throw new ProfileFetchError(
      `Nilai peran akun pada profil tidak dikenali ("${String(data.role)}"). Hubungi administrator.`,
      'invalid_role'
    );
  }

  return {
    ...(data as ProfileRow),
    role: rawRole as ProfileRow['role'],
  };
}

/**
 * Fallback profile creation when email confirmation delays session or trigger hasn't run.
 * Never permits setting 'admin' or 'driver' roles.
 */
export async function ensureUserProfile(user: User): Promise<ProfileRow> {
  const existing = await fetchUserProfile(user.id);
  if (existing) return existing;

  const client = requireSupabaseClient();
  const metaRole = user.user_metadata?.role;
  const safeRole: SelfAssignableRole =
    metaRole === 'umkm_owner' ? 'umkm_owner' : 'customer';
  const fallbackName =
    (typeof user.user_metadata?.full_name === 'string' &&
      user.user_metadata.full_name.trim()) ||
    user.email?.split('@')[0] ||
    'Pengguna JEKIY';

  const { data, error } = await client
    .from('profiles')
    .insert({
      id: user.id,
      full_name: fallbackName,
      phone:
        typeof user.user_metadata?.phone === 'string'
          ? user.user_metadata.phone
          : null,
      role: safeRole,
    })
    .select('id, full_name, phone, avatar_url, role, created_at')
    .single();

  if (error) {
    throw new ProfileFetchError(`Gagal membuat profil pengguna: ${error.message}`);
  }

  return data as ProfileRow;
}

export async function updateOwnProfile(
  userId: string,
  updates: { fullName: string; phone?: string; avatarUrl?: string | null }
): Promise<ProfileRow> {
  const nameError = validateFullName(updates.fullName);
  if (nameError) throw new Error(nameError);

  if (updates.phone) {
    const phoneError = validatePhone(updates.phone);
    if (phoneError) throw new Error(phoneError);
  }

  const client = requireSupabaseClient();
  const { data, error } = await client
    .from('profiles')
    .update({
      full_name: updates.fullName.trim(),
      phone: updates.phone?.trim() || null,
      ...(updates.avatarUrl !== undefined ? { avatar_url: updates.avatarUrl } : {}),
    })
    .eq('id', userId)
    .select('id, full_name, phone, avatar_url, role, created_at')
    .single();

  if (error) {
    throw new Error(`Gagal memperbarui profil: ${error.message}`);
  }

  return data as ProfileRow;
}

export async function uploadProfileAvatar(userId: string, file: File): Promise<string> {
  return uploadScopedImage('profile-images', userId, file);
}
