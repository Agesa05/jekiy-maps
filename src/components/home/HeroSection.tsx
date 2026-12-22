import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, MapPin, Search, ShoppingBasket } from 'lucide-react';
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

            {/* Primary Service Navigation Cards */}
            <nav
              aria-label="Menu layanan utama JEKIY"
              className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-3.5"
            >
              <Link
                to="/jelajah"
                className="group relative flex h-full items-center gap-3.5 rounded-2xl border-2 border-[#245C43] bg-[#245C43] p-4 text-white shadow-[0_8px_22px_-10px_rgba(36,92,67,0.45)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#1D4B36] hover:border-[#1D4B36] hover:shadow-[0_12px_26px_-10px_rgba(36,92,67,0.52)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#245C43] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F8F5EC] sm:flex-col sm:items-start sm:justify-between sm:p-5"
              >
                <div className="flex shrink-0 items-center justify-between sm:w-full">
                  <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/15 text-white transition-transform duration-200 group-hover:scale-105">
                    <MapPin className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <span
                    className="hidden h-8 w-8 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-200 group-hover:translate-x-0.5 sm:inline-flex"
                    aria-hidden="true"
                  >
                    <ArrowRight className="h-4 w-4" />
                  </span>
                </div>

                <div className="min-w-0 flex-1 sm:mt-4 sm:w-full">
                  <p className="font-display text-[15px] font-bold leading-snug text-white sm:text-base">
                    Buka Peta UMKM
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-white/85">
                    Jelajahi UMKM lokal di peta
                  </p>
                </div>

                <span
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-transform duration-200 group-hover:translate-x-0.5 sm:hidden"
                  aria-hidden="true"
                >
                  <ArrowRight className="h-4 w-4" />
                </span>
              </Link>

              <Link
                to="/jastip"
                className="group relative flex h-full items-center gap-3.5 rounded-2xl border-2 border-[#245C43] bg-white p-4 text-[#245C43] shadow-[0_6px_18px_-10px_rgba(36,92,67,0.18)] transition-all duration-200 hover:-translate-y-0.5 hover:bg-[#E8F0E8]/55 hover:shadow-[0_12px_24px_-10px_rgba(36,92,67,0.24)] active:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#245C43] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F8F5EC] sm:flex-col sm:items-start sm:justify-between sm:p-5"
              >
                <div className="flex shrink-0 items-center justify-between sm:w-full">
                  <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#E8F0E8] text-[#245C43] transition-transform duration-200 group-hover:scale-105">
                    <ShoppingBasket className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <span
                    className="hidden h-8 w-8 items-center justify-center rounded-full bg-[#E8F0E8] text-[#245C43] transition-transform duration-200 group-hover:translate-x-0.5 sm:inline-flex"
                    aria-hidden="true"
                  >
                    <ArrowRight className="h-4 w-4" />
                  </span>
                </div>

                <div className="min-w-0 flex-1 sm:mt-4 sm:w-full">
                  <p className="font-display text-[15px] font-bold leading-snug text-[#245C43] sm:text-base">
                    Jastip Custom Tempat
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#788278]">
                    Pilih lokasi belanja sendiri
                  </p>
                </div>

                <span
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#E8F0E8] text-[#245C43] transition-transform duration-200 group-hover:translate-x-0.5 sm:hidden"
                  aria-hidden="true"
                >
                  <ArrowRight className="h-4 w-4" />
                </span>
              </Link>
            </nav>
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
