import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  LogOut,
  ShieldCheck,
  Store,
  Upload,
  User,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import {
  updateOwnProfile,
  uploadProfileAvatar,
} from '@/src/services/authService';
import { sanitizeImageUrl } from '@/src/lib/validation';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

const ROLE_LABELS: Record<string, string> = {
  customer: 'Pelanggan',
  umkm_owner: 'Pemilik UMKM',
  driver: 'Mitra Driver',
  admin: 'Administrator',
};

export function ProfilePage() {
  const { user, profile, refreshProfile, logout } = useAuth();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile?.avatar_url ?? null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name);
      setPhone(profile.phone ?? '');
      setAvatarUrl(profile.avatar_url);
    }
  }, [profile]);

  const handleAvatarChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    setError(null);
    setSuccessMsg(null);
    setUploading(true);
    try {
      const publicUrl = await uploadProfileAvatar(user.id, file);
      await updateOwnProfile(user.id, {
        fullName: fullName || profile?.full_name || 'Pengguna JEKIY',
        phone,
        avatarUrl: publicUrl,
      });
      setAvatarUrl(publicUrl);
      await refreshProfile();
      setSuccessMsg('Foto profil berhasil diunggah ke Supabase Storage.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunggah foto profil.');
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setError(null);
    setSuccessMsg(null);
    setSaving(true);
    try {
      await updateOwnProfile(user.id, { fullName, phone });
      await refreshProfile();
      setSuccessMsg('Perubahan profil berhasil disimpan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan profil.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/', { replace: true });
  };

  const safeAvatar = sanitizeImageUrl(avatarUrl);

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-[#5B8C68]">Akun Saya</p>
          <h1 className="mt-1 font-display text-2xl font-extrabold text-[#26352C]">
            Profil Pengguna JEKIY
          </h1>
        </div>
        <Button type="button" variant="outline" onClick={handleLogout}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          <span>Keluar</span>
        </Button>
      </div>

      <div className="mt-6 grid gap-6 md:grid-cols-12">
        <Card className="p-6 md:col-span-5">
          <div className="flex flex-col items-center text-center">
            <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border border-[#DCE5DC] bg-[#E8F0E8] text-[#245C43]">
              {safeAvatar ? (
                <img
                  src={safeAvatar}
                  alt={profile?.full_name ?? 'Foto profil'}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <User className="h-10 w-10" aria-hidden="true" />
              )}
            </div>

            <h2 className="mt-4 text-base font-bold text-[#26352C]">
              {profile?.full_name ?? user?.email}
            </h2>
            <p className="mt-0.5 text-xs text-[#788278]">{user?.email}</p>
            <p className="mt-2 text-xs font-semibold text-[#245C43]">
              Peran: {profile ? (ROLE_LABELS[profile.role] ?? profile.role) : 'Belum terbaca'}
            </p>

            <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] px-4 py-2 text-xs font-semibold text-[#26352C] hover:border-[#5B8C68] transition-colors">
              <Upload className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
              <span>{uploading ? 'Mengunggah...' : 'Unggah Foto Profil'}</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleAvatarChange}
                disabled={uploading}
                className="sr-only"
              />
            </label>
          </div>

          <div className="mt-6 space-y-2 border-t border-[#DCE5DC] pt-4">
            {profile?.role === 'admin' && (
              <Button asChild className="w-full justify-start">
                <Link to="/admin">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Buka Dashboard Admin</span>
                </Link>
              </Button>
            )}
            {(profile?.role === 'umkm_owner' || profile?.role === 'admin') && (
              <Button asChild variant="secondary" className="w-full justify-start">
                <Link to="/kelola-umkm">
                  <Store className="h-4 w-4" aria-hidden="true" />
                  <span>Kelola UMKM Saya</span>
                </Link>
              </Button>
            )}
            {profile?.role === 'driver' && (
              <Button asChild variant="secondary" className="w-full justify-start">
                <Link to="/driver">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Dashboard Mitra Driver</span>
                </Link>
              </Button>
            )}
            {profile?.role === 'customer' && (
              <Button asChild variant="secondary" className="w-full justify-start">
                <Link to="/pelanggan">
                  <User className="h-4 w-4" aria-hidden="true" />
                  <span>Halaman Pelanggan</span>
                </Link>
              </Button>
            )}
          </div>
        </Card>

        <Card className="p-6 md:col-span-7">
          <h2 className="font-display text-lg font-bold text-[#26352C]">
            Perbarui Informasi Profil
          </h2>
          <p className="mt-1 text-xs text-[#788278]">
            Perubahan disimpan langsung ke tabel <code className="text-[#245C43]">profiles</code> sesuai kebijakan RLS akun Anda.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div
              role="status"
              className="mt-4 flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3 text-xs text-[#245C43]"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{successMsg}</span>
            </div>
          )}

          <form onSubmit={handleSave} className="mt-5 space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="prof-name" className="block text-xs font-semibold text-[#26352C]">
                Nama Lengkap
              </label>
              <Input
                id="prof-name"
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="prof-phone" className="block text-xs font-semibold text-[#26352C]">
                Nomor Telepon / WhatsApp
              </label>
              <Input
                id="prof-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="081234567890"
              />
            </div>

            <div className="pt-2">
              <Button type="submit" disabled={saving}>
                {saving ? 'Menyimpan...' : 'Simpan Perubahan'}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
