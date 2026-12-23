# STAGING READINESS CHECKLIST — JEKIY Migration 014 & Edge Function `verify-regular-order-address`

> **STATUS SAAT INI: `BELUM SIAP PRODUKSI`**
> - Migration 014 **belum** dijalankan ke database produksi.
> - Edge Function `verify-regular-order-address` **belum** di-deploy ke produksi.
> - Jangan menyatakan siap produksi sebelum **seluruh** langkah staging dan skenario end-to-end di bawah ini berstatus **LULUS**.

---

## 1. Jaminan Tidak Ada Perubahan Aturan Bisnis Inti

| Aturan Bisnis | Sumber Kebenaran | Status di Migration 014 |
| --- | --- | --- |
| **DP 70%** untuk subtotal produk `> Rp30.000` (tidak termasuk ongkir) | `compute_order_shipping_fields()` (`012:1536–1572`) | **Tidak diubah** (`dp_required`, `dp_percent = 70.00`, `dp_amount = ROUND(basis * 0.70)`) |
| **Jastip Custom** (harga aktual, persetujuan pembeli, DP 70%, fee terpisah) | `compute_order_shipping_fields()` (`012:1306–1350`, `1536–1581`) | **Tidak diubah** (`guard_unverified_regular_order_geo` keluar lebih awal untuk non-`regular`) |
| **Formula ongkir** (`base_fee`, `CEIL(additional_dist) * extra_fee_per_km`, `extra_umkm_fee`) | `compute_order_shipping_fields()` (`012:1594–1613`) | **Tidak diubah** (hanya sumber `route_distance_km` yang kini wajib dari backend tepercaya/Admin) |
| **Komisi & bagi hasil JEKIY vs Driver** (`snapshot_jekiy_share_percent` / `snapshot_driver_share_percent`) | `compute_order_shipping_fields()` (`012:1600–1601`) & trigger `trg_orders_record_driver_commission` (`009:356`) | **Tidak diubah** |
| **Pesanan reguler lama (`address_verification_status IS NULL`)** | `guard_unverified_regular_order_geo()` (`014:549–551`) | **Tetap berjalan tanpa dipaksa verifikasi ulang** |

---

## 2. Audit Hubungan Trigger `trg_orders_compute_shipping` vs `trg_orders_z_guard_unverified_regular_geo`

PostgreSQL menjalankan trigger `BEFORE` baris-per-baris secara **alfabetis** berdasarkan nama:
1. **`trg_orders_compute_shipping`** (`012:1709`) — berjalan **PERTAMA**.
2. **`trg_orders_z_guard_unverified_regular_geo`** (`014:649`) — berjalan **KEDUA** (prefix `z_` **wajib dipertahankan**).

### Matriks Interaksi
| Operasi | `trg_orders_compute_shipping` (ke-1) | `trg_orders_z_guard_unverified_regular_geo` (ke-2) | Hasil Akhir |
| --- | --- | --- | --- |
| **Direct INSERT non-admin (`regular`)** | Sementara menyetel `service_area_status = 'inside'` (`012:1352`); bila browser mengirim `routing_status = 'calculated'`, sementara menghitung ongkir & bagi hasil (`012:1594–1613`). | Menghapus `routing_provider`, `route_distance_km`, `total_shipping_fee`, `jekiy_share`, `driver_share`, `total_estimated_payment`, `final_payment_due`, serta menyetel ulang `address_verification_status` ke `'unverified'` atau `'out_of_area'` (`014:479–545`). | **Aman** (koordinat & jarak browser tidak dipercaya). |
| **Direct INSERT oleh Admin (`regular`)** | Menyetel `service_area_status = 'inside'` (`012:1352`). | Keluar lebih awal saat `v_is_admin = true` pada `INSERT` (`014:474–476`). | **Catatan Risiko #R3:** Admin disarankan selalu memakai `create_regular_order_atomic()` agar status tetap `'unverified'`. |
| **UPDATE oleh backend (`in_area`, `v_route_valid = true`)** | Melihat `NEW.routing_status = 'calculated'` dan `route_distance_km`, lalu menghitung `total_shipping_fee`, `jekiy_share`, `driver_share` memakai formula asli (`012:1594–1613`). | Melihat `NEW.total_shipping_fee IS NOT NULL` sehingga mengizinkan transisi ke `'awaiting_price_confirmation'` bila stok tersedia (`014:589–602`). | **Aman** — *bergantung mutlak pada urutan alfabetis.* |
| **UPDATE oleh backend (`routing_failed`) atau `driver_verify_regular_address`** | Melihat `NEW.routing_status <> 'calculated'`, lalu mengosongkan seluruh kolom kalkulasi ongkir & bagi hasil ke `NULL` (`012:1614–1623`). | Memastikan status pembelian/konfirmasi harga/DP tetap terkunci (`014:589–640`). | **Aman** (tidak ada ongkir lama tersisa). |
| **Direct UPDATE non-admin (driver)** | Memulihkan `OLD.*` untuk kolom keuangan, area, DP, routing, dan validasi transisi status (`012:1438–1530`). | Turut memulihkan `OLD.delivery_latitude`, `OLD.delivery_longitude`, `OLD.delivery_address`, `OLD.address_verification_*`, `OLD.driver_check_*`, `OLD.buyer_price_approved_*` (`014:555–581`). | **Aman** (pertahanan berlapis). |

