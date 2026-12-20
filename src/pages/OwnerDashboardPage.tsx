import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  MapPin,
  Plus,
  Store,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '@/src/hooks/useAuth';
import { DAY_LABELS_ID, DAY_ORDER } from '@/src/lib/schedule';
import { formatRupiah } from '@/src/lib/utils';
import {
  createLocation,
  createUmkmWithSchedule,
  fetchCategories,
  fetchLocations,
  fetchOwnerUmkmList,
  mapBusinessHoursToWeeklySchedule,
  updateOwnerUmkm,
  uploadUmkmCoverImage,
  upsertBusinessHours,
} from '@/src/services/umkmService';
import {
  createMenuItem,
  deleteMenuItem,
  updateMenuItem,
  uploadMenuItemImage,
} from '@/src/services/menuService';
import type {
  CategoryRow,
  DayOfWeek,
  LocationRow,
  UmkmJoinedRow,
  WeeklySchedule,
} from '@/src/types';
import {
  findNearbyExistingLocation,
  reverseGeocode,
} from '@/src/services/geocodingService';
import {
  LocationPickerMap,
  type PickedCoordinatesPayload,
} from '@/src/components/map/LocationPickerMap';
import { Button } from '@/src/components/ui/button';
import { Card } from '@/src/components/ui/card';
import { Input } from '@/src/components/ui/input';
import { UmkmMedia } from '@/src/components/umkm/UmkmMedia';

const DEFAULT_SCHEDULE: WeeklySchedule = {
  monday: { isOpen: true, openTime: '08:00', closeTime: '17:00' },
  tuesday: { isOpen: true, openTime: '08:00', closeTime: '17:00' },
  wednesday: { isOpen: true, openTime: '08:00', closeTime: '17:00' },
  thursday: { isOpen: true, openTime: '08:00', closeTime: '17:00' },
  friday: { isOpen: true, openTime: '08:00', closeTime: '17:00' },
  saturday: { isOpen: true, openTime: '08:00', closeTime: '17:00' },
  sunday: { isOpen: false },
};

const STATUS_LABELS: Record<string, string> = {
  pending: 'Menunggu Persetujuan Admin',
  approved: 'Disetujui · Tayang di Peta Publik',
  rejected: 'Ditolak · Perlu Perbaikan',
};

