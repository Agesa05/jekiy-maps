import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Calculator,
  CheckCircle2,
  Info,
  Save,
} from 'lucide-react';
import {
  calculateShippingBreakdown,
  DEFAULT_SHIPPING_TARIFF,
  formatDistanceKm,
  validateShippingTariff,
  type ShippingTariff,
} from '@/src/lib/shipping';
import {
  updateShippingSettingsAsAdmin,
  type ShippingSettingsResult,
} from '@/src/services/shippingService';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';

interface ShippingSettingsPanelProps {
  settingsResult: ShippingSettingsResult | null;
  onSaved: () => Promise<void>;
}

const PREVIEW_SCENARIOS = [
  { label: '2 km · 1 UMKM', distanceKm: 2, totalUmkm: 1 },
  { label: '2,5 km · 1 UMKM (batas dasar)', distanceKm: 2.5, totalUmkm: 1 },
  { label: '3 km · 1 UMKM', distanceKm: 3, totalUmkm: 1 },
  { label: '6 km · 1 UMKM', distanceKm: 6, totalUmkm: 1 },
  { label: '6 km · 2 UMKM', distanceKm: 6, totalUmkm: 2 },
  { label: '6 km · 3 UMKM', distanceKm: 6, totalUmkm: 3 },
];

function formatRupiah(amount: number): string {
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}

