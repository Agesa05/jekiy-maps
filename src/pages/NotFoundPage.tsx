import { Link } from 'react-router-dom';
import { Button } from '@/src/components/ui/button';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-20 text-center sm:px-6">
      <p className="text-sm font-semibold text-[#5B8C68]">404</p>
      <h1 className="mt-2 font-display text-3xl font-extrabold text-[#26352C]">
        Halaman Tidak Ditemukan
      </h1>
      <p className="mt-3 text-sm text-[#788278]">
        Halaman yang Anda buka tidak tersedia di platform JEKIY.
      </p>
      <div className="mt-6 flex justify-center gap-3">
        <Button asChild>
          <Link to="/">Kembali ke Beranda</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/jelajah">Buka Peta UMKM</Link>
        </Button>
      </div>
    </div>
  );
}
