import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Info, LogIn, Mail } from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  getDefaultRouteForRole,
  getRoleLabel,
  resolvePostLoginRoute,
} from '@/src/lib/authRedirect';
import {
  JekiyAuthError,
  resendConfirmationEmail,
  signInWithEmail,
} from '@/src/services/authService';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { PasswordInput } from '@/src/components/ui/password-input';

interface LoginLocationState {
  from?: string;
  prefillEmail?: string;
}

export function LoginPage() {
  const {
    isConfigured,
    user,
    profile,
    profileLoading,
    profileStatus,
    authError,
    syncSessionAndProfile,
    refreshProfile,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = (location.state as LoginLocationState | null) ?? null;

  const [email, setEmail] = useState(() => locationState?.prefillEmail ?? '');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [resendSuccess, setResendSuccess] = useState<string | null>(null);

  const inFlightRef = useRef(false);

  if (user && !submitting) {
    if (profileLoading) {
      return (
        <div className="mx-auto max-w-md px-4 py-14 sm:px-6">
          <Card className="p-6 text-center">
            <div className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-[#DCE5DC] border-t-[#245C43]" />
            <p className="mt-3 text-sm font-semibold text-[#26352C]">
              Memuat peran akun Anda...
            </p>
          </Card>
        </div>
      );
    }

    if (profileStatus === 'missing' || profileStatus === 'error' || !profile) {
      return (
        <div className="mx-auto max-w-md px-4 py-14 sm:px-6">
          <Card className="p-6 text-center">
            <AlertCircle className="mx-auto h-8 w-8 text-[#8F5B00]" aria-hidden="true" />
            <h1 className="mt-3 font-display text-lg font-bold text-[#26352C]">
              Profil Akun Belum Siap
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-[#788278]">
              {authError ?? 'Data profil untuk akun ini tidak ditemukan di public.profiles.'}
            </p>
            <div className="mt-5 flex justify-center gap-3">
              <Button type="button" onClick={() => void refreshProfile()}>
                Coba Lagi
              </Button>
              <Button asChild variant="outline">
                <Link to="/profil">Lihat Profil</Link>
              </Button>
            </div>
          </Card>
        </div>
      );
    }

    const dashboardRoute = getDefaultRouteForRole(profile.role);

    return (
      <div className="mx-auto max-w-md px-4 py-14 sm:px-6">
        <Card className="p-6 text-center">
          <h1 className="font-display text-xl font-bold text-[#26352C]">
            Anda Sudah Masuk
          </h1>
          <p className="mt-2 text-sm text-[#788278]">
            Masuk sebagai <strong className="text-[#26352C]">{profile.full_name}</strong> ·{' '}
            <span className="font-semibold text-[#245C43]">{getRoleLabel(profile.role)}</span>
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Button asChild>
              <Link to={dashboardRoute}>Buka Dashboard</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/jelajah">Peta UMKM</Link>
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isConfigured || inFlightRef.current || submitting) return;

    inFlightRef.current = true;
    setError(null);
    setNeedsConfirmation(false);
    setResendSuccess(null);
    setSubmitting(true);

    try {
      const { session } = await signInWithEmail({ email, password });

      // Explicitly fetch public.profiles using auth.uid() and read role before redirecting
      const resolvedProfile = await syncSessionAndProfile(session);
      if (!resolvedProfile) {
        setError(
          'Login berhasil, namun profil akun tidak ditemukan atau gagal dimuat dari public.profiles. Pastikan baris profil tersedia dan akses RLS mengizinkan pembacaan.'
        );
        return;
      }

      const target = resolvePostLoginRoute(resolvedProfile.role, locationState?.from);
      navigate(target, { replace: true });
    } catch (err) {
      if (err instanceof JekiyAuthError) {
        setError(err.message);
        if (err.code === 'email_not_confirmed') {
          setNeedsConfirmation(true);
        }
      } else {
        setError(err instanceof Error ? err.message : 'Gagal masuk ke akun.');
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (resending || !email.trim()) return;
    setResending(true);
    setError(null);
    setResendSuccess(null);
    try {
      await resendConfirmationEmail(email);
      setResendSuccess(
        'Email verifikasi baru telah dikirim. Periksa kotak masuk atau folder spam Anda.'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal mengirim ulang email verifikasi.'
      );
    } finally {
      setResending(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <Card className="p-6 sm:p-8">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[#5B8C68]">Akun JEKIY</p>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#26352C]">
            Masuk ke Akun Anda
          </h1>
          <p className="text-sm text-[#788278]">
            Anda akan diarahkan otomatis ke dashboard sesuai peran akun Anda.
          </p>
        </div>

        {!isConfigured && (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-3.5 text-xs text-[#788278]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
            <p className="leading-relaxed">
              Autentikasi membutuhkan konfigurasi <code className="text-[#245C43]">VITE_SUPABASE_URL</code> dan <code className="text-[#245C43]">VITE_SUPABASE_ANON_KEY</code> pada environment aplikasi.
            </p>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-5 space-y-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="leading-relaxed">{error}</span>
            </div>

            {needsConfirmation && (
              <div className="pl-6">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={resending}
                  onClick={handleResendConfirmation}
                  className="bg-white"
                >
                  <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {resending ? 'Mengirim...' : 'Kirim Ulang Email Verifikasi'}
                  </span>
                </Button>
              </div>
            )}
          </div>
        )}

        {resendSuccess && (
          <div
            role="status"
            className="mt-5 flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{resendSuccess}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="block text-xs font-semibold text-[#26352C]">
              Alamat Email
            </label>
            <Input
              id="login-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nama@contoh.com"
              disabled={!isConfigured || submitting}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="login-password" className="block text-xs font-semibold text-[#26352C]">
              Kata Sandi
            </label>
            <PasswordInput
              id="login-password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimal 8 karakter"
              disabled={!isConfigured || submitting}
            />
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={!isConfigured || submitting}
          >
            <LogIn className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? 'Memverifikasi akun & peran...' : 'Masuk'}</span>
          </Button>
        </form>

        <p className="mt-5 text-center text-xs text-[#788278]">
          Belum memiliki akun?{' '}
          <Link to="/daftar" className="font-semibold text-[#245C43] hover:underline">
            Daftar sekarang
          </Link>
        </p>
      </Card>
    </div>
  );
}
