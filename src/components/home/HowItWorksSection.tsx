import { Link } from 'react-router-dom';
import { Button } from '@/src/components/ui/button';

const STEPS = [
  {
    number: '01',
    title: 'Cari di Peta UMKM',
    description:
      'Buka peta interaktif untuk menjelajahi UMKM di sekitarmu lengkap dengan titik lokasi akurat di seluruh Area Layanan JEKIY.',
  },
  {
    number: '02',
    title: 'Cek Jam Buka & Menu',
    description:
      'Setiap UMKM memiliki jadwal operasional mandiri. Ketahui apakah lapak sedang buka, belum buka, atau tutup sebelum berkunjung.',
  },
  {
    number: '03',
    title: 'Siap Antar Driver JEKIY',
    description:
      'Pada tahap pengembangan berikutnya, warga dapat langsung memesan menu favorit untuk diantar oleh mitra pengemudi lokal JEKIY.',
  },
];

export function HowItWorksSection() {
  return (
    <section id="cara-kerja" className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:py-16">
      <div className="grid gap-10 lg:grid-cols-12 lg:items-start">
        <div className="lg:col-span-5">
          <h2 className="font-display text-2xl font-bold tracking-tight text-[#26352C] sm:text-3xl [text-wrap:balance]">
            Bagaimana JEKIY membantu penemuan UMKM lokal
          </h2>
          <p className="mt-3 text-sm leading-relaxed text-[#788278]">
            Dirancang fleksibel untuk berbagai wilayah: satu titik lokasi dapat ditempati bergantian oleh usaha pagi, siang, dan malam tanpa saling menutupi di peta.
          </p>
          <div className="mt-6">
            <Button asChild>
              <Link to="/jelajah">Jelajah Peta Sekarang</Link>
            </Button>
          </div>
        </div>

        <div className="grid gap-4 lg:col-span-7">
          {STEPS.map((step) => (
            <div
              key={step.number}
              className="flex flex-col gap-2 rounded-2xl border border-[#DCE5DC] bg-white p-6 sm:flex-row sm:items-start sm:gap-5"
            >
              <span className="font-display text-lg font-extrabold text-[#245C43] tabular-nums shrink-0">
                {step.number}.
              </span>
              <div>
                <h3 className="text-base font-bold text-[#26352C]">{step.title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-[#788278]">
                  {step.description}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
