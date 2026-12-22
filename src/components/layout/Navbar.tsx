import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, MapPin, Menu, X } from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import { getDefaultRouteForRole, getRoleLabel } from '@/src/lib/authRedirect';
import { Button } from '@/src/components/ui/button';
import { cn } from '@/src/lib/utils';

export function Navbar() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const { user, profile, profileLoading, logout } = useAuth();

  const navLinks: Array<{ to: string; label: string }> = [
    { to: '/', label: 'Beranda' },
    { to: '/jelajah', label: 'Peta UMKM' },
    { to: '/jastip', label: 'Jastip Custom' },
  ];

  if (user) {
    if (profileLoading) {
      navLinks.push({ to: '/profil', label: 'Akun' });
    } else if (profile?.role === 'admin') {
      navLinks.push({ to: '/admin', label: 'Dashboard Admin' });
      navLinks.push({ to: '/profil', label: 'Profil' });
    } else if (profile?.role === 'umkm_owner') {
      navLinks.push({ to: '/kelola-umkm', label: 'Kelola UMKM' });
      navLinks.push({ to: '/profil', label: 'Profil' });
    } else if (profile?.role === 'driver') {
      navLinks.push({ to: '/driver', label: 'Dashboard Driver' });
      navLinks.push({ to: '/profil', label: 'Profil' });
    } else if (profile?.role === 'customer') {
      navLinks.push({ to: '/pelanggan', label: 'Akun Saya' });
      navLinks.push({ to: '/profil', label: 'Profil' });
    } else {
      navLinks.push({ to: '/profil', label: 'Profil' });
    }
  } else {
    navLinks.push({ to: '/#cara-kerja', label: 'Cara Kerja' });
    navLinks.push({ to: '/masuk', label: 'Masuk' });
  }

  const handleLogout = async () => {
    setMobileOpen(false);
    await logout();
    navigate('/', { replace: true });
  };

  const primaryCtaTo = user && profile ? getDefaultRouteForRole(profile.role) : '/jelajah';
  const primaryCtaLabel =
    user && profile?.role === 'admin'
      ? 'Panel Admin'
      : user && profile?.role === 'umkm_owner'
        ? 'Kelola UMKM'
        : user && profile?.role === 'driver'
          ? 'Area Driver'
          : 'Jelajah UMKM';

  return (
    <header className="sticky top-0 z-40 border-b border-[#DCE5DC] bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:px-6">
        {/* Zone 1: Brand logo */}
        <Link
          to="/"
          onClick={() => setMobileOpen(false)}
          aria-label="JEKIY — Kembali ke Beranda"
          className="inline-flex items-center shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#245C43]"
        >
          <img
            src="/assets/aistudio/Logo_Pengiriman_Cepat_Jekiy_Moda_f6c1cd13.png"
            alt="JEKIY"
            className="h-11 w-auto object-contain sm:h-12 mix-blend-multiply"
          />
        </Link>

        {/* Zone 2: Clean single-line role-based navigation links */}
        <nav
          aria-label="Navigasi utama"
          className="hidden md:flex items-center gap-7 text-sm font-medium text-[#26352C]"
        >
          {navLinks.map((item) => {
            const isActive =
              item.to === '/'
                ? location.pathname === '/' && !location.hash
                : item.to.startsWith('/#')
                  ? false
                  : item.to === '/admin'
                    ? location.pathname.startsWith('/admin')
                    : location.pathname.startsWith(item.to);

            return item.to.startsWith('/#') ? (
              <a
                key={item.to}
                href={item.to}
                className="whitespace-nowrap shrink-0 text-[#788278] hover:text-[#245C43] hover:underline underline-offset-4 transition-colors"
              >
                {item.label}
              </a>
            ) : (
              <Link
                key={item.to}
                to={item.to}
                className={cn(
                  'whitespace-nowrap shrink-0 hover:text-[#245C43] hover:underline underline-offset-4 transition-colors',
                  isActive ? 'text-[#245C43] font-semibold' : 'text-[#788278]'
                )}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center gap-2 shrink-0">
          <Button asChild size="sm" className="hidden sm:inline-flex">
            <Link to={primaryCtaTo}>
              {primaryCtaTo === '/jelajah' && <MapPin className="h-4 w-4" aria-hidden="true" />}
              <span>{primaryCtaLabel}</span>
            </Link>
          </Button>

          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Tutup menu navigasi' : 'Buka menu navigasi'}
            aria-expanded={mobileOpen}
            className="inline-flex md:hidden h-10 w-10 items-center justify-center rounded-xl border border-[#DCE5DC] text-[#26352C] hover:bg-[#E8F0E8] transition-colors cursor-pointer"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div className="md:hidden border-t border-[#DCE5DC] bg-white px-4 py-4">
          {user && profile && (
            <p className="mb-3 px-3 text-xs text-[#788278]">
              Masuk sebagai <strong className="text-[#26352C]">{profile.full_name}</strong> ·{' '}
              <span className="font-semibold text-[#245C43]">{getRoleLabel(profile.role)}</span>
            </p>
          )}
          <nav className="flex flex-col gap-2" aria-label="Navigasi seluler">
            {navLinks.map((item) =>
              item.to.startsWith('/#') ? (
                <a
                  key={item.to}
                  href={item.to}
                  onClick={() => setMobileOpen(false)}
                  className="rounded-lg px-3 py-2 text-sm font-medium text-[#26352C] hover:bg-[#E8F0E8]"
                >
                  {item.label}
                </a>
              ) : (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileOpen(false)}
                  className="rounded-lg px-3 py-2 text-sm font-medium text-[#26352C] hover:bg-[#E8F0E8]"
                >
                  {item.label}
                </Link>
              )
            )}
            <Button asChild className="mt-1 w-full">
              <Link to={primaryCtaTo} onClick={() => setMobileOpen(false)}>
                <span>{primaryCtaLabel}</span>
              </Link>
            </Button>
            {user && (
              <Button
                type="button"
                variant="outline"
                onClick={handleLogout}
                className="w-full"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Keluar</span>
              </Button>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}
