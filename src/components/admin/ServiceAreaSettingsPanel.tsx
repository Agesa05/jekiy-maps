import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Info,
  Loader2,
  MapPin,
  Plus,
  Save,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  deleteServiceAreaAsAdmin,
  fetchJastipSettings,
  fetchServiceAreas,
  updateJastipSettingsAsAdmin,
  upsertServiceAreaAsAdmin,
} from '@/src/services/jastipService';
import { formatRupiah } from '@/src/lib/utils';
import type { JastipSettingsRow, ServiceAreaRow } from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import {
  LocationPickerMap,
  type PickedCoordinatesPayload,
} from '@/src/components/map/LocationPickerMap';
import { PICKER_KOTAGAJAH_CENTER } from '@/src/services/geocodingService';

interface ServiceAreaSettingsPanelProps {
  onUpdated?: () => Promise<void>;
}

export function ServiceAreaSettingsPanel({ onUpdated }: ServiceAreaSettingsPanelProps) {
  const [areas, setAreas] = useState<ServiceAreaRow[]>([]);
  const [areasAvailable, setAreasAvailable] = useState(true);
  const [settings, setSettings] = useState<JastipSettingsRow | null>(null);
  const [settingsAvailable, setSettingsAvailable] = useState(true);
  const [loading, setLoading] = useState(true);

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Jastip service fee & driver offer timeout form
  const [isFeeConfigured, setIsFeeConfigured] = useState(false);
  const [jastipFeeInput, setJastipFeeInput] = useState('');
  const [offerTimeoutInput, setOfferTimeoutInput] = useState('90');
  const [settingsNotes, setSettingsNotes] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);

  // Add / edit service area form
  const [editingAreaId, setEditingAreaId] = useState<string | null>(null);
  const [areaName, setAreaName] = useState('');
  const [areaLat, setAreaLat] = useState<number | null>(null);
  const [areaLng, setAreaLng] = useState<number | null>(null);
  const [areaRadiusKm, setAreaRadiusKm] = useState('6.5');
  const [areaPriority, setAreaPriority] = useState('1');
  const [areaActive, setAreaActive] = useState(true);
  const [areaNotes, setAreaNotes] = useState('');
  const [savingArea, setSavingArea] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [areasRes, settingsRes] = await Promise.all([
        fetchServiceAreas(),
        fetchJastipSettings(),
      ]);
      setAreas(areasRes.areas);
      setAreasAvailable(areasRes.tableAvailable);
      setSettings(settingsRes.settings);
      setSettingsAvailable(settingsRes.tableAvailable);

      setIsFeeConfigured(Boolean(settingsRes.settings.is_configured));
      setJastipFeeInput(
        settingsRes.settings.jastip_service_fee !== null &&
          settingsRes.settings.jastip_service_fee !== undefined
          ? String(settingsRes.settings.jastip_service_fee)
          : '',
      );
      setOfferTimeoutInput(String(settingsRes.settings.offer_timeout_seconds ?? 90));
      setSettingsNotes(settingsRes.settings.notes ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat pengaturan wilayah & Jastip.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const resetAreaForm = () => {
    setEditingAreaId(null);
    setAreaName('');
    setAreaLat(null);
    setAreaLng(null);
    setAreaRadiusKm('6.5');
    setAreaPriority('1');
    setAreaActive(true);
    setAreaNotes('');
  };

  const handleEditArea = (area: ServiceAreaRow) => {
    setEditingAreaId(area.id);
    setAreaName(area.name);
    setAreaLat(Number(area.center_latitude));
    setAreaLng(Number(area.center_longitude));
    setAreaRadiusKm(String(area.radius_km));
    setAreaPriority(String(area.priority));
    setAreaActive(area.is_active);
    setAreaNotes(area.notes ?? '');
    setFeedback(null);
    setError(null);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSavingSettings(true);
    try {
      await updateJastipSettingsAsAdmin({
        isConfigured: isFeeConfigured,
        jastipServiceFee: isFeeConfigured ? Number(jastipFeeInput) : null,
        offerTimeoutSeconds: Number(offerTimeoutInput),
        notes: settingsNotes,
      });
      setFeedback('Pengaturan biaya layanan Jastip & batas waktu respons driver berhasil disimpan.');
      await loadAll();
      if (onUpdated) await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan Jastip.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveArea = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    if (areaLat === null || areaLng === null) {
      setError('Pilih titik pusat wilayah pada peta terlebih dahulu.');
      return;
    }

    setSavingArea(true);
    try {
      await upsertServiceAreaAsAdmin({
        id: editingAreaId ?? undefined,
        name: areaName,
        centerLatitude: areaLat,
        centerLongitude: areaLng,
        radiusKm: Number(areaRadiusKm),
        isActive: areaActive,
        priority: Number(areaPriority) || 1,
        notes: areaNotes,
      });
      setFeedback(
        editingAreaId
          ? `Wilayah layanan "${areaName.trim()}" berhasil diperbarui.`
          : `Wilayah layanan "${areaName.trim()}" berhasil ditambahkan.`,
      );
      resetAreaForm();
      await loadAll();
      if (onUpdated) await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan wilayah layanan.');
    } finally {
      setSavingArea(false);
    }
  };

  const handleDeleteArea = async (area: ServiceAreaRow) => {
    setDeletingId(area.id);
    setError(null);
    setFeedback(null);
    try {
      await deleteServiceAreaAsAdmin(area.id);
      setFeedback(`Wilayah layanan "${area.name}" telah dihapus.`);
      if (editingAreaId === area.id) resetAreaForm();
      await loadAll();
      if (onUpdated) await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus wilayah layanan.');
    } finally {
      setDeletingId(null);
    }
  };

  const handlePickAreaCenter = (payload: PickedCoordinatesPayload) => {
    setAreaLat(payload.latitude);
    setAreaLng(payload.longitude);
  };

  const defaultCenter: [number, number] = areas[0]
    ? [areas[0].center_latitude, areas[0].center_longitude]
    : PICKER_KOTAGAJAH_CENTER;

  if (loading) {
    return <div className="h-64 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />;
  }

  return (
    <div className="space-y-6">
      {(!areasAvailable || !settingsAvailable) && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            Tabel konfigurasi area layanan &amp; Jastip belum aktif. Jalankan migration{' '}
            <code className="font-mono font-semibold">012_jastip_custom_and_service_areas.sql</code>{' '}
            di Supabase SQL Editor agar perubahan dapat disimpan.
          </span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3 text-xs text-[#245C43]"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Jastip service fee & driver offer timeout */}
        <Card className="p-5 sm:p-6 lg:col-span-5">
          <div className="flex items-center gap-2 border-b border-[#DCE5DC] pb-3">
            <Wallet className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
            <h2 className="font-display text-base font-bold text-[#26352C]">
              Biaya Layanan Jastip &amp; Timeout Driver
            </h2>
          </div>

          <form onSubmit={(e) => void handleSaveSettings(e)} className="mt-4 space-y-4">
            <div className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/70 p-3.5 space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-[#26352C] cursor-pointer">
                <input
                  type="checkbox"
                  checked={isFeeConfigured}
                  onChange={(e) => setIsFeeConfigured(e.target.checked)}
                  className="h-4 w-4 rounded accent-[#245C43]"
                />
                <span>Aktifkan Tarif Biaya Layanan Jastip</span>
              </label>
              <p className="text-[11px] text-[#788278] leading-relaxed">
                Biaya layanan jastip disimpan terpisah dari ongkir pengantaran reguler. Jika belum diaktifkan, sistem tidak menetapkan angka tarif sendiri.
              </p>
            </div>

            {isFeeConfigured && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#26352C]">
                  Biaya Layanan Jastip per Permintaan (Rp)
                </label>
                <Input
                  type="number"
                  min={0}
                  step={500}
                  required
                  value={jastipFeeInput}
                  onChange={(e) => setJastipFeeInput(e.target.value)}
                  placeholder="Contoh: 5000"
                />
              </div>
            )}

            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#26352C]">
                <Clock className="h-3.5 w-3.5 text-[#5B8C68]" aria-hidden="true" />
                <span>Waktu Respons Penawaran Driver (detik)</span>
              </label>
              <Input
                type="number"
                min={30}
                max={600}
                step={5}
                required
                value={offerTimeoutInput}
                onChange={(e) => setOfferTimeoutInput(e.target.value)}
              />
              <p className="mt-1 text-[11px] text-[#788278]">
                Berlaku untuk penawaran otomatis Pesanan Reguler maupun Jastip Custom (30–600 detik).
              </p>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-semibold text-[#26352C]">
                Catatan Konfigurasi (Opsional)
              </label>
              <Input
                value={settingsNotes}
                onChange={(e) => setSettingsNotes(e.target.value)}
                placeholder="Catatan internal tarif / operasional"
              />
            </div>

            <div className="flex items-center justify-between border-t border-[#DCE5DC] pt-3">
              <span className="text-[11px] text-[#788278]">
                Status:{' '}
                <strong className={settings?.is_configured ? 'text-[#245C43]' : 'text-amber-700'}>
                  {settings?.is_configured && settings.jastip_service_fee !== null
                    ? formatRupiah(settings.jastip_service_fee)
                    : 'Belum dikonfigurasi'}
                </strong>
              </span>
              <Button type="submit" size="sm" disabled={savingSettings || !settingsAvailable}>
                {savingSettings ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-4 w-4" aria-hidden="true" />
                )}
                <span>Simpan</span>
              </Button>
            </div>
          </form>
        </Card>

        {/* Active service areas list */}
        <Card className="p-5 sm:p-6 lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between gap-2 border-b border-[#DCE5DC] pb-3">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
              <h2 className="font-display text-base font-bold text-[#26352C]">
                Wilayah Layanan Aktif ({areas.length})
              </h2>
            </div>
            {editingAreaId && (
              <Button type="button" variant="outline" size="sm" onClick={resetAreaForm}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tambah Baru</span>
              </Button>
            )}
          </div>

          {areas.length === 0 ? (
            <p className="text-xs text-[#788278]">
              Belum ada wilayah layanan tersimpan. Tambahkan wilayah pertama melalui formulir di bawah.
            </p>
          ) : (
            <ul className="space-y-2.5">
              {areas.map((area) => (
                <li
                  key={area.id}
                  className="flex flex-col gap-2 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/60 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-bold text-[#26352C]">{area.name}</p>
                      <span
                        className={
                          area.is_active
                            ? 'rounded bg-[#E8F0E8] px-2 py-0.5 text-[10px] font-bold text-[#245C43]'
                            : 'rounded bg-neutral-100 px-2 py-0.5 text-[10px] font-bold text-neutral-600'
                        }
                      >
                        {area.is_active ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#788278] tabular-nums">
                      Pusat: {Number(area.center_latitude).toFixed(5)},{' '}
                      {Number(area.center_longitude).toFixed(5)} · Radius: {area.radius_km} km ·
                      Prioritas #{area.priority}
                    </p>
                    {area.notes && (
                      <p className="mt-0.5 text-[11px] text-[#788278]">{area.notes}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleEditArea(area)}
                    >
                      Ubah
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={deletingId === area.id}
                      className="border-red-200 text-red-700 hover:bg-red-50"
                      onClick={() => void handleDeleteArea(area)}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {/* Add/Edit Service Area Form */}
          <form onSubmit={(e) => void handleSaveArea(e)} className="border-t border-[#DCE5DC] pt-4 space-y-3">
            <p className="text-xs font-bold text-[#245C43]">
              {editingAreaId ? 'Ubah Wilayah Layanan' : 'Tambah Wilayah Layanan Baru'}
            </p>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Nama Wilayah (Kecamatan / Kota / Area) *
                </label>
                <Input
                  required
                  value={areaName}
                  onChange={(e) => setAreaName(e.target.value)}
                  placeholder="Contoh: Kecamatan Kotagajah / Kec. Punggur"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Radius (km) *
                </label>
                <Input
                  type="number"
                  min={0.5}
                  max={200}
                  step={0.5}
                  required
                  value={areaRadiusKm}
                  onChange={(e) => setAreaRadiusKm(e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Prioritas
                </label>
                <Input
                  type="number"
                  min={1}
                  step={1}
                  value={areaPriority}
                  onChange={(e) => setAreaPriority(e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-semibold text-[#26352C]">
                  Catatan Area (Opsional)
                </label>
                <Input
                  value={areaNotes}
                  onChange={(e) => setAreaNotes(e.target.value)}
                  placeholder="Misal: Meliputi desa sekitar pasar dan pusat kecamatan"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs font-medium text-[#26352C] cursor-pointer">
              <input
                type="checkbox"
                checked={areaActive}
                onChange={(e) => setAreaActive(e.target.checked)}
                className="h-4 w-4 rounded accent-[#245C43]"
              />
              <span>Aktifkan wilayah layanan ini</span>
            </label>

            <LocationPickerMap
              latitude={areaLat}
              longitude={areaLng}
              existingLocations={[]}
              isReverseGeocoding={false}
              reverseGeocodeError={null}
              onPickCoordinates={handlePickAreaCenter}
              onSelectExistingLocation={() => undefined}
              instructionText="Klik peta untuk menentukan titik pusat wilayah layanan"
              searchPlaceholder="Cari kecamatan, kota, atau patokan pusat wilayah..."
              defaultCenter={defaultCenter}
              defaultZoom={12}
              serviceAreas={areas}
            />

            <div className="flex justify-end gap-2 pt-2">
              {editingAreaId && (
                <Button type="button" variant="outline" size="sm" onClick={resetAreaForm}>
                  Batal
                </Button>
              )}
              <Button type="submit" size="sm" disabled={savingArea || !areasAvailable}>
                {savingArea ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Save className="h-4 w-4" aria-hidden="true" />
                )}
                <span>{editingAreaId ? 'Simpan Perubahan Area' : 'Tambah Wilayah Layanan'}</span>
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
