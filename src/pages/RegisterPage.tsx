import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Info, LogIn, UserPlus } from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  getSignUpRateLimitRemainingSeconds,
  JekiyAuthError,
  signUpWithEmail,
} from '@/src/services/authService';
import type { SelfAssignableRole } from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { PasswordInput } from '@/src/components/ui/password-input';
import { cn } from '@/src/lib/utils';

export function RegisterPage() {
  const { isConfigured } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<SelfAssignableRole>('customer');
  const [submitting, setSubmitting] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(() =>
    getSignUpRateLimitRemainingSeconds()
  );
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [confirmationEmail, setConfirmationEmail] = useState<string | null>(null);
  const [alreadyRegisteredEmail, setAlreadyRegisteredEmail] = useState<string | null>(
    null
  );

  // Synchronous ref guard prevents rapid double-clicks / duplicate Enter submits
  // before React commits the disabled button state.
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      const remaining = getSignUpRateLimitRemainingSeconds();
      setCooldownSeconds(remaining);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!isConfigured || inFlightRef.current || submitting || cooldownSeconds > 0) {
      return;
    }

    inFlightRef.current = true;
    setError(null);
    setErrorCode(null);
    setConfirmationEmail(null);
    setAlreadyRegisteredEmail(null);
    setSubmitting(true);

    try {
      const result = await signUpWithEmail({
        fullName,
        phone,
        email,
        password,
        role,
      });

      if (result.outcome === 'already_registered') {
        setAlreadyRegisteredEmail(result.email);
      } else if (result.outcome === 'needs_confirmation') {
        setConfirmationEmail(result.email);
      } else {
        navigate(role === 'umkm_owner' ? '/kelola-umkm' : '/profil', {
          replace: true,
        });
      }
    } catch (err) {
      if (err instanceof JekiyAuthError) {
        setError(err.message);
        setErrorCode(err.code);
        if (err.code === 'rate_limited') {
          setCooldownSeconds(getSignUpRateLimitRemainingSeconds() || 60);
        }
      } else {
        setError(err instanceof Error ? err.message : 'Gagal mendaftarkan akun.');
      }
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const isFormDisabled =
    !isConfigured || submitting || cooldownSeconds > 0 || Boolean(confirmationEmail);

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <Card className="p-6 sm:p-8">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[#5B8C68]">Bergabung di JEKIY</p>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-[#26352C]">
            Buat Akun Baru
          </h1>
          <p className="text-sm text-[#788278]">
            Pilih peran sebagai pelanggan atau Mitra UMKM JEKIY di Area Layanan JEKIY.
          </p>
        </div>

        {!isConfigured && (
          <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-3.5 text-xs text-[#788278]">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
            <p className="leading-relaxed">
              Pendaftaran akun aktif setelah <code className="text-[#245C43]">VITE_SUPABASE_URL</code> dan <code className="text-[#245C43]">VITE_SUPABASE_ANON_KEY</code> dikonfigurasi.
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
            {(errorCode === 'already_registered' || errorCode === 'rate_limited') && (
              <div className="pl-6">
                <Link
                  to="/masuk"
                  state={{ prefillEmail: email.trim().toLowerCase() }}
                  className="inline-flex items-center gap-1.5 font-semibold text-[#245C43] underline underline-offset-4"
                >
                  <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Ke Halaman Masuk</span>
                </Link>
              </div>
            )}
          </div>
        )}

        {alreadyRegisteredEmail && (
          <div
            role="status"
            className="mt-5 space-y-3 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-4 text-xs text-[#26352C]"
          >
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]" aria-hidden="true" />
              <div className="space-y-1 leading-relaxed">
                <p className="font-semibold text-[#245C43]">
                  Email {alreadyRegisteredEmail} sudah terdaftar
                </p>
                <p className="text-[#788278]">
                  Akun Anda sudah pernah dibuat sebelumnya. Silakan masuk dengan kata sandi Anda, atau periksa kotak masuk/spam jika Anda belum memverifikasi email.
                </p>
              </div>
            </div>
            <Button asChild size="sm" className="w-full">
              <Link
                to="/masuk"
                state={{ prefillEmail: alreadyRegisteredEmail }}
              >
                <LogIn className="h-4 w-4" aria-hidden="true" />
                <span>Lanjut ke Halaman Masuk</span>
              </Link>
            </Button>
          </div>
        )}

        {confirmationEmail && (
          <div
            role="status"
            className="mt-5 space-y-3 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-4 text-xs text-[#245C43]"
          >
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="space-y-1 leading-relaxed">
                <p className="font-semibold">
                  Pendaftaran berhasil untuk {confirmationEmail}
                </p>
                <p>
                  Kami telah mengirimkan tautan verifikasi ke email Anda. Silakan buka kotak masuk (atau folder spam), klik tautan konfirmasi, lalu masuk ke akun JEKIY.
                </p>
              </div>
            </div>
            <Button asChild size="sm" variant="outline" className="w-full bg-white">
              <Link to="/masuk" state={{ prefillEmail: confirmationEmail }}>
                <LogIn className="h-4 w-4" aria-hidden="true" />
                <span>Menuju Halaman Masuk</span>
              </Link>
            </Button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-[#26352C]">
              Jenis Akun
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={isFormDisabled}
                onClick={() => setRole('customer')}
                className={cn(
                  'rounded-xl border px-3 py-2.5 text-left text-xs transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed',
                  role === 'customer'
                    ? 'border-[#245C43] bg-[#E8F0E8] text-[#245C43]'
                    : 'border-[#DCE5DC] bg-white text-[#26352C] hover:bg-[#F8F5EC]'
                )}
              >
                <span className="block font-bold">Pelanggan</span>
                <span className="mt-0.5 block text-[11px] text-[#788278]">
                  Jelajah UMKM lokal
                </span>
              </button>

              <button
                type="button"
                disabled={isFormDisabled}
                onClick={() => setRole('umkm_owner')}
                className={cn(
                  'rounded-xl border px-3 py-2.5 text-left text-xs transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed',
                  role === 'umkm_owner'
                    ? 'border-[#245C43] bg-[#E8F0E8] text-[#245C43]'
                    : 'border-[#DCE5DC] bg-white text-[#26352C] hover:bg-[#F8F5EC]'
                )}
              >
                <span className="block font-bold">Pemilik UMKM</span>
                <span className="mt-0.5 block text-[11px] text-[#788278]">
                  Daftarkan usaha &amp; menu
                </span>
              </button>
            </div>
            <p className="text-[11px] text-[#788278]">
              Peran admin hanya ditetapkan melalui proses administratif terpercaya di sisi basis data.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reg-name" className="block text-xs font-semibold text-[#26352C]">
              Nama Lengkap
            </label>
            <Input
              id="reg-name"
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Contoh: Siti Rahmawati"
              disabled={isFormDisabled}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reg-phone" className="block text-xs font-semibold text-[#26352C]">
              Nomor Telepon / WhatsApp
            </label>
            <Input
              id="reg-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Contoh: 081234567890"
              disabled={isFormDisabled}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reg-email" className="block text-xs font-semibold text-[#26352C]">
              Alamat Email
            </label>
            <Input
              id="reg-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="nama@contoh.com"
              disabled={isFormDisabled}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="reg-password" className="block text-xs font-semibold text-[#26352C]">
              Kata Sandi
            </label>
            <PasswordInput
              id="reg-password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimal 8 karakter"
              disabled={isFormDisabled}
            />
          </div>

          <Button
            type="submit"
            className="w-full"
            disabled={isFormDisabled}
          >
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            <span>
              {submitting
                ? 'Mendaftarkan...'
                : cooldownSeconds > 0
                  ? `Tunggu ${cooldownSeconds} detik...`
                  : confirmationEmail
                    ? 'Menunggu Verifikasi Email'
                    : 'Daftar Akun'}
            </span>
          </Button>
        </form>

        <p className="mt-5 text-center text-xs text-[#788278]">
          Sudah punya akun?{' '}
          <Link to="/masuk" className="font-semibold text-[#245C43] hover:underline">
            Masuk di sini
          </Link>
        </p>
      </Card>
    </div>
  );
}
