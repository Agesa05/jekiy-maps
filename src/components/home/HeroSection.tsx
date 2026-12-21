import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MapPin, Search, Store } from 'lucide-react';
import { Button } from '@/src/components/ui/button';
import { Input } from '@/src/components/ui/input';

export function HeroSection() {
  const [query, setQuery] = useState('');
  const navigate = useNavigate();

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed) {
      navigate(`/jelajah?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate('/jelajah');
    }
  };

  return (
    <section className="border-b border-[#DCE5DC] bg-[#F8F5EC]">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:py-16">
        <div className="grid items-stretch gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Copy & Search Column */}
          <div className="flex flex-col justify-center lg:col-span-6">
            <p className="text-xs font-semibold tracking-wide text-[#5B8C68]">
              Area Layanan JEKIY · Direktori UMKM Lokal
            </p>

            <h1 className="mt-3 font-display text-[clamp(2.15rem,4vw,3.35rem)] font-extrabold leading-[1.12] tracking-tight text-[#26352C] [text-wrap:balance]">
              Jelajahi UMKM di sekitarmu lewat satu peta.
            </h1>

            <p className="mt-3 text-sm font-semibold text-[#245C43]">
              Temukan UMKM Lokal. Pesan dengan Mudah. Kami Antar.
            </p>

            <p className="mt-2.5 max-w-xl text-base leading-relaxed text-[#788278]">
              JEKIY membantu Anda menemukan warung, lapak jajanan, dan Mitra UMKM JEKIY terdekat lengkap dengan titik lokasi akurat, jadwal buka harian, dan daftar menu sebelum layanan pesan-antar driver lokal hadir.
            </p>

            {/* Search UMKM Field */}
            <form
              onSubmit={handleSubmit}
              className="mt-7 flex flex-col gap-2.5 sm:flex-row sm:items-center"
              role="search"
              aria-label="Cari UMKM lokal atau menu"
            >
              <div className="relative flex-1">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#788278]"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Cari nama UMKM atau menu, misal bakso, kopi, sate..."
                  aria-label="Kata kunci pencarian UMKM atau menu"
                  className="h-12 pl-10 pr-4 bg-white"
                />
              </div>
              <Button type="submit" size="lg" className="h-12 px-6">
                Cari UMKM
              </Button>
            </form>

            {/* Primary Service CTAs */}
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button asChild variant="secondary" size="default">
                <Link to="/jelajah">
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  <span>Buka Peta UMKM</span>
                </Link>
              </Button>
              <Button asChild variant="outline" size="default">
                <Link to="/jastip">
                  <Store className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                  <span>Jastip Custom Tempat</span>
                </Link>
              </Button>
              <span className="w-full text-xs text-[#788278] sm:w-auto">
                Pesan dari UMKM terdaftar atau titip beli dari lokasi pilihan Anda
              </span>
            </div>
          </div>

          {/* Editorial Hero Photography Column */}
          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[280px] overflow-hidden rounded-2xl border border-[#DCE5DC] bg-[#E8F0E8] shadow-[0_12px_30px_-10px_rgba(36,92,67,0.16)] lg:min-h-[400px]">
              <img
                src="/src/assets/images/hero_kotagajah_culinary_1797523559239.jpg"
                alt="Suasana lapak kuliner UMKM warga di pagi hari"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#26352C]/55 via-transparent to-transparent"
              />
              <div className="absolute bottom-4 left-4 right-4 flex flex-wrap items-center justify-between gap-2 text-white">
                <div>
                  <p className="text-sm font-semibold">Direktori Peta UMKM Lokal</p>
                  <p className="text-xs text-white/85">
                    Jadwal buka mandiri · Mendukung titik lapak bersama
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
