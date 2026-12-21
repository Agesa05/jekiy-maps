# JEKIY Stage 2 — Supabase Backend Setup & Security Documentation

## 1. Migration Order

Run the SQL files inside `supabase/migrations/` in exact numerical order in your Supabase project's **SQL Editor** (or via Supabase CLI `supabase db push`):

1. `001_initial_schema.sql` — Creates `profiles`, `categories`, `locations`, `umkm`, `business_hours`, `menus`, constraints, indexes, `updated_at` trigger, and `handle_new_user()` auth signup trigger.
2. `002_rls_policies.sql` — Enables Row Level Security on all 6 tables and installs ownership, public-approved, and admin-only policies.
3. `003_storage_buckets.sql` — Creates `umkm-images`, `menu-images`, and `profile-images` buckets (5 MB max, JPEG/PNG/WebP) and path-scoped storage RLS policies.
4. `004_seed_kotagajah.sql` — Seeds initial Kotagajah categories and physical locations (including shared-location hubs).
5. `005_fix_profiles_grants_and_rls.sql` — Non-destructive patch ensuring schema/table `GRANT` privileges (fixing `42501`), revoking `anon` access to `public.profiles`, scoping `profiles` policies to `TO authenticated`, and replacing self-referential role checks with recursion-safe `SECURITY DEFINER` helpers.
6. `006_shipping_and_orders.sql` — Adds `shipping_settings`, `orders` (immutable tariff snapshots + trigger-validated shipping & 10%/90% revenue split), `order_stops`, and `order_items` with least-privilege RLS.
7. `007_order_whatsapp_confirmation.sql` — Adds WhatsApp communication status columns on `public.orders` and new append-only `public.order_communication_logs` history table (does not alter any existing RLS policies).
8. `008_driver_assignment_and_tracking.sql` — Adds `driver_availability`, `order_assignments` (enforces max 1 active driver per order), `order_activity_logs`, `driver_notifications`, lifecycle timestamps, driver-info WhatsApp status columns, and atomic `assign_driver_to_order` RPC with Supabase Realtime publication.
9. `009_driver_daily_commission_deposits.sql` — Adds `commission_settings`, `driver_daily_deposits` (grouped by driver + WIB date, 21:00 WIB deadline), `driver_commission_entries` (immutable per-order ledger with `UNIQUE(order_id)` anti-duplication guard), completion trigger, atomic proof submission & admin verification RPCs, and private `deposit-proofs` Storage bucket.
10. `010_driver_deposit_qris.sql` — Adds Admin-configurable static QRIS fields on `commission_settings`, `payment_method`/`payment_amount_submitted`/`paid_at` on `driver_daily_deposits`, append-only `driver_deposit_verification_logs`, anti-double-payment & anti-double-verification guards in RPCs, and authenticated-read/admin-write `qris-assets` Storage bucket.
11. `011_auto_dispatch_and_dp.sql` — Adds automatic order intake (`waiting_driver`), GPS-based nearest-driver multi-stop auto-dispatch with accept/reject/timeout rotation, 70% DP rule (`> Rp30.000`, product subtotal only) with strict server-side verification gate, `order_dp_verification_logs`, `admin_notifications`, private `dp-proofs` Storage bucket, and Supabase Realtime updates (keeps shipping, commission `009`, and QRIS `010` formulas untouched).
12. `012_jastip_custom_and_service_areas.sql` — Adds `service_areas` (Admin-configurable coverage zones seeded with Kecamatan Kotagajah), `jastip_settings` (separate Jastip service fee starting unconfigured + configurable driver offer timeout), `custom_jastip_items`, `order_type` (`regular` vs `custom_jastip`), out-of-area approval workflow, actual price confirmation & buyer approval, DP 70% recalculation strictly from actual prices, private `jastip-assets` Storage bucket for reference photos & receipts, and Realtime publication.

## 2. Environment Variables

Configure these public browser variables in `.env` (or AI Studio Secrets / hosting environment):

```env
VITE_SUPABASE_URL="https://<your-project-ref>.supabase.co"
VITE_SUPABASE_ANON_KEY="<your-supabase-anon-key>"
```

- **Never** place `SUPABASE_SERVICE_ROLE_KEY` in frontend code or `VITE_*` variables.

## 3. Row Level Security (RLS) Summary

- **profiles**: Users can read and update only their own profile; updates cannot modify `role`. Only `admin` can read all profiles or update user roles. Self-registration trigger (`handle_new_user`) strictly allows `customer` or `umkm_owner`.
- **categories**: Publicly readable; writable only by `admin`.
- **locations**: Readable publicly when linked to an approved UMKM (and readable by authenticated `umkm_owner`/`admin` so shared locations can be reused); insertable by `umkm_owner`/`admin`; editable/deletable only by `admin`.
- **umkm**: Public visitors see `status = 'approved'` only. Owners see and edit only their own records and cannot change `status` to `approved` (`INSERT` forces `pending`, `UPDATE` locks `status` to its existing value). Only `admin` can approve or reject UMKM.
- **business_hours**: Readable publicly when the parent UMKM is `approved`; manageable only by the parent UMKM owner or `admin`.
- **menus**: Public visitors see only menus with `is_available = true` whose parent UMKM is `approved`; owners manage all menus for their own businesses.

## 4. Trusted Admin Assignment

Admin privileges cannot be claimed from the UI or registration API. To promote an existing verified user to `admin`, run the following in the **Supabase SQL Editor**:

```sql
UPDATE public.profiles
SET role = 'admin'
WHERE id = (
  SELECT id FROM auth.users WHERE email = 'your-admin-email@example.com'
);
```