export function ShippingSettingsPanel({
  settingsResult,
  onSaved,
}: ShippingSettingsPanelProps) {
  const initialTariff = settingsResult?.tariff ?? DEFAULT_SHIPPING_TARIFF;

  const [baseDistanceKm, setBaseDistanceKm] = useState(
    String(initialTariff.baseDistanceKm)
  );
  const [baseFee, setBaseFee] = useState(String(initialTariff.baseFee));
  const [extraFeePerKm, setExtraFeePerKm] = useState(
    String(initialTariff.extraFeePerKm)
  );
  const [extraUmkmFee, setExtraUmkmFee] = useState(
    String(initialTariff.extraUmkmFee)
  );
  const [jekiySharePercent, setJekiySharePercent] = useState(
    String(initialTariff.jekiySharePercent)
  );
  const [driverSharePercent, setDriverSharePercent] = useState(
    String(initialTariff.driverSharePercent)
  );
  const [adminWhatsappNumber, setAdminWhatsappNumber] = useState(
    initialTariff.adminWhatsappNumber ?? ''
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const t = settingsResult?.tariff ?? DEFAULT_SHIPPING_TARIFF;
    setBaseDistanceKm(String(t.baseDistanceKm));
    setBaseFee(String(t.baseFee));
    setExtraFeePerKm(String(t.extraFeePerKm));
    setExtraUmkmFee(String(t.extraUmkmFee));
    setJekiySharePercent(String(t.jekiySharePercent));
    setDriverSharePercent(String(t.driverSharePercent));
    setAdminWhatsappNumber(t.adminWhatsappNumber ?? '');
  }, [settingsResult]);

  const draftTariff: ShippingTariff = useMemo(
    () => ({
      baseDistanceKm: Number(baseDistanceKm),
      baseFee: Number(baseFee),
      extraFeePerKm: Number(extraFeePerKm),
      extraUmkmFee: Number(extraUmkmFee),
      jekiySharePercent: Number(jekiySharePercent),
      driverSharePercent: Number(driverSharePercent),
      adminWhatsappNumber: adminWhatsappNumber.trim() || null,
    }),
    [
      baseDistanceKm,
      baseFee,
      extraFeePerKm,
      extraUmkmFee,
      jekiySharePercent,
      driverSharePercent,
      adminWhatsappNumber,
    ]
  );

  const validationError = useMemo(
    () => validateShippingTariff(draftTariff),
    [draftTariff]
  );

  const previewRows = useMemo(
    () =>
      PREVIEW_SCENARIOS.map((scenario) => ({
        ...scenario,
        result: calculateShippingBreakdown({
          routeDistanceKm: scenario.distanceKm,
          totalUmkm: scenario.totalUmkm,
          productSubtotal: 0,
          tariff: draftTariff,
        }),
      })),
    [draftTariff]
  );

  const handleJekiyPercentChange = (val: string) => {
    setJekiySharePercent(val);
    const num = Number(val);
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      setDriverSharePercent(String(Number((100 - num).toFixed(2))));
    }
  };

  const handleDriverPercentChange = (val: string) => {
    setDriverSharePercent(val);
    const num = Number(val);
    if (Number.isFinite(num) && num >= 0 && num <= 100) {
      setJekiySharePercent(String(Number((100 - num).toFixed(2))));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);

    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    try {
      await updateShippingSettingsAsAdmin(draftTariff);
      setFeedback(
        'Pengaturan tarif ongkir berhasil disimpan. Tarif baru hanya berlaku untuk pesanan baru; pesanan lama tetap menggunakan snapshot tarif saat dibuat.'
      );
      await onSaved();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan pengaturan tarif ongkir.'
      );
    } finally {
      setSaving(false);
    }
  };

  const tableAvailable = settingsResult?.tableAvailable ?? false;

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <Card className="p-5 sm:p-6 lg:col-span-6">
        <div className="border-b border-[#DCE5DC] pb-3">
          <h2 className="font-display text-base font-bold text-[#26352C]">
            Pengaturan Tarif Ongkir JEKIY
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[#788278]">
            Perubahan tarif dan persentase bagi hasil hanya berlaku untuk pesanan baru. Pesanan sebelumnya menyimpan snapshot tarif secara permanen di database.
          </p>
        </div>

        {!tableAvailable && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] p-3.5 text-xs text-[#8F5B00]"
          >
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-semibold text-[#26352C]">
                Tabel shipping_settings belum aktif di Supabase
              </p>
              <p className="leading-relaxed text-[#788278]">
                Saat ini sistem menampilkan tarif bawaan. Jalankan migration{' '}
                <code className="font-mono text-[#26352C]">
                  006_shipping_and_orders.sql
                </code>{' '}
                di Supabase SQL Editor agar perubahan tarif dapat disimpan permanen.
              </p>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div
            role="status"
            className="mt-4 flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3 text-xs text-[#245C43]"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{feedback}</span>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="base-distance-km"
                className="mb-1.5 block text-xs font-semibold text-[#26352C]"
              >
                Jarak Dasar (km)
              </label>
              <Input
                id="base-distance-km"
                type="number"
                step="0.1"
                min="0"
                required
                value={baseDistanceKm}
                onChange={(e) => setBaseDistanceKm(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="base-fee"
                className="mb-1.5 block text-xs font-semibold text-[#26352C]"
              >
                Ongkir Dasar (Rp)
              </label>
              <Input
                id="base-fee"
                type="number"
                step="500"
                min="0"
                required
                value={baseFee}
                onChange={(e) => setBaseFee(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="extra-fee-per-km"
                className="mb-1.5 block text-xs font-semibold text-[#26352C]"
              >
                Tarif Tambahan per km (Rp)
              </label>
              <Input
                id="extra-fee-per-km"
                type="number"
                step="500"
                min="0"
                required
                value={extraFeePerKm}
                onChange={(e) => setExtraFeePerKm(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="extra-umkm-fee"
                className="mb-1.5 block text-xs font-semibold text-[#26352C]"
              >
                Biaya Tambahan per UMKM (Rp)
              </label>
              <Input
                id="extra-umkm-fee"
                type="number"
                step="500"
                min="0"
                required
                value={extraUmkmFee}
                onChange={(e) => setExtraUmkmFee(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="jekiy-share-percent"
                className="mb-1.5 block text-xs font-semibold text-[#26352C]"
              >
                Persentase JEKIY (%)
              </label>
              <Input
                id="jekiy-share-percent"
                type="number"
                step="0.5"
                min="0"
                max="100"
                required
                value={jekiySharePercent}
                onChange={(e) => handleJekiyPercentChange(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="driver-share-percent"
                className="mb-1.5 block text-xs font-semibold text-[#26352C]"
              >
                Persentase Driver (%)
              </label>
              <Input
                id="driver-share-percent"
                type="number"
                step="0.5"
                min="0"
                max="100"
                required
                value={driverSharePercent}
                onChange={(e) => handleDriverPercentChange(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="admin-wa-number"
              className="mb-1.5 block text-xs font-semibold text-[#26352C]"
            >
              Nomor WhatsApp Admin JEKIY
            </label>
            <Input
              id="admin-wa-number"
              type="tel"
              placeholder="Contoh: 081234567890 atau 6281234567890"
              value={adminWhatsappNumber}
              onChange={(e) => setAdminWhatsappNumber(e.target.value)}
            />
            <p className="mt-1 text-xs text-[#788278]">
              Digunakan pada tombol konfirmasi pesanan WhatsApp di halaman hitung ongkir pembeli.
            </p>
          </div>

          {validationError && (
            <p className="text-xs font-medium text-red-700">{validationError}</p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#DCE5DC] pt-4">
            <span className="text-xs text-[#788278]">
              {settingsResult?.updatedAt
                ? `Diperbarui: ${new Date(settingsResult.updatedAt).toLocaleString('id-ID')}`
                : 'Belum pernah diperbarui di database'}
            </span>
            <Button
              type="submit"
              disabled={saving || Boolean(validationError) || !tableAvailable}
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              <span>{saving ? 'Menyimpan...' : 'Simpan Pengaturan Ongkir'}</span>
            </Button>
          </div>
        </form>
      </Card>

      <Card className="p-5 sm:p-6 lg:col-span-6">
        <div className="flex items-center gap-2 border-b border-[#DCE5DC] pb-3">
          <Calculator className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
          <h2 className="font-display text-base font-bold text-[#26352C]">
            Simulasi Tarif (Pembulatan ke Atas)
          </h2>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-[#788278]">
          Tambahan jarak setelah {formatDistanceKm(Number.isFinite(draftTariff.baseDistanceKm) ? draftTariff.baseDistanceKm : 0)} dibulatkan ke atas per kilometer yang dimulai. Jumlah bagian JEKIY dan Driver selalu tepat sama dengan total ongkir.
        </p>

        {validationError ? (
          <p className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
            Perbaiki nilai tarif untuk melihat simulasi perhitungan.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[460px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#DCE5DC] font-semibold text-[#788278]">
                  <th className="py-2.5 pr-3">Skenario</th>
                  <th className="py-2.5 pr-3">Total Ongkir</th>
                  <th className="py-2.5 pr-3">JEKIY ({draftTariff.jekiySharePercent}%)</th>
                  <th className="py-2.5">Driver ({draftTariff.driverSharePercent}%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#DCE5DC]">
                {previewRows.map((row) => {
                  if (!row.result.ok) return null;
                  const b = row.result.breakdown;
                  return (
                    <tr key={row.label} className="text-[#26352C]">
                      <td className="py-3 pr-3">
                        <p className="font-semibold">{row.label}</p>
                        <p className="text-[11px] text-[#788278] tabular-nums">
                          +{b.additionalKmBilled} km · +{b.totalUmkm - 1} UMKM ekstra
                        </p>
                      </td>
                      <td className="py-3 pr-3 font-bold text-[#245C43] tabular-nums">
                        {formatRupiah(b.totalShippingFee)}
                      </td>
                      <td className="py-3 pr-3 tabular-nums">
                        {formatRupiah(b.jekiyShare)}
                      </td>
                      <td className="py-3 font-semibold tabular-nums">
                        {formatRupiah(b.driverShare)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="mt-5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/70 p-4 text-xs text-[#788278]">
          <p className="font-semibold text-[#26352C]">Rumus Perhitungan Server-Side</p>
          <p className="mt-1.5 leading-relaxed">
            Database trigger PostgreSQL memvalidasi ulang snapshot tarif, jarak tambahan, biaya UMKM ekstra, serta bagi hasil JEKIY/Driver setiap kali pesanan disimpan atau jarak diverifikasi Admin.
          </p>
        </div>
      </Card>
    </div>
  );
}