> **Peringatan Kritis:** Jika di masa depan ada migrasi yang mengganti nama `trg_orders_z_guard_unverified_regular_geo` sehingga berada sebelum `trg_orders_compute_shipping`, maka (a) direct INSERT akan tertimpa balik menjadi `'inside'`, dan (b) `awaiting_price_confirmation` akan selalu ditolak karena `NEW.total_shipping_fee` masih `NULL`.

---

## 3. Audit `resolve_order_issue_as_admin` (`012:2743–2812`)

Fungsi saat ini memvalidasi `public.is_admin()`, mengosongkan `issue_category`/`issue_description`, dan saat `p_next_status IN ('waiting_driver', 'awaiting_area_approval')` menyetel `orders.driver_id = NULL` dan `driver_accepted_at = NULL`.

### Celah yang Ditemukan (Jangan Diubah pada Migration 014; Rencanakan untuk Migration 015)
1. **Tidak melepas baris aktif di `public.order_assignments` (`008:157–171`):** Baris lama tetap `is_active = true` meski `orders.driver_id` sudah `NULL`. Padahal tabel tersebut memiliki unique index `idx_order_assignments_one_active ON public.order_assignments(order_id) WHERE is_active = true`. Ini menyebabkan desinkronisasi state dan berpotensi mengganggu re-dispatch/riwayat tugas.
2. **Tidak membersihkan `driver_assigned_at` dan `driver_assigned_by`** saat melepas driver.
3. **Tidak mereset `service_area_review_status` atau `address_verification_status`** ketika dikembalikan ke `'waiting_driver'`. Pesanan bisa tetap terjebak di antrean pengecualian Admin atau diterima driver baru dengan flag `'out_of_area'`.
4. **Tidak mengosongkan `dispatch_offer_expires_at`, `issue_reported_at`, dan `issue_reported_by`**.
5. **Tidak memblokir pembukaan ulang pesanan yang sudah `'completed'` atau `'cancelled'`**.
6. **Tidak memblokir `p_next_status IN ('driver_assigned', 'checking_availability')` ketika `driver_id IS NULL`**.
7. **Saat `p_next_status = 'cancelled'`**, tidak melepas `order_assignments` aktif dan tidak mengembalikan ketersediaan driver jika perlu.
8. **Untuk `custom_jastip`**, tidak memvalidasi `buyer_price_approved_at` ketika diarahkan ke `awaiting_dp_payment` (karena `guard_unverified_regular_order_geo` hanya menjaga `order_type = 'regular'`).
9. **Belum membungkus `set_config('jekiy.system_rpc', 'off', true)` dalam blok `EXCEPTION`** (meski transaksi yang gagal otomatis me-rollback nilai `is_local = true`).

