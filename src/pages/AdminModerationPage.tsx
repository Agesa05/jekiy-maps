import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import {
  fetchAllUmkmForModeration,
  updateUmkmModerationStatus,
} from '@/src/services/adminService';
import type { ModerationStatus, UmkmJoinedRow } from '@/src/types';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';

export function AdminModerationPage() {
  const [items, setItems] = useState<UmkmJoinedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAllUmkmForModeration();
      setItems(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data moderasi.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const handleDecision = async (umkmId: string, status: ModerationStatus) => {
    setUpdatingId(umkmId);
    setError(null);
    setFeedback(null);
    try {
      await updateUmkmModerationStatus(umkmId, status);
      setFeedback(`Status UMKM berhasil diubah menjadi "${status}".`);
      await loadQueue();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui status.');
    } finally {
      setUpdatingId(null);
    }
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="flex items-start gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#E8F0E8] text-[#245C43]">
          <ShieldCheck className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <p className="text-xs font-semibold text-[#5B8C68]">Panel Administrator</p>
          <h1 className="font-display text-2xl font-extrabold text-[#26352C]">
            Moderasi Persetujuan UMKM
          </h1>
          <p className="mt-1 text-sm text-[#788278]">
            Hanya Mitra UMKM JEKIY dengan status <strong>approved</strong> yang ditampilkan pada Peta UMKM publik.
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="mt-5 flex items-start gap-2 rounded-xl border border-[#DCE5DC] bg-[#E8F0E8] p-3.5 text-xs text-[#245C43]"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {loading ? (
        <div className="mt-6 h-56 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
      ) : items.length === 0 ? (
        <Card className="mt-6 p-10 text-center text-sm text-[#788278]">
          Belum ada pengajuan UMKM di basis data.
        </Card>
      ) : (
        <div className="mt-6 space-y-4">
          {items.map((row) => (
            <Card key={row.id} className="p-5">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#788278]">
                    <span className="font-semibold text-[#5B8C68]">
                      {row.category?.name ?? 'Kategori'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Status: <strong className="text-[#26352C]">{row.status}</strong></span>
                  </div>
                  <h2 className="text-base font-bold text-[#26352C]">
                    {row.business_name}
                  </h2>
                  <p className="text-xs text-[#788278]">
                    Lokasi: {row.location?.name} ({row.location?.address})
                  </p>
                  <p className="text-xs text-[#788278] max-w-2xl">
                    {row.description}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={updatingId === row.id || row.status === 'approved'}
                    onClick={() => handleDecision(row.id, 'approved')}
                  >
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Setujui</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={updatingId === row.id || row.status === 'rejected'}
                    onClick={() => handleDecision(row.id, 'rejected')}
                  >
                    <XCircle className="h-4 w-4" aria-hidden="true" />
                    <span>Tolak</span>
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
