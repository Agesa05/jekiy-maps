import { Link } from 'react-router-dom';

export function Footer() {
  return (
    <footer id="tentang" className="border-t border-[#DCE5DC] bg-white text-[#26352C]">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <div className="grid gap-10 md:grid-cols-3">
          <div className="space-y-3">
            <Link to="/" className="font-display text-xl font-extrabold tracking-tight text-[#245C43]">
              JEKIY
            </Link>
            <p className="text-sm font-medium text-[#245C43] max-w-sm">
              Temukan UMKM Lokal. Pesan dengan Mudah. Kami Antar.
            </p>
            <p className="text-sm leading-relaxed text-[#788278] max-w-sm">
              Platform penemuan UMKM lokal dan layanan pesan-antar masa depan yang menghubungkan pelanggan, Mitra UMKM JEKIY, dan driver lokal di berbagai area layanan.
            </p>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-[#26352C]">Navigasi</h3>
            <ul className="space-y-2 text-sm text-[#788278]">
              <li>
                <Link to="/" className="hover:text-[#245C43] transition-colors">
                  Beranda
                </Link>
              </li>
              <li>
                <Link to="/jelajah" className="hover:text-[#245C43] transition-colors">
                  Peta &amp; Daftar UMKM
                </Link>
              </li>
              <li>
                <a href="/#cara-kerja" className="hover:text-[#245C43] transition-colors">
                  Cara Kerja JEKIY
                </a>
              </li>
            </ul>
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-[#26352C]">Catatan Tahap Awal</h3>
            <p className="text-sm leading-relaxed text-[#788278]">
              Seluruh daftar usaha, jadwal, dan menu pada pratinjau ini adalah data ilustrasi untuk menguji pengalaman peta lokasi dan status operasional UMKM.
            </p>
          </div>
        </div>

        <div className="mt-10 flex flex-col gap-2 border-t border-[#DCE5DC] pt-6 text-xs text-[#788278] sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} JEKIY · Area Layanan JEKIY</p>
          <p>Temukan UMKM Lokal. Pesan dengan Mudah. Kami Antar.</p>
        </div>
      </div>
    </footer>
  );
}