### Rekomendasi Perbaikan (Migration 015 terpisah — bukan bagian dari 014)
- Pada `p_next_status IN ('waiting_driver', 'awaiting_area_approval', 'cancelled')`, jalankan `UPDATE public.order_assignments SET is_active = false, unassigned_at = now(), change_reason = ... WHERE order_id = p_order_id AND is_active = true;` serta bersihkan `driver_assigned_at`, `driver_assigned_by`, `dispatch_offer_expires_at`.
- Tolak pemanggilan pada pesanan `status IN ('completed', 'cancelled')`.
- Tolak `p_next_status IN ('driver_assigned', 'checking_availability')` jika `v_order.driver_id IS NULL`.
- Jika `p_next_status = 'waiting_driver'` dari kendala alamat yang sudah diputuskan boleh dicari ulang driver-nya, set `service_area_review_status = 'not_required'` (atau wajibkan keputusan lewat `review_regular_order_area_as_admin` agar status alamat konsisten).
- Gunakan query **Bagian 7** pada `014_staging_readonly_audit.sql` untuk memantau apakah ada baris `order_assignments` menggantung.

---

## 4. Rekomendasi Rate Limit untuk `driver_verify_regular_address` (Tanpa Mengubah Aturan Bisnis)

Saat ini `driver_verify_regular_address` (`014:1187–1384`) sudah membatasi hanya driver yang ditugaskan / Admin, status tertentu, dan sebelum persetujuan harga/DP, tetapi belum membatasi laporan pengecualian berulang yang dapat membanjiri `admin_notifications` dan `order_address_verification_logs`.

### Rekomendasi Bertahap (Migration 015 — tanpa mengubah alur eskalasi maupun keputusan Admin)
1. **Cooldown per `(order_id, actor_id)`:** tolak laporan baru dengan pesan ramah jika masih ada log `verification_source = 'driver_exception_report'` oleh driver yang sama untuk pesanan yang sama dalam **60 detik** terakhir (pengecualian untuk `v_is_admin = true`).
2. **Batas maksimum per pesanan per driver:** maksimal **3 laporan** `driver_exception_report` per `(order_id, actor_id)` dalam **15 menit** (setelah itu arahkan driver menghubungi Admin lewat WhatsApp/manual).
3. **Deduplikasi notifikasi Admin (opsional, lebih ramah UX):** tetap catat ke `order_address_verification_logs`, tetapi tahan insert `admin_notifications` baru jika masih ada notifikasi `address_issue` belum dibaca untuk `order_id` yang sama dalam **5 menit**.
4. **Indeks pendukung** untuk query rate-limit agar tetap ringan:
   `CREATE INDEX IF NOT EXISTS idx_addr_verif_logs_rate ON public.order_address_verification_logs (order_id, actor_id, created_at DESC) WHERE verification_source = 'driver_exception_report';`
5. **Di Edge Function (`verify-regular-order-address`):** tambahkan pembatasan per `(user.id, orderId)` (mis. maks 5 percobaan per menit) agar kuota upstream OSRM tidak mudah habis oleh klik berulang/bot.
6. Jalankan query **Bagian 8F** di `014_staging_readonly_audit.sql` pada staging untuk memverifikasi apakah angka cooldown perlu disesuaikan.

---

## 5. Urutan Penerapan Migration 014 pada **STAGING**

1. **Siapkan environment STAGING terpisah** (project Supabase staging, **bukan** project produksi).
2. **Verifikasi Migration 001–013 sudah terpasang lengkap** di staging (`profiles`, `service_areas`, `shipping_settings` id=1, `jastip_settings` id=1, `orders`, `order_stops`, `order_items`, `order_assignments`, `order_activity_logs`, `admin_notifications`).
3. **Ambil backup/snapshot database staging** sebelum menerapkan 014.
4. **Jalankan pre-flight audit read-only** (Bagian 1, 2, 4, 5, 7, 8 dari `supabase/staging/014_staging_readonly_audit.sql`) untuk mencatat kondisi awal (`baseline`).
5. **Terapkan `supabase/migrations/014_atomic_regular_order_creation.sql` ke staging** dalam satu transaksi migrasi (`supabase db push` atau SQL Editor staging).
6. **Jalankan ulang seluruh `supabase/staging/014_staging_readonly_audit.sql`** dan pastikan kriteria lulus terpenuhi:
   - [ ] Tidak ada overload ganda pada `pg_proc` (Bagian 1).
   - [ ] `public.is_admin()` memiliki `uses_user_metadata = false`, `uses_public_profiles = true`, `is_security_definer = true` (Bagian 2).
   - [ ] `apply_verified_regular_order_address_from_backend`: `PUBLIC=false`, `anon=false`, `authenticated=false`, `service_role=true` (Bagian 3).
   - [ ] `driver_verify_regular_address`, `create_regular_order_atomic`, `review_regular_order_area_as_admin`: `PUBLIC=false`, `anon=false`, `authenticated=true` (Bagian 3).
   - [ ] `guard_unverified_regular_order_geo`: `PUBLIC=false`, `anon=false`, `authenticated=false` (Bagian 3).
   - [ ] RLS aktif di seluruh tabel target; `order_address_verification_logs` tidak memiliki policy `INSERT`/`UPDATE`/`DELETE` bagi `authenticated`/`anon` (Bagian 4A–4B).
   - [ ] `trigger_order_check = 'OK'` (`trg_orders_compute_shipping` sebelum `trg_orders_z_guard_unverified_regular_geo`) (Bagian 5).
   - [ ] Seluruh CHECK constraint memuat 6 outcome kanonik backend & `osrm_osm_backend` (Bagian 6).
   - [ ] Nilai `shipping_settings` (id=1) dan `jastip_settings` (id=1) tidak berubah (Bagian 8B–8C).
   - [ ] Tidak ada assignment menggantung baru setelah migrasi (Bagian 7).

