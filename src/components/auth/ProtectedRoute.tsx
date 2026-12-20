import { useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, LogOut, RefreshCw, ShieldAlert, UserX } from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import { getDefaultRouteForRole, getRoleLabel } from '@/src/lib/authRedirect';
import type { UserRole } from '@/src/types';
import { Button } from '@/src/components/ui/button';

interface ProtectedRouteProps {
  children: ReactNode;
  allowedRoles?: UserRole[];
}

export function ProtectedRoute({ children, allowedRoles }: ProtectedRouteProps) {
  const {
    isConfigured,
    loading,
    profileLoading,
    profileStatus,
    user,
    profile,
    authError,
    refreshProfile,
    logout,
  } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);

  if (!isConfigured) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
        <div className="rounded-2xl border border-[#DCE5DC] bg-white p-8 shadow-[0_4px_18px_-6px_rgba(36,92,67,0.08)]">
          <h1 className="font-display text-xl font-bold text-[#26352C]">
            Koneksi Supabase Diperlukan
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#788278]">
            Halaman akun dan pengelolaan data memerlukan variabel lingkungan{' '}
            <code className="rounded bg-[#E8F0E8] px-1.5 py-0.5 text-xs text-[#245C43]">
              VITE_SUPABASE_URL
            </code>{' '}
            dan{' '}
            <code className="rounded bg-[#E8F0E8] px-1.5 py-0.5 text-xs text-[#245C43]">
              VITE_SUPABASE_ANON_KEY
            </code>{' '}
            untuk terhubung ke proyek Supabase Anda.
          </p>
          <Button asChild className="mt-5">
            <Link to="/jelajah">Kembali ke Peta UMKM</Link>
          </Button>
        </div>
      </div>
    );
  }

  // Wait for both auth session AND public.profiles role lookup before deciding access
  if (loading || profileLoading || (user && profileStatus === 'idle')) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-14 sm:px-6">
        <div className="rounded-2xl border border-[#DCE5DC] bg-white p-8 text-center">
          <div className="mx-auto h-8 w-8 animate-spin rounded-full border-2 border-[#DCE5DC] border-t-[#245C43]" />
          <p className="mt-4 text-sm font-semibold text-[#26352C]">
            Memverifikasi sesi dan peran akun Anda...
          </p>
          <p className="mt-1 text-xs text-[#788278]">
            Mengambil data profil dari Supabase.
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/masuk" state={{ from: location.pathname }} replace />;
  }

  // Strictly block access when profile is missing or fetch failed (never fail-open!)
  if (profileStatus === 'missing' || profileStatus === 'error' || !profile) {
    const isMissing = profileStatus === 'missing' || !authError;
    const handleRetry = async () => {
      setRetrying(true);
      await refreshProfile();
      setRetrying(false);
    };
    const handleLogout = async () => {
      await logout();
      navigate('/masuk', { replace: true });
    };

    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
        <div className="rounded-2xl border border-[#DCE5DC] bg-white p-8 shadow-[0_4px_18px_-6px_rgba(36,92,67,0.08)]">
          {isMissing ? (
            <UserX className="mx-auto h-10 w-10 text-[#8F5B00]" aria-hidden="true" />
          ) : (
            <AlertCircle className="mx-auto h-10 w-10 text-red-700" aria-hidden="true" />
          )}
          <h1 className="mt-3 font-display text-xl font-bold text-[#26352C]">
            {isMissing ? 'Profil Pengguna Tidak Ditemukan' : 'Gagal Memuat Data Profil'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#788278]">
            {authError ??
              'Akun Anda sudah masuk, namun data peran pada tabel public.profiles tidak ditemukan.'}
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button type="button" onClick={handleRetry} disabled={retrying}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{retrying ? 'Memeriksa...' : 'Coba Muat Ulang'}</span>
            </Button>
            <Button type="button" variant="outline" onClick={handleLogout}>
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Keluar</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // Strictly enforce allowed roles even if a non-admin visits /admin directly
  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    const homeForRole = getDefaultRouteForRole(profile.role);
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
        <div className="rounded-2xl border border-[#DCE5DC] bg-white p-8 shadow-[0_4px_18px_-6px_rgba(36,92,67,0.08)]">
          <ShieldAlert className="mx-auto h-10 w-10 text-[#8F5B00]" aria-hidden="true" />
          <h1 className="mt-3 font-display text-xl font-bold text-[#26352C]">
            Akses Ditolak
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#788278]">
            Halaman ini hanya dapat diakses oleh peran tertentu. Akun Anda saat ini terdaftar sebagai{' '}
            <strong className="text-[#26352C]">{getRoleLabel(profile.role)}</strong> ({profile.role}).
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <Button asChild>
              <Link to={homeForRole}>Kembali ke Dashboard Saya</Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/">Beranda</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