export function OwnerDashboardPage() {
  const { user } = useAuth();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [myBusinesses, setMyBusinesses] = useState<UmkmJoinedRow[]>([]);
  const [selectedUmkmId, setSelectedUmkmId] = useState<string | null>(null);

  // Create / Edit Business Form State
  const [editingId, setEditingId] = useState<string | null>(null);
  const [businessName, setBusinessName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [description, setDescription] = useState('');
  const [phone, setPhone] = useState('');
  const [whatsappNumber, setWhatsappNumber] = useState('');
  const [coverUrl, setCoverUrl] = useState<string>('');
  const [schedule, setSchedule] = useState<WeeklySchedule>(DEFAULT_SCHEDULE);
  const [savingBusiness, setSavingBusiness] = useState(false);
  const [uploadingCover, setUploadingCover] = useState(false);

  // Optional new Kotagajah location inline form with interactive Leaflet picker
  const [showNewLocation, setShowNewLocation] = useState(false);
  const [newLocName, setNewLocName] = useState('');
  const [newLocAddress, setNewLocAddress] = useState('');
  const [newLocVillage, setNewLocVillage] = useState('');
  const [newLocLat, setNewLocLat] = useState('');
  const [newLocLng, setNewLocLng] = useState('');
  const [savingLocation, setSavingLocation] = useState(false);
  const [isReverseGeocoding, setIsReverseGeocoding] = useState(false);
  const [reverseGeocodeError, setReverseGeocodeError] = useState<string | null>(null);
  const [locationFormError, setLocationFormError] = useState<string | null>(null);
  const reverseAbortRef = useRef<AbortController | null>(null);

  // Menu Creation Form State for selected UMKM
  const [menuName, setMenuName] = useState('');
  const [menuDesc, setMenuDesc] = useState('');
  const [menuPrice, setMenuPrice] = useState('15000');
  const [menuImageUrl, setMenuImageUrl] = useState('');
  const [uploadingMenuImg, setUploadingMenuImg] = useState(false);
  const [savingMenu, setSavingMenu] = useState(false);

  const loadOwnerWorkspace = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const [cats, locs, owned] = await Promise.all([
        fetchCategories(),
        fetchLocations(),
        fetchOwnerUmkmList(user.id),
      ]);
      setCategories(cats);
      setLocations(locs);
      setMyBusinesses(owned);
      if (cats.length > 0 && !categoryId) setCategoryId(cats[0].id);
      if (locs.length > 0 && !locationId) setLocationId(locs[0].id);
      if (owned.length > 0 && !selectedUmkmId) setSelectedUmkmId(owned[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data UMKM.');
    } finally {
      setLoading(false);
    }
  }, [user, categoryId, locationId, selectedUmkmId]);

  useEffect(() => {
    void loadOwnerWorkspace();
  }, [loadOwnerWorkspace]);

  useEffect(() => {
    return () => {
      reverseAbortRef.current?.abort();
    };
  }, []);

  const parsedNewLocLat =
    newLocLat.trim() !== '' && Number.isFinite(Number(newLocLat))
      ? Number(newLocLat)
      : null;
  const parsedNewLocLng =
    newLocLng.trim() !== '' && Number.isFinite(Number(newLocLng))
      ? Number(newLocLng)
      : null;

  const nearbyLocationMatch = useMemo(() => {
    if (parsedNewLocLat === null || parsedNewLocLng === null) return null;
    return findNearbyExistingLocation(locations, parsedNewLocLat, parsedNewLocLng, 20);
  }, [locations, parsedNewLocLat, parsedNewLocLng]);

  const resetBusinessForm = () => {
    setEditingId(null);
    setBusinessName('');
    setShortDescription('');
    setDescription('');
    setPhone('');
    setWhatsappNumber('');
    setCoverUrl('');
    setSchedule(DEFAULT_SCHEDULE);
    if (categories[0]) setCategoryId(categories[0].id);
    if (locations[0]) setLocationId(locations[0].id);
  };

  const startEditBusiness = (row: UmkmJoinedRow) => {
    setEditingId(row.id);
    setBusinessName(row.business_name);
    setCategoryId(row.category_id);
    setLocationId(row.location_id);
    setShortDescription(row.short_description ?? '');
    setDescription(row.description);
    setPhone(row.phone ?? '');
    setWhatsappNumber(row.whatsapp_number ?? '');
    setCoverUrl(row.image_url ?? '');
    setSchedule(mapBusinessHoursToWeeklySchedule(row.business_hours));
    setSelectedUmkmId(row.id);
    setFeedback(null);
    setError(null);
  };

  const handleCoverUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    setError(null);
    setUploadingCover(true);
    try {
      const url = await uploadUmkmCoverImage(user.id, file);
      setCoverUrl(url);
      setFeedback('Foto usaha berhasil diunggah ke bucket umkm-images.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunggah foto usaha.');
    } finally {
      setUploadingCover(false);
    }
  };

  const resetNewLocationForm = () => {
    reverseAbortRef.current?.abort();
    setNewLocName('');
    setNewLocAddress('');
    setNewLocVillage('');
    setNewLocLat('');
    setNewLocLng('');
    setIsReverseGeocoding(false);
    setReverseGeocodeError(null);
    setLocationFormError(null);
  };

  const handleUseExistingLocation = useCallback((existing: LocationRow) => {
    reverseAbortRef.current?.abort();
    setLocationId(existing.id);
    setShowNewLocation(false);
    resetNewLocationForm();
    setError(null);
    setFeedback(`Menggunakan titik lokasi bersama "${existing.name}".`);
  }, []);

  const handlePickMapCoordinates = useCallback(
    async (payload: PickedCoordinatesPayload) => {
      const { latitude, longitude, prefetchedAddress, prefetchedVillage } = payload;

      setLocationFormError(null);
      setReverseGeocodeError(null);
      setNewLocLat(latitude.toFixed(6));
      setNewLocLng(longitude.toFixed(6));

      reverseAbortRef.current?.abort();

      if (prefetchedAddress) {
        setNewLocAddress(prefetchedAddress);
        if (prefetchedVillage) setNewLocVillage(prefetchedVillage);
        setIsReverseGeocoding(false);
        return;
      }

      const controller = new AbortController();
      reverseAbortRef.current = controller;
      setIsReverseGeocoding(true);

      try {
        const result = await reverseGeocode(latitude, longitude, controller.signal);
        if (controller.signal.aborted) return;
        setNewLocAddress(result.address);
        if (result.village) setNewLocVillage(result.village);
      } catch (err) {
        if (controller.signal.aborted) return;
        setReverseGeocodeError(
          err instanceof Error
            ? err.message
            : 'Gagal mendapatkan alamat otomatis dari koordinat ini.'
        );
      } finally {
        if (!controller.signal.aborted) {
          setIsReverseGeocoding(false);
        }
      }
    },
    []
  );

  const handleCreateLocation = async (e?: FormEvent) => {
    e?.preventDefault();
    setError(null);
    setLocationFormError(null);

    if (parsedNewLocLat === null || parsedNewLocLng === null) {
      setLocationFormError(
        'Klik peta terlebih dahulu untuk menentukan titik koordinat lokasi usaha Anda.'
      );
      return;
    }

    const duplicate = findNearbyExistingLocation(
      locations,
      parsedNewLocLat,
      parsedNewLocLng,
      20
    );
    if (duplicate) {
      setLocationFormError(
        `Titik ini berjarak sekitar ${Math.round(duplicate.distanceMeters)} m dari lokasi "${duplicate.location.name}". Silakan klik "Gunakan Lokasi yang Sudah Ada" agar tidak membuat duplikat, atau geser pin ke lokasi yang berbeda.`
      );
      return;
    }

    setSavingLocation(true);
    try {
      const created = await createLocation({
        name: newLocName,
        address: newLocAddress,
        village: newLocVillage,
        latitude: parsedNewLocLat,
        longitude: parsedNewLocLng,
      });
      setLocations((prev) => [...prev, created]);
      setLocationId(created.id);
      setShowNewLocation(false);
      resetNewLocationForm();
      setFeedback(`Lokasi "${created.name}" berhasil ditambahkan dan dipilih.`);
    } catch (err) {
      setLocationFormError(
        err instanceof Error ? err.message : 'Gagal membuat lokasi baru.'
      );
    } finally {
      setSavingLocation(false);
    }
  };

  const handleSaveBusiness = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setError(null);
    setFeedback(null);
    setSavingBusiness(true);
    try {
      if (editingId) {
        await updateOwnerUmkm(editingId, user.id, {
          businessName,
          categoryId,
          locationId,
          shortDescription,
          description,
          phone,
          whatsappNumber,
          imageUrl: coverUrl || null,
        });
        await upsertBusinessHours(editingId, schedule);
        setFeedback('Data usaha dan jadwal operasional berhasil diperbarui.');
      } else {
        const created = await createUmkmWithSchedule(
          user.id,
          {
            businessName,
            categoryId,
            locationId,
            shortDescription,
            description,
            phone,
            whatsappNumber,
            imageUrl: coverUrl || null,
          },
          schedule
        );
        setSelectedUmkmId(created.id);
        resetBusinessForm();
        setFeedback(
          'UMKM berhasil didaftarkan dengan status Menunggu Persetujuan Admin.'
        );
      }
      await loadOwnerWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan data UMKM.');
    } finally {
      setSavingBusiness(false);
    }
  };

  const handleMenuImgUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    setError(null);
    setUploadingMenuImg(true);
    try {
      const url = await uploadMenuItemImage(user.id, file);
      setMenuImageUrl(url);
      setFeedback('Foto menu berhasil diunggah ke bucket menu-images.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunggah foto menu.');
    } finally {
      setUploadingMenuImg(false);
    }
  };

  const handleAddMenu = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedUmkmId) return;
    setError(null);
    setFeedback(null);
    setSavingMenu(true);
    try {
      await createMenuItem(selectedUmkmId, {
        name: menuName,
        description: menuDesc,
        price: Number(menuPrice),
        imageUrl: menuImageUrl || null,
        isAvailable: true,
      });
      setMenuName('');
      setMenuDesc('');
      setMenuPrice('15000');
      setMenuImageUrl('');
      await loadOwnerWorkspace();
      setFeedback('Item menu baru berhasil ditambahkan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambahkan menu.');
    } finally {
      setSavingMenu(false);
    }
  };

  const handleToggleMenuAvailability = async (menuId: string, nextVal: boolean) => {
    setError(null);
    try {
      await updateMenuItem(menuId, { isAvailable: nextVal });
      await loadOwnerWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui status menu.');
    }
  };

  const handleDeleteMenu = async (menuId: string) => {
    setError(null);
    try {
      await deleteMenuItem(menuId);
      await loadOwnerWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menghapus menu.');
    }
  };

  const updateDaySchedule = (
    day: DayOfWeek,
    patch: Partial<{ isOpen: boolean; openTime: string; closeTime: string }>
  ) => {
    setSchedule((prev) => ({
      ...prev,
      [day]: { ...prev[day], ...patch },
    }));
  };

  const activeBusiness =
    myBusinesses.find((b) => b.id === selectedUmkmId) ?? myBusinesses[0] ?? null;

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold text-[#5B8C68]">Portal Pemilik UMKM</p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-[#26352C] sm:text-3xl">
            Kelola Usaha, Jadwal &amp; Menu
          </h1>
          <p className="mt-1 text-sm text-[#788278]">
            Daftarkan Mitra UMKM JEKIY baru atau perbarui jadwal dan daftar menu usaha milik Anda.
          </p>
        </div>
        {editingId && (
          <Button type="button" variant="outline" size="sm" onClick={resetBusinessForm}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Daftarkan UMKM Baru</span>
          </Button>
        )}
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
        <div className="mt-6 h-64 animate-pulse rounded-2xl border border-[#DCE5DC] bg-white" />
      ) : (
        <div className="mt-6 grid gap-8 lg:grid-cols-12 lg:items-start">
          {/* Left: Business Form + Weekly Hours */}
          <Card className="p-6 lg:col-span-7">
            <h2 className="font-display text-lg font-bold text-[#26352C]">
              {editingId ? 'Ubah Data UMKM' : 'Daftarkan UMKM Baru'}
            </h2>
            <p className="mt-1 text-xs text-[#788278]">
              Setiap UMKM memiliki satu titik lokasi tetap (dapat memilih titik lokasi bersama yang sudah ada). Usaha baru berstatus Menunggu Persetujuan Admin.
            </p>

            <form onSubmit={handleSaveBusiness} className="mt-5 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="umkm-name" className="block text-xs font-semibold text-[#26352C]">
                    Nama Usaha
                  </label>
                  <Input
                    id="umkm-name"
                    required
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                    placeholder="Contoh: Warung Pecel Bu Rina"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="umkm-category" className="block text-xs font-semibold text-[#26352C]">
                    Kategori
                  </label>
                  <select
                    id="umkm-category"
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="h-11 w-full rounded-xl border border-[#DCE5DC] bg-white px-3 text-sm text-[#26352C]"
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="umkm-location" className="block text-xs font-semibold text-[#26352C]">
                    Titik Lokasi Jualan Tetap
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowNewLocation((prev) => !prev)}
                    className="text-xs font-semibold text-[#245C43] hover:underline cursor-pointer"
                  >
                    {showNewLocation ? 'Tutup Form Lokasi Baru' : '+ Tambah Titik Lokasi Baru'}
                  </button>
                </div>

                <select
                  id="umkm-location"
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  className="h-11 w-full rounded-xl border border-[#DCE5DC] bg-white px-3 text-sm text-[#26352C]"
                >
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.name} — {loc.address}
                    </option>
                  ))}
                </select>
              </div>

              {showNewLocation && (
                <div className="rounded-2xl border border-[#DCE5DC] bg-[#F8F5EC] p-4 space-y-4 sm:p-5">
                  <div className="space-y-0.5">
                    <p className="text-sm font-bold text-[#245C43]">
                      Tambah Titik Lokasi di Area Layanan JEKIY
                    </p>
                    <p className="text-xs text-[#788278]">
                      Pilih titik di peta agar koordinat dan alamat terisi otomatis. Anda tetap dapat menyempurnakan alamat secara manual.
                    </p>
                  </div>

                  <LocationPickerMap
                    latitude={parsedNewLocLat}
                    longitude={parsedNewLocLng}
                    existingLocations={locations}
                    isReverseGeocoding={isReverseGeocoding}
                    reverseGeocodeError={reverseGeocodeError}
                    onPickCoordinates={handlePickMapCoordinates}
                    onSelectExistingLocation={handleUseExistingLocation}
                  />

                  {nearbyLocationMatch && (
                    <div
                      role="status"
                      className="rounded-xl border border-[#5B8C68]/50 bg-[#E8F0E8] p-3.5 text-xs text-[#26352C] space-y-2"
                    >
                      <div className="flex items-start gap-2">
                        <MapPin
                          className="mt-0.5 h-4 w-4 shrink-0 text-[#245C43]"
                          aria-hidden="true"
                        />
                        <div className="space-y-0.5">
                          <p className="font-bold text-[#245C43]">
                            Lokasi serupa sudah terdaftar (sekitar{' '}
                            {Math.round(nearbyLocationMatch.distanceMeters)} m)
                          </p>
                          <p className="text-[#26352C]">
                            <span className="font-semibold">
                              {nearbyLocationMatch.location.name}
                            </span>{' '}
                            — {nearbyLocationMatch.location.address}
                          </p>
                          <p className="text-[11px] text-[#788278]">
                            Satu titik lokasi dapat digunakan bersama oleh beberapa UMKM agar tidak terjadi duplikasi.
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        onClick={() =>
                          handleUseExistingLocation(nearbyLocationMatch.location)
                        }
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Gunakan Lokasi yang Sudah Ada</span>
                      </Button>
                    </div>
                  )}

                  {locationFormError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800"
                    >
                      <AlertCircle
                        className="mt-0.5 h-4 w-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{locationFormError}</span>
                    </div>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="new-loc-name"
                        className="block text-[11px] font-semibold text-[#26352C]"
                      >
                        Nama Titik / Patokan
                      </label>
                      <Input
                        id="new-loc-name"
                        placeholder="Misal: Depan Pasar Sentral"
                        value={newLocName}
                        onChange={(e) => {
                          setNewLocName(e.target.value);
                          if (locationFormError) setLocationFormError(null);
                        }}
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="new-loc-village"
                        className="block text-[11px] font-semibold text-[#26352C]"
                      >
                        Kampung / Desa / Kelurahan
                      </label>
                      <Input
                        id="new-loc-village"
                        placeholder="Misal: Nama desa atau kelurahan"
                        value={newLocVillage}
                        onChange={(e) => setNewLocVillage(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="new-loc-address"
                        className="block text-[11px] font-semibold text-[#26352C]"
                      >
                        Alamat Lengkap Jalan
                      </label>
                      {isReverseGeocoding && (
                        <span className="text-[11px] text-[#5B8C68]">
                          Mengisi otomatis...
                        </span>
                      )}
                    </div>
                    <Input
                      id="new-loc-address"
                      placeholder="Terisi otomatis dari peta atau ketik manual"
                      value={newLocAddress}
                      onChange={(e) => {
                        setNewLocAddress(e.target.value);
                        if (locationFormError) setLocationFormError(null);
                      }}
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label
                        htmlFor="new-loc-lat"
                        className="block text-[11px] font-semibold text-[#26352C]"
                      >
                        Latitude
                      </label>
                      <Input
                        id="new-loc-lat"
                        type="number"
                        step="any"
                        placeholder="Otomatis dari pin peta"
                        value={newLocLat}
                        onChange={(e) => {
                          setNewLocLat(e.target.value);
                          if (locationFormError) setLocationFormError(null);
                        }}
                        className="tabular-nums"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor="new-loc-lng"
                        className="block text-[11px] font-semibold text-[#26352C]"
                      >
                        Longitude
                      </label>
                      <Input
                        id="new-loc-lng"
                        type="number"
                        step="any"
                        placeholder="Otomatis dari pin peta"
                        value={newLocLng}
                        onChange={(e) => {
                          setNewLocLng(e.target.value);
                          if (locationFormError) setLocationFormError(null);
                        }}
                        className="tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleCreateLocation()}
                      disabled={savingLocation || Boolean(nearbyLocationMatch)}
                    >
                      <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {savingLocation ? 'Menyimpan...' : 'Simpan Titik Lokasi'}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setShowNewLocation(false);
                        resetNewLocationForm();
                      }}
                    >
                      Batal
                    </Button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label htmlFor="umkm-short" className="block text-xs font-semibold text-[#26352C]">
                  Ringkasan Singkat
                </label>
                <Input
                  id="umkm-short"
                  value={shortDescription}
                  onChange={(e) => setShortDescription(e.target.value)}
                  placeholder="Satu kalimat singkat tentang menu andalan usaha Anda"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="umkm-desc" className="block text-xs font-semibold text-[#26352C]">
                  Deskripsi Usaha
                </label>
                <textarea
                  id="umkm-desc"
                  required
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Jelaskan menu utama, ciri khas, atau catatan lokasi usaha Anda..."
                  className="w-full rounded-xl border border-[#DCE5DC] bg-white px-4 py-2.5 text-sm text-[#26352C] placeholder:text-[#788278] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#245C43]"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="umkm-phone" className="block text-xs font-semibold text-[#26352C]">
                    Nomor Telepon
                  </label>
                  <Input
                    id="umkm-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="081234567890"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="umkm-wa" className="block text-xs font-semibold text-[#26352C]">
                    Nomor WhatsApp
                  </label>
                  <Input
                    id="umkm-wa"
                    type="tel"
                    value={whatsappNumber}
                    onChange={(e) => setWhatsappNumber(e.target.value)}
                    placeholder="081234567890"
                  />
                </div>
              </div>

              {/* Cover image upload */}
              <div className="space-y-2">
                <span className="block text-xs font-semibold text-[#26352C]">
                  Foto Utama UMKM (Bucket: umkm-images)
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] px-4 py-2.5 text-xs font-semibold text-[#26352C] hover:border-[#5B8C68]">
                    <Upload className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                    <span>{uploadingCover ? 'Mengunggah...' : 'Pilih Foto Usaha'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handleCoverUpload}
                      disabled={uploadingCover}
                      className="sr-only"
                    />
                  </label>
                  {coverUrl && (
                    <span className="text-xs text-[#245C43]">Foto terunggah siap disimpan</span>
                  )}
                </div>
              </div>

              {/* Independent 7-day Schedule */}
              <div className="space-y-2 border-t border-[#DCE5DC] pt-4">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#26352C]">
                  <Clock className="h-4 w-4 text-[#245C43]" aria-hidden="true" />
                  <span>Jadwal Operasional Mandiri (WIB)</span>
                </div>
                <div className="space-y-2">
                  {DAY_ORDER.map((day) => {
                    const entry = schedule[day];
                    return (
                      <div
                        key={day}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 px-3 py-2 text-xs"
                      >
                        <label className="flex items-center gap-2 font-semibold text-[#26352C] min-w-[100px] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={entry.isOpen}
                            onChange={(e) =>
                              updateDaySchedule(day, {
                                isOpen: e.target.checked,
                                openTime: entry.openTime ?? '08:00',
                                closeTime: entry.closeTime ?? '17:00',
                              })
                            }
                            className="accent-[#245C43]"
                          />
                          <span>{DAY_LABELS_ID[day]}</span>
                        </label>

                        {entry.isOpen ? (
                          <div className="flex items-center gap-2">
                            <input
                              type="time"
                              value={entry.openTime ?? '08:00'}
                              onChange={(e) =>
                                updateDaySchedule(day, { openTime: e.target.value })
                              }
                              className="rounded-lg border border-[#DCE5DC] bg-white px-2 py-1 text-xs tabular-nums"
                            />
                            <span className="text-[#788278]">–</span>
                            <input
                              type="time"
                              value={entry.closeTime ?? '17:00'}
                              onChange={(e) =>
                                updateDaySchedule(day, { closeTime: e.target.value })
                              }
                              className="rounded-lg border border-[#DCE5DC] bg-white px-2 py-1 text-xs tabular-nums"
                            />
                          </div>
                        ) : (
                          <span className="text-[#788278]">Tutup</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <Button type="submit" disabled={savingBusiness} className="w-full sm:w-auto">
                {savingBusiness
                  ? 'Menyimpan...'
                  : editingId
                    ? 'Simpan Perubahan UMKM'
                    : 'Daftarkan UMKM'}
              </Button>
            </form>
          </Card>

          {/* Right: Owned Businesses & Menu Management */}
          <div className="space-y-6 lg:col-span-5">
            <Card className="p-6">
              <h2 className="font-display text-lg font-bold text-[#26352C]">
                Usaha Terdaftar Milik Anda
              </h2>

              {myBusinesses.length === 0 ? (
                <div className="mt-4 rounded-xl border border-dashed border-[#DCE5DC] bg-[#F8F5EC]/60 p-6 text-center">
                  <Store className="mx-auto h-7 w-7 text-[#5B8C68]" aria-hidden="true" />
                  <p className="mt-2 text-xs text-[#788278]">
                    Anda belum mendaftarkan UMKM. Gunakan formulir di sebelah kiri untuk mengajukan UMKM pertama Anda.
                  </p>
                </div>
              ) : (
                <ul className="mt-4 space-y-3">
                  {myBusinesses.map((row) => (
                    <li
                      key={row.id}
                      className="rounded-xl border border-[#DCE5DC] bg-[#F8F5EC]/50 p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-[#26352C]">
                            {row.business_name}
                          </p>
                          <p className="mt-0.5 text-xs text-[#788278]">
                            {row.category?.name} · {row.location?.name}
                          </p>
                          <p className="mt-1 text-xs font-semibold text-[#245C43]">
                            {STATUS_LABELS[row.status] ?? row.status}
                          </p>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => startEditBusiness(row)}
                          >
                            Edit
                          </Button>
                          <button
                            type="button"
                            onClick={() => setSelectedUmkmId(row.id)}
                            className="text-[11px] font-semibold text-[#245C43] hover:underline cursor-pointer"
                          >
                            Kelola Menu ({row.menus?.length ?? 0})
                          </button>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {activeBusiness && (
              <Card className="p-6">
                <h2 className="font-display text-lg font-bold text-[#26352C]">
                  Menu: {activeBusiness.business_name}
                </h2>
                <p className="mt-1 text-xs text-[#788278]">
                  Hanya menu yang ditandai tersedia yang muncul di halaman publik.
                </p>

                <form onSubmit={handleAddMenu} className="mt-4 space-y-3 border-b border-[#DCE5DC] pb-5">
                  <Input
                    required
                    placeholder="Nama menu (misal: Nasi Uduk Ayam)"
                    value={menuName}
                    onChange={(e) => setMenuName(e.target.value)}
                  />
                  <Input
                    placeholder="Deskripsi singkat menu"
                    value={menuDesc}
                    onChange={(e) => setMenuDesc(e.target.value)}
                  />
                  <div className="grid grid-cols-2 gap-3">
                    <Input
                      required
                      type="number"
                      min={0}
                      placeholder="Harga (IDR)"
                      value={menuPrice}
                      onChange={(e) => setMenuPrice(e.target.value)}
                    />
                    <label className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#DCE5DC] bg-[#F8F5EC] px-3 text-xs font-semibold text-[#26352C] hover:border-[#5B8C68]">
                      <Upload className="h-3.5 w-3.5 text-[#245C43]" aria-hidden="true" />
                      <span>{uploadingMenuImg ? 'Unggah...' : 'Foto Menu'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleMenuImgUpload}
                        disabled={uploadingMenuImg}
                        className="sr-only"
                      />
                    </label>
                  </div>
                  <Button type="submit" size="sm" disabled={savingMenu}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{savingMenu ? 'Menambah...' : 'Tambah Menu'}</span>
                  </Button>
                </form>

                <div className="mt-4 space-y-3">
                  {(activeBusiness.menus ?? []).length === 0 ? (
                    <p className="text-xs text-[#788278]">Belum ada item menu.</p>
                  ) : (
                    activeBusiness.menus.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-3 rounded-xl border border-[#DCE5DC] bg-white p-3"
                      >
                        <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg">
                          <UmkmMedia
                            imageUrl={m.image_url ?? undefined}
                            alt={m.name}
                            title={m.name}
                            className="h-full w-full"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-bold text-[#26352C]">
                            {m.name}
                          </p>
                          <p className="text-xs font-semibold text-[#245C43] tabular-nums">
                            {formatRupiah(m.price)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleToggleMenuAvailability(m.id, !m.is_available)
                          }
                          className="text-[11px] font-semibold text-[#5B8C68] hover:underline cursor-pointer whitespace-nowrap"
                        >
                          {m.is_available ? 'Tersedia' : 'Habis'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteMenu(m.id)}
                          aria-label={`Hapus ${m.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#788278] hover:bg-red-50 hover:text-red-700 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