---

## 6. Checklist & Perintah Deployment Edge Function **STAGING**

### Environment Variables & Secrets yang Diperlukan
| Nama Variable | Sumber | Wajib | Keterangan |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Otomatis dari runtime Supabase | Ya | URL project Supabase **staging** |
| `SUPABASE_ANON_KEY` | Otomatis dari runtime Supabase | Ya | Dipakai memvalidasi JWT caller (`auth.getUser()`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Otomatis dari runtime Supabase | Ya | Dipakai memanggil RPC khusus `service_role` (`apply_verified_regular_order_address_from_backend`) |
| `ALLOWED_ORIGINS` | Secret manual | **Ya** | Daftar origin frontend staging (dipisah koma, tanpa trailing slash), contoh: `https://staging.example.com,https://ais-dev-...run.app` |
| `OSRM_ALLOWED_HOSTS` | Secret manual | **Ya (disarankan eksplisit)** | Allowlist hostname OSRM resmi (lowercase, tanpa wildcard/IP/port), contoh: `router.project-osrm.org` |
| `OSRM_BASE_URL` | Secret manual | Opsional | Default `https://router.project-osrm.org/route/v1/driving` (wajib HTTPS, port 443, path `/route/v1/driving`, tanpa query/kredensial) |

> **Catatan keamanan:** Jangan pernah menaruh `SUPABASE_SERVICE_ROLE_KEY` di frontend (`.env` dengan prefix `VITE_`). Jangan gunakan wildcard `*` pada `ALLOWED_ORIGINS` atau `OSRM_ALLOWED_HOSTS`.

### Daftar Perintah Deployment **STAGING** (Jalankan Hanya dengan `--project-ref` Staging!)
```bash
# 1. Login Supabase CLI (jika belum)
supabase login

# 2. Tautkan ke project STAGING (VERIFIKASI REF — BUKAN PRODUKSI!)
supabase link --project-ref <STAGING_PROJECT_REF>

# 3. Verifikasi & push Migration 014 ke STAGING saja
supabase db push --dry-run
supabase db push

# 4. Atur secrets Edge Function STAGING
supabase secrets set --project-ref <STAGING_PROJECT_REF> \
  ALLOWED_ORIGINS="https://<DOMAIN_FRONTEND_STAGING>" \
  OSRM_ALLOWED_HOSTS="router.project-osrm.org" \
  OSRM_BASE_URL="https://router.project-osrm.org/route/v1/driving"

# 5. Deploy Edge Function verify-regular-order-address ke STAGING
#    (JWT tetap diverifikasi — JANGAN tambahkan flag --no-verify-jwt)
supabase functions deploy verify-regular-order-address \
  --project-ref <STAGING_PROJECT_REF>

# 6. Verifikasi daftar secret & fungsi yang aktif di STAGING
supabase secrets list --project-ref <STAGING_PROJECT_REF>
supabase functions list --project-ref <STAGING_PROJECT_REF>
```

### Checklist Pasca-Deploy Edge Function Staging
- [ ] Request tanpa header `Authorization` ditolak (`401`).
- [ ] Request dari `Origin` yang tidak ada di `ALLOWED_ORIGINS` tidak mendapatkan header `Access-Control-Allow-Origin`.
- [ ] Request dengan JWT akun `buyer` ditolak (`403`).
- [ ] Request dengan JWT `driver` lain (bukan `orders.driver_id`) ditolak (`403`).
- [ ] Request ke RPC `apply_verified_regular_order_address_from_backend` langsung dengan JWT `authenticated` atau `anon` ditolak (`42501` / permission denied).
- [ ] Log fungsi di staging tidak menampilkan kebocoran secret maupun error overflow `numeric(8,2)`.

---

## 7. Skenario Pengujian End-to-End (E2E) di **STAGING**

| Kode | Skenario Pengujian | Langkah Singkat | Hasil yang Diharapkan | Status |
| --- | --- | --- | --- | --- |
| **E2E-01** | **Pesanan reguler normal (happy path, ≤ Rp30.000)** | Pembeli checkout 1–2 UMKM dalam area (subtotal `Rp25.000`). Driver terima tugas, cek stok tersedia, verifikasi alamat melalui Edge Function dengan GPS valid (`accuracy <= 250 m`, umur `<= 10 mnt`, jarak `<= 1.500 m` dari tujuan). Pembeli setujui harga. Driver beli & antar hingga `completed`. | Checkout berstatus `unverified` + `routing_status = 'pending_admin_review'`, `total_shipping_fee = NULL`. Setelah Edge Function sukses: `address_verification_status = 'verified_in_area'`, `routing_provider = 'osrm_osm_backend'`, `total_shipping_fee`, `jekiy_share`, `driver_share` dihitung sesuai `shipping_settings`, `delivery_latitude/longitude` **tidak berubah** (hasil terverifikasi di `address_verified_*`), `dp_required = false`, status lanjut ke `awaiting_price_confirmation` → setelah approval boleh `purchasing` → `completed`. | [ ] |
| **E2E-02** | **Pesanan reguler > Rp30.000 (wajib DP 70%)** | Sama seperti E2E-01 dengan `product_subtotal = Rp40.000` (tidak termasuk ongkir). Coba masuk `purchasing` sebelum approval / sebelum DP terverifikasi. | `dp_required = true`, `dp_amount = 28000` (70% × `40.000`, **bukan** dari subtotal + ongkir), `remaining_product_amount = 12000`. Masuk `purchasing` ditolak sampai pembeli approve **dan** Admin verifikasi DP. | [ ] |
| **E2E-03** | **Kegagalan OSRM backend** | Di staging, set sementara `OSRM_BASE_URL` ke hostname HTTPS allowlist yang tidak merespons / mengembalikan error (atau matikan konektivitas rute valid), lalu driver jalankan verifikasi `in_area`. | Edge Function tidak fallback Haversine. Order: `routing_status = 'failed'`, `routing_provider = NULL`, `route_distance_km = NULL`, `total_shipping_fee = NULL`, `shipping_confirmed = false`, `service_area_review_status = 'pending'`, `issue_category = 'address_issue'`. Muncul di antrean pengecualian Admin; pembelian terkunci. | [ ] |
| **E2E-04** | **GPS driver tidak valid / parsial / basi / jauh / ekstrem** | Uji 5 input: (a) GPS `NULL`, (b) `accuracy = null`, (c) timestamp > 10 menit lalu atau > 2 menit masa depan, (d) GPS di dekat UMKM tetapi > 1.500 m dari tujuan, (e) `accuracy = 2500000` (> `999999.99`). | **Tidak** menghasilkan HTTP 500 / overflow `numeric(8,2)`. Semua tersimpan aman sebagai `address_verification_status = 'needs_confirmation'`, outcome `driver_gps_invalid`, `total_shipping_fee = NULL`, `service_area_review_status = 'pending'`, tercatat di `order_address_verification_logs` dan notifikasi Admin. | [ ] |
| **E2E-05** | **Driver tidak mengirim `reportedLatitude/Longitude` atau selisih > 300 m** | Kirim payload tanpa koordinat driver, lalu ulangi dengan koordinat berbeda `> 300 m` dari pin awal pembeli. | Tanpa koordinat: eskalasi `needs_buyer_confirmation` (tanpa fallback ke pin pembeli). Selisih `> 300 m`: eskalasi `coord_mismatch` dengan `address_coord_mismatch_m` tercatat akurat; pembelian terkunci. | [ ] |
| **E2E-06** | **Alamat tujuan atau titik jemput UMKM di luar area layanan** | (a) Checkout dengan tujuan di luar `service_areas`. (b) Checkout dengan 2 UMKM di mana 1 titik jemput di luar `service_areas`, lalu driver panggil Edge Function. | Kedua kasus berakhir `out_of_area`, `service_area_status = 'outside'`, `service_area_review_status = 'pending'`, `total_shipping_fee = NULL`, pembelian terkunci dan masuk antrean Admin. | [ ] |
| **E2E-07** | **Driver melaporkan `address_not_found` via `driver_verify_regular_address`** | Panggil RPC dengan `p_outcome = 'address_not_found'`, catatan valid, lalu coba juga `p_outcome = 'in_area'`. | `in_area` ditolak exception. `address_not_found` membersihkan ongkir/routing/konfirmasi lama, `driver_check_captured_at` tetap `NULL` jika tidak dikirim, status menjadi `awaiting_area_approval`, tercatat di audit log & notifikasi Admin. | [ ] |
| **E2E-08** | **Persetujuan harga pembeli & proteksi perubahan oleh Admin** | Coba Admin memanggil `review_regular_order_area_as_admin` untuk mengubah jarak/area setelah `buyer_price_approved_at` terisi dan saat DP berstatus `verified`. | Perubahan area/jarak ditolak. Jika sebelumnya DP sudah `verified` dan harga sudah di-approve, status tetap mengarah aman ke `purchasing` (tidak reset ke `awaiting_payment`). | [ ] |
| **E2E-09** | **Area layanan aktif kosong sementara** | Nonaktifkan semua baris `service_areas` di staging lalu jalankan verifikasi alamat melalui Edge Function. | Tidak melempar HTTP 500; eskalasi aman ke `needs_confirmation` (`needs_buyer_confirmation`), ongkir dikosongkan, pembelian terkunci, Admin diberi notifikasi. (Aktifkan kembali `service_areas` setelah tes.) | [ ] |
| **E2E-10** | **Bypass langsung dari client (security negative test)** | Sebagai `buyer` / `driver`: (a) direct `UPDATE orders` ke `delivery_latitude`, `routing_provider = 'osrm_osm_backend'`, `status = 'purchasing'`; (b) panggil `apply_verified_regular_order_address_from_backend`. | (a) Kolom tetap terbekukan ke `OLD.*`, transisi ke `purchasing` ditolak trigger. (b) Ditolak permission denied (`42501`). | [ ] |
| **E2E-11** | **Jastip Custom tetap utuh** | Checkout `custom_jastip`, driver isi `actual_product_subtotal = Rp50.000` + struk, uji pembelian sebelum approval / sebelum DP 70% (`Rp35.000`), lalu approve + verifikasi DP + selesaikan. | Tidak terpengaruh aturan keranjang reguler / `verify-regular-order-address`. `jastip_service_fee` terpisah dari `total_shipping_fee` dan bagi hasil driver/JEKIY. DP tetap 70% dari harga aktual (`Rp35.000`). | [ ] |
| **E2E-12** | **Pesanan reguler lama (legacy)** | Buat/gunakan 1 baris reguler staging dengan `address_verification_status IS NULL` dan jalankan pembaruan status normal hingga `completed`. | Tidak terblokir oleh gate verifikasi alamat Migration 014; DP 70%, ongkir, dan komisi tetap bekerja normal. | [ ] |
| **E2E-13** | **Pemulihan kendala oleh Admin (`resolve_order_issue_as_admin`)** | Dari pesanan `issue_reported`, Admin selesaikan ke `waiting_driver`. Jalankan query Bagian 7 di `014_staging_readonly_audit.sql`, lalu coba assign driver baru. | Amati perilaku aktual: dokumentasikan apakah `order_assignments` lama masih `is_active = true` dan apakah `service_area_review_status` masih `'pending'`. Pastikan tidak ada error unique index saat driver baru ditugaskan. | [ ] |
| **E2E-14** | **Validasi keranjang kosong pada checkout reguler** | Coba checkout pesanan reguler tanpa produk di keranjang (`cartLines.length === 0`) atau dengan `manualSubtotal`. | Ditolak di frontend dan backend (`create_regular_order_atomic`); tidak ada pesanan reguler dengan `product_subtotal > 0` dan `0` baris `order_items`. | [ ] |

---

## 8. Daftar Risiko yang Belum Terselesaikan

| ID | Tingkat | Risiko | Dampak | Mitigasi Sementara / Rencana |
| --- | --- | --- | --- | --- |
| **R1** | **Tinggi** | `resolve_order_issue_as_admin` (`012:2743–2812`) belum menonaktifkan baris `order_assignments` aktif, belum membersihkan `driver_assigned_at/by`, belum mereset `service_area_review_status`/`address_verification_status`, dan belum memblokir pembukaan ulang pesanan `completed`/`cancelled`. | Desinkronisasi `orders.driver_id` vs `order_assignments`, potensi bentrok `idx_order_assignments_one_active`, atau pesanan macet di antrean pengecualian Admin. | Pantau lewat query Bagian 7 di `014_staging_readonly_audit.sql`; jadwalkan perbaikan di **Migration 015**. |
| **R2** | **Sedang** | `driver_verify_regular_address` belum memiliki rate-limit / cooldown laporan pengecualian berulang. | Spam ke `admin_notifications` dan `order_address_verification_logs` jika driver/client mengirim berulang kali. | Pantau via query Bagian 8F; terapkan cooldown & indeks di **Migration 015** serta limit per `(user.id, orderId)` di Edge Function. |
| **R3** | **Sedang** | Direct `INSERT` oleh Admin ke `public.orders` (bila tidak memakai `create_regular_order_atomic`) masih melewati `guard_unverified_regular_order_geo` dan mewarisi `service_area_status = 'inside'` dari `compute_order_shipping_fields`. | Pesanan reguler buatan Admin manual dapat dianggap `'inside'` tanpa verifikasi rute. | Gunakan selalu RPC `create_regular_order_atomic()` untuk pesanan reguler baru; rapikan di **Migration 015**. |
| **R4** | **Sedang** | GPS perangkat dari browser hanya merupakan **bukti pendukung**, bukan jaminan anti-spoofing mutlak pada perangkat yang dimodifikasi. | Driver berniat buruk dapat memalsukan GPS pada perangkat yang sudah di-root/mock location. | Kombinasikan audit log, batas selisih pin `<= 300 m`, tinjauan Admin untuk anomali, dan monitoring pola. |
| **R5** | **Sedang** | Ketergantungan pada server OSRM publik (`router.project-osrm.org`) memiliki risiko rate-limit atau downtime. | Pesanan reguler masuk `routing_failed` dan membutuhkan penetapan jarak manual oleh Admin. | Untuk skala produksi, pertimbangkan instance OSRM self-hosted HTTPS yang masuk `OSRM_ALLOWED_HOSTS`. |
| **R6** | **Rendah** | UI Admin/Driver perlu diverifikasi di staging agar menampilkan `address_verified_latitude/longitude` ketika berbeda dari pin awal pembeli (`delivery_latitude/longitude`), karena pin awal kini tidak lagi ditimpa. | Admin/driver bisa melihat pin awal pembeli alih-alih titik terverifikasi bila ada selisih kecil (`<= 300 m`). | Verifikasi visual pada E2E-01 & E2E-05. |
| **R7** | **Rendah** | Ketergantungan urutan alfabetis trigger `trg_orders_compute_shipping` < `trg_orders_z_guard_unverified_regular_geo`. | Rename trigger di masa depan dapat merusak kalkulasi/penjagaan ongkir dan deteksi luar area. | Wajib jalankan query Bagian 5 di `014_staging_readonly_audit.sql` pada setiap rilis migrasi. |
| **R8** | **Info** | `compute_order_shipping_fields` dan migrasi 014 belum pernah diuji pada PostgreSQL/Supabase **live**; seluruh hasil saat ini berasal dari uji lokal & analisis statis. | Potensi perbedaan schema/overload/policy live di database Supabase aktual. | Wajib selesaikan seluruh Bagian 5, 6, dan 7 di **staging** sebelum menyetujui rilis produksi. |

---

## 9. Keputusan Go / No-Go
- **Saat ini:** **NO-GO untuk produksi** (menunggu eksekusi audit read-only staging, penerapan Migration 014 di staging, deploy Edge Function staging, dan kelulusan 14/14 skenario E2E-01 s.d. E2E-14).
