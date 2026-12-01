# Shared Core Architecture & Infrastructure

> **Last verified:** 2026-11-07 (Multi-viewport WCAG 2.1 AA theme contrast & binary favicon verified)  
> **Status:** Verified against source code

---

## 1. Authentication & JWT Session Cookies

StudioDesk operates three strictly isolated authentication realms powered by `jose` (HS256 signed JWTs) using `SESSION_SECRET`:

| Cookie Name | Exported Constant | Realm / Role | Expiration | Key Payload Fields | Verification Function |
|---|---|---|---|---|---|
| `StudioDesk_session` | `COOKIE_NAME` | Tenant Owner & Staff | 7 days | `email`, `role`, `salonId`, `userId`, `salonSlug` | `verifySessionToken()` in `src/lib/auth.ts`, `requireTenant()` in `src/lib/api-auth.ts` |
| `StudioDesk_customer_session` | `CUSTOMER_COOKIE_NAME` | Client / Customer | 30 days | `customerId`, `mobile`, `name`, `salonId`, `role: 'customer'` | `verifyCustomerSessionToken()` in `src/lib/auth.ts` |
| `StudioDesk_admin_session` | `ADMIN_COOKIE_NAME` | Platform Super Admin | 8 hours | `email`, `role: 'super_admin'` | `verifyAdminSessionToken()` in `src/lib/auth.ts`, `requireAdmin()` in `src/lib/api-auth.ts` |

### Security Golden Rule
> **CRITICAL**: Never read or trust `salon_id` or `customer_id` from the request body or query parameters in authenticated endpoints. Always derive `salonId` and `userId`/`customerId` exclusively from the verified JWT cookie via `requireTenant` or `verifyCustomerSessionToken`.

---

## 2. Next.js Middleware (`src/proxy.ts`)
The proxy middleware intercepts every incoming HTTP request and performs:
1. **Subdomain Extraction**: Resolves tenant slugs from headers:
   - Local development: `<slug>.localhost:3000`
   - Production root domain: `<slug>.<NEXT_PUBLIC_ROOT_DOMAIN>`
   - Vercel preview URLs: `<slug>.<project>.vercel.app`
2. **Custom Domain Resolution**: Resolves third-party vanity domains (e.g. `booking.salonglam.com`) against `salons.custom_domain` with `custom_domain_verified = true` (backed by a 60-second in-memory cache). Standard platform hosts (`localhost`, `127.0.0.1`, `*.vercel.app`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_ROOT_DOMAIN`) bypass custom-domain lookup, and unverified/unknown hosts never self-redirect in a loop when `NEXT_PUBLIC_ROOT_DOMAIN` is unset.
3. **Internal URL Rewriting**:
   - `GET /` on a tenant subdomain or verified custom domain rewrites internally to `/[slug]` (public booking wizard).
   - `GET /book` rewrites internally to `/book/[slug]`.
4. **Header Forwarding**: Strips incoming spoofed client headers and sets sanitized downstream headers:
   - `x-tenant-slug`: The resolved salon slug.
   - `x-current-host`: The incoming Host header.
5. **Route Protection**:
   - `/admin/*`: Redirects to `/admin/login` if `studiodesk_admin_session` is missing.
   - `/app/*`: Redirects to `/login` if `studiodesk_session` is missing.
   - `/api/*`: Checks `PUBLIC_API_PREFIXES` and `PUBLIC_EXACT_API_PATHS` (`/api/salons`); otherwise requires a valid tenant or admin session.

---

## 3. Permissions & Role Hierarchy
- **`super_admin`**: Full platform authority across all salons, plans, domains, admin accounts (`/admin/security`), and global analytics.
- **`platform_admin`**: Operational platform authority. Can manage salons and view analytics, but strictly restricted (`HTTP 403 Forbidden`) from managing other administrators or modifying SaaS pricing tiers.
- **`owner`**: Full salon tenant authority. Can edit salon settings, operating hours, cancellation policies, staff commissions, product prices, and manage subscription billing.
- **`staff`**: Operational floor authority. Can view appointments, manage live sessions, add services/products, and complete POS billing. Blocked from viewing business commission reports, modifying salon settings, or changing plans.
- **`customer`**: Self-service client authority. Can view personal appointments and receipts, cancel or reschedule bookings within policy windows.

### Role Re-verification & Protocol-Aware Cookies
- In `requireTenant()`, the user's role is not blindly trusted from the JWT: it re-queries `users.role` and `is_active` from PostgreSQL (with a 60-second in-memory cache `userAuthCache`) to immediately enforce role downgrades or account deactivations.
- In `requireAdmin()` and `GET /api/admin/auth`, the administrator's email is re-verified against `platform_admins` (`is_active = true` and authoritative `role` column) on every check so deactivated or demoted admins cannot reuse existing tokens.
- Auth cookies use `isSecureRequest(request)` (`src/lib/http.ts`) checking `x-forwarded-proto` / URL protocol so HTTPS deployments always enforce `Secure` cookies while local HTTP testing also works cleanly.

### Error Handling & RFC HTTP Responses (`src/lib/http.ts`, `src/app/error.tsx`, `src/app/not-found.tsx`)
- **Centralized API Error Handler (`serverError`)**:
  - Safely inspects Postgres error codes and JavaScript exceptions:
    - `22P02`: Invalid UUID or numeric input syntax -> returns HTTP 400 `{ error: 'Invalid identifier or parameter format.', code: 'INVALID_INPUT' }`.
    - `22007` / `22008`: Invalid date or time format -> returns HTTP 400 `{ error: 'Invalid date or time value.', code: 'INVALID_DATETIME' }`.
    - `SyntaxError`: Malformed JSON request bodies -> returns HTTP 400 `{ error: 'Malformed JSON or invalid request payload.', code: 'BAD_REQUEST' }`.
    - `23505`: Unique constraint collisions -> returns HTTP 409 `{ error: 'A conflicting record already exists.', code: 'CONFLICT' }`.
    - `23503`: Foreign key constraint failures -> returns HTTP 400 `{ error: 'Referenced record was not found or is invalid.', code: 'FOREIGN_KEY_VIOLATION' }`.
    - `23514`: Check constraint violations -> returns HTTP 400 `{ error: 'Provided data violates validation rules.', code: 'CHECK_VIOLATION' }`.
    - Unhandled internal errors -> logs to server console and returns sanitized HTTP 500.
- **Client & Server Runtime Error Boundary (`src/app/error.tsx`)**:
  - React 19 / Next.js client component error boundary. Catches rendering and client-side exceptions gracefully across all routes.
  - Displays branded error card with error reference digest, "Try Again" (`reset()`), "Return Home", and customer support phone/email links.
- **Branded Not Found Screen (`src/app/not-found.tsx`)**:
  - Full-screen dark/light themed 404 handler with quick navigation to Home, Customer Portal, or Salon Owner Login, responsive from 320px upwards.

---

## 4. Database Connection Pool (`src/lib/db.ts`)
- **Library**: `pg` (`Pool`).
- **Global Pool Caching**: Cached on `global.__dbPool` to preserve connection pools across warm serverless execution lambdas.
- **Connection Configuration**:
  - `connectionString`: `process.env.DATABASE_URL`
  - `max`: `process.env.DB_POOL_MAX` (defaults to 20 connections to prevent queuing on concurrent analytical dashboard queries)
  - `idleTimeoutMillis`: 60,000ms
  - `connectionTimeoutMillis`: 10,000ms
  - `ssl`: Uses `rejectUnauthorized: true` with `process.env.DATABASE_CA_CERT` if provided; otherwise `{ rejectUnauthorized: false }`.
- **Automatic Retry**: Idempotent `SELECT` and `WITH` queries automatically retry once with a 150ms backoff if a transient network disconnect (`ECONNRESET`, `ETIMEDOUT`) occurs.

---

## 5. Rate Limiting (`src/lib/rate-limit.ts`)
- **Dual-Layer Engine**: Fast in-memory map cache backed by PostgreSQL persistent table `auth_rate_limits`.
- **Client IP Extraction**: Reads first IP from `x-forwarded-for` or `x-real-ip`.
- **Enforced Rate Limits**:
  - Public booking submissions: Max 20 attempts per IP per 15 minutes.
  - Customer booking PIN attempts: Max 5 incorrect PIN attempts per (salon, mobile) per 15 minutes.
  - Admin login: Max 10 attempts per IP per 15 minutes.
  - Customer appointment self-service actions: Max 30 requests per minute per customer.
  - Customer profile updates: Max 20 requests per 15 minutes per customer.
  - Customer PIN change attempts: Max 5 incorrect attempts per customer + IP per 15 minutes with temporary lockout.
  - Customer review submission: Max 10 requests per 15 minutes per customer.
  - Owner review replies and status updates: Max 30 updates per 15 minutes per salon.

---

## 6. SaaS Plans & Feature Flags (`src/lib/plan.ts`)

| Plan Slug | Plan Name | Staff Limit | Service Limit | WhatsApp msgs/mo | Key Feature Flags Enabled |
|---|---|---|---|---|---|
| `basic` | Basic Plan | 3 staff | 30 services | 0 | Public booking, POS checkout |
| `pro` | Pro Studio | 10 staff | 100 services | 200 | `logo_upload`, `commission_report`, `memberships`, `calendar_view`, `customer_cancel`, `export`, `coupons`, `reviews` |
| `premium` | Enterprise / Luxury | Unlimited (0) | Unlimited (0) | 1,000+ | All Pro features + `reviews`, `custom_domain`, `priority_support` |

- **Trial Period**: Every newly registered salon automatically receives a 14-day Pro trial (`trial_ends_at = NOW() + 14 days`).
- **Caching**: Plan context is cached for 30 seconds (`planCache`). Calling `invalidateSalonPlanCache(salonId)` purges it when settings or subscriptions change.
- **Enforcement Helpers**:
  - `requireFeature(featureKey, salonId)`: Returns HTTP 403 if feature flag is false.
  - `requireLimit(limitKey, currentCount, salonId)`: Returns HTTP 403 if usage exceeds plan limit.

---

## 7. Storage & File Uploads (`src/lib/storage.ts`, `src/lib/storage-constants.ts`, `/api/media/[...path]`)
- **Dual-Layer Resilient Storage**: Uploads attempt Supabase Storage (`salon-media` public bucket) when configured, and seamlessly persist to PostgreSQL table `storage_objects` as an automated resilient store. Uploads NEVER fail with "fetch failed" even if Supabase Storage is paused or unconfigured.
- **Media Asset Endpoint (`/api/media/[...path]`)**: Publicly serves stored media binaries with immutable caching headers (`Cache-Control: public, max-age=31536000, immutable`), fallback redirect to Supabase public URLs, and directory traversal protection. Whitelisted in `PUBLIC_API_PREFIXES`.
- **Upload Flow**: Uploads and deletions are performed strictly server-side using `/api/upload`, `/api/settings/photos`, and `/api/media`.
- **Client-Side Compression (`ImageUploader.tsx`)**:
  - Rejects files > 5MB before processing.
  - Browser canvas compression targeting <= 200KB (max 1200px, WebP/JPEG) for gallery photos, and square center crop <= 60KB (max 400px, WebP/JPEG) for logos and avatars.
  - Multi-select photo batch upload support for gallery (`multiple={true}`, `maxFiles`).
- **Server Validation & Security**:
  - Magic byte verification (`validateImageSignature`) for JPEG (`FF D8 FF`), PNG (`89 50 4E 47`), and WebP (`RIFF....WEBP`). Rejects SVGs, HTML, EXEs, scripts, and spoofed file extensions.
  - Strict server-side file size limit of <= 400KB.
  - Server decides the destination path strictly: `salons/{salon_id}/...` for owners or `customers/{customer_id}/avatar` for customers.
  - Rejects foreign storage paths and raw `data:` URIs.
- **Gallery Photo Limit**: Shared constant `MAX_GALLERY_PHOTOS = 5` enforced server-side. Batch inserts supported in `/api/settings/photos`. Replacing or deleting an image cleans up the storage object from both Supabase Storage and PostgreSQL `storage_objects`.
- **Demo Mode**: `dixa-beauty-salon` simulates uploads without writing to storage or database.

---

## 8. Date, Time & IST Helpers
- **Standard Timezone**: Indian Standard Time (`Asia/Kolkata`, UTC+05:30).
- **Time Formatting**: Uses `{ timeZone: 'Asia/Kolkata' }` on all `toLocaleDateString` and `toLocaleTimeString` calls.
- **Weekday Computation**: Day of week (0 = Sunday, 6 = Saturday) is strictly calculated at UTC noon to avoid calendar day offset shifts across midnight:
  ```ts
  const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
  ```
- **Time Offset Parsing**: All ISO date-time strings are parsed explicitly with the `+05:30` offset:
  ```ts
  const startsAt = new Date(`${date}T${time}:00+05:30`);
  ```

---

## 9. Slot Generation & Overlap Serialization
Slot availability and collision prevention are governed by `src/lib/slots.ts`, `src/lib/availability.ts`, and atomic transactional locking:
1. **Candidate Slot Generation**: Iterates from `open_time` to `close_time` with step `slot_minutes` (e.g. 30 min) and buffer `buffer_minutes` (e.g. 10 min).
2. **Filters & Staff Availability (`getStaffWorkingWindow`)**:
   - Skips past slots in current IST time.
   - Skips slots within `min_advance_hours`.
   - Skips days outside `max_advance_days`.
   - Skips closed days from `working_days`.
   - Skips dates registered in `salon_holidays`.
   - **Individual Staff Shifts & Leaves (`src/lib/availability.ts`)**:
     - Evaluates `getStaffWorkingWindow(staffId, date)` for each candidate stylist.
     - Stylists on recorded leaves (`staff_leaves`) or marked off (`staff_shifts.is_off`) produce 0 slots.
     - Slots are constrained strictly within stylist shift start and end hours (`staff_shifts.start_time` - `staff_shifts.end_time`).
     - A stylist with no custom shifts falls back seamlessly to salon hours and working days.
3. **Advisory Transaction Lock**:
   ```sql
   SELECT pg_advisory_xact_lock(hashtext('salonId:staffId'));
   ```
   Locks specifically on the stylist within the salon so concurrent bookings for the same stylist are serialized.
4. **GiST Exclusion Constraint**: The database enforces physical overlap prevention via:
   ```sql
   EXCLUDE USING gist (staff_id WITH =, tstzrange(starts_at, ends_at) WITH &&)
   WHERE (status IN ('scheduled', 'arrived'))
   ```
5. **Conflict Response**: If an overlap is detected before or during the locked transaction, the API returns HTTP `409 Conflict`:
   ```json
   { "isOverlap: true, "error": "This time slot was just taken. Please choose another time." }
   ```

---

## 10. Demo Mode Rules (100% Static In-Code Architecture)
- **Demo Salon Slug**: `dixa-beauty-salon`.
- **Zero Database Dependency**: All demo capabilities for both the client booking showcase (`/[slug]`, slots, bookings) and the salon owner ERP dashboard (`/app`, stats, staff, services, appointments, live studio, reviews, billing) run entirely on static in-memory data defined in `src/lib/demo-data.ts`.
- **Database Cleansing & Isolation**: The PostgreSQL database contains ZERO demo rows. Resetting or clearing the database (`npm run db:clean`) leaves demo functionality 100% operative and intact.
- **One-Click Owner Login**: `/api/demo/owner-login` instantly issues a signed JWT session cookie for `owner@dixabeautysalon.in` without performing database queries.
- **Tenant Context Bypass**: In `src/lib/api-auth.ts`, session verification recognizes `dixa-beauty-salon` and provisions full Pro tier features and limits without querying `users` or `salons` tables.
- **Production Seed Guard**: `scripts/setup-db.js` blocks `--seed` execution if `NODE_ENV === 'production'`.

---

## 11. Environment Variables Reference

| Variable Name | Required | Default / Fallback | Purpose |
|---|---|---|---|
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string (Supabase pooled or direct). |
| `DATABASE_CA_CERT` | Optional | — | SSL Root Certificate Authority for self-hosted or strict Postgres SSL. |
| `DB_POOL_MAX` | Optional | `3` | Maximum active connections per serverless instance pool. |
| `SESSION_SECRET` | **Yes** | — | Secret key used by `jose` to sign and verify all JWT tokens. |
| `WHATSAPP_TOKEN_ENC_KEY` | Optional | — | 32-byte encryption key for AES-256-GCM encryption of salon Meta Cloud tokens at rest. |
| `ADMIN_EMAIL` | Optional | — | Super admin fallback login email. |
| `ADMIN_PASSWORD` | Optional | — | Super admin fallback login password. |
| `NEXT_PUBLIC_ROOT_DOMAIN` | Optional | `studiodeskapp.com` | Root domain used for tenant subdomain extraction in proxy (supports `studiodeskapp.com` and `studiodeskapp.com`). |
| `RAZORPAY_KEY_ID` | Optional | — | Razorpay API key (must use `rzp_live_*` in production; `rzp_test_*` in dev). |
| `RAZORPAY_KEY_SECRET` | Optional | — | Razorpay API secret key. |
| `RAZORPAY_WEBHOOK_SECRET` | Optional | — | Webhook signing secret for subscription & wallet recharge lifecycle events. |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | Optional | — | Client-side Razorpay key for checkout modal. |
| `NEXT_PUBLIC_SUPPORT_PHONE` | Optional | `8320653782` | Contact support phone number displayed on landing and login. |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | Optional | `studiodeskapp@gmail.com` | Contact support email. |
| `SUPABASE_URL` | Optional | `https://mneftepouqtsyfwgfsyb.supabase.co` | Supabase project URL for Storage REST API operations. |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional | — | Supabase service-role secret key (Server-only) for storage uploads and deletions. |

---

## 12. Complete Database Migration Catalog

| Migration File | Key Purpose & Tables Altered |
|---|---|
| `001_initial_schema.sql` | Enables `btree_gist`; creates `salons`, `staff`, `services`, `staff_services`, `products`, `customers`, `appointments` (with `no_overlap` constraint), `waiting`, `sessions`, `session_items`, `invoices`, `payments`. |
| `002_add_whatsapp_sent.sql` | Adds `whatsapp_sent boolean DEFAULT false` to `invoices`. |
| `003_add_settings_columns.sql` | Adds `address`, `phone`, and `booking_enabled` to `salons`. |
| `004_add_customer_auth.sql` | Adds `pin text` and `last_login_at timestamptz` to `customers`. |
| `005_platform_admins_secure.sql` | Creates `platform_admins` table for super admin accounts with hashed credentials. |
| `006_users_and_tenant_auth.sql` | Creates `users` table for multi-user tenant authentication (`owner`, `staff`) linked to `salons`. |
| `007_invoices_tax_and_tenant_indexes.sql` | Adds `tax_rate`, `tax_amount`, `subtotal` to `invoices`; creates tenant compound indexes. |
| `008_plans_limits.sql` | Creates `plans` table; adds `plan`, `trial_ends_at`, `subscription_status` to `salons`. |
| `009_auth_rate_limits_and_invoice_counter.sql` | Creates `auth_rate_limits` table; adds atomic sequential `invoice_counter` to `salons`. |
| `010_backfill_invoice_receipt_tokens.sql` | Generates 64-character unguessable `receipt_token` on `invoices` for anti-IDOR public receipt access. |
| `011_subscription_payments.sql` | Creates `subscription_payments` table for tracking Razorpay tenant subscriptions. |
| `012_dedupe_and_unique_customers.sql` | Cleans duplicate customer entries and adds unique constraint `(salon_id, mobile)` on `customers`. |
| `013_enable_rls_public_tables.sql` | Enables PostgreSQL Row Level Security (RLS) policies on core tables. |
| `014_salon_holidays.sql` | Creates `salon_holidays` table for scheduled temporary salon closures. |
| `015_customer_cancel_reschedule.sql` | Adds `cancel_policy_hours` to `salons` (default 2); adds `cancelled_by`, `cancelled_at`, and `rescheduled_count` to `appointments`. |
| `016_salon_photos.sql` | Creates `salon_photos` table (`id`, `salon_id`, `url`, `storage_path`, `sort_order`, `created_at`) with RLS and foreign key cascade for gallery photo uploads. |
| `017_customer_profile_columns.sql` | Adds nullable `email text`, `address text`, and `avatar_url text` columns to `customers` table with `ADD COLUMN IF NOT EXISTS`. |
| `018_reviews.sql` | Creates `reviews` table (`id`, `salon_id`, `customer_id`, `appointment_id` UNIQUE, `staff_id`, `rating`, `comment`, `owner_reply`, `owner_replied_at`, `status`, `created_at`) with RLS and compound indexes; configures `reviews` plan flag in `subscription_plans`. |
| `019_staff_shifts_and_leaves.sql` | Creates `staff_shifts` table (`id`, `staff_id`, `salon_id`, `weekday` 0-6, `start_time`, `end_time`, `is_off`, `UNIQUE(staff_id, weekday)`) and `staff_leaves` table (`id`, `staff_id`, `salon_id`, `from_date`, `to_date`, `reason`) with RLS, foreign keys ON DELETE CASCADE, and indexes. |
| `020_add_salon_invoice_prefix.sql` | Adds `invoice_prefix VARCHAR(16)` to `salons` for salon-branded invoice numbers (e.g. `PALAK-2026-0001`, `DIXA-2026-0001`) and custom prefix management in Settings. |
| `021_add_customer_last_login_at.sql` | Adds `last_login_at TIMESTAMPTZ` to `customers` table with index for tracking customer login timestamps and ordering unified cross-salon account sessions. |
| `022_enable_rls_all_tables.sql` | Enforces PostgreSQL Row Level Security (RLS) across all 28 public tables in schema, ensuring PostgREST direct access is blocked. |
| `023_storage_objects.sql` | Creates `storage_objects` table (`storage_path` PK, `mime_type`, `data` base64, `created_at`, `updated_at`) with RLS policy for resilient database fallback storage of logos, avatars, and gallery photos. |
| `024_upi_payment_settings.sql` | Adds `upi_id`, `upi_number`, `upi_qr_url` to `salons` for direct 0%-fee POS payments; creates `platform_settings` table for super admin direct UPI and bank transfer checkout. |
| `025_salon_daily_expenses.sql` | Creates `expenses` table (`id`, `salon_id`, `title`, `category`, `amount`, `payment_mode`, `notes`, `expense_date`, `created_at`) with indexes for tracking daily petty cash outflows and calculating real-time daily Net Profit (Gross Sales - Expenses). |
| `026_whatsapp_bulk_and_wallets.sql` | Creates `salon_wallets` (at-cost prepaid credits), `whatsapp_campaigns` (campaign audit logs), and `whatsapp_campaign_recipients` with RLS and indexes for owner marketing and admin platform broadcasts. |
| `027_salon_custom_whatsapp_settings.sql` | Adds `whatsapp_mode`, `whatsapp_phone_number_id`, `whatsapp_cloud_token`, `whatsapp_waba_id` to `salons` for salon-owned Meta Cloud API credentials and 3-tier dispatch mode selection in Settings. |
| `028_wallet_recharges.sql` | Creates `wallet_recharges` table (`id`, `salon_id`, `razorpay_order_id`, `razorpay_payment_id`, `credits`, `amount_inr`, `status`, `created_at`, `captured_at`) with RLS and compound indexes for secure, replay-proof prepaid WhatsApp marketing wallet recharges. |

---

## 13. Automated QA Test Suite (`tests/qa/`)

StudioDesk includes a comprehensive automated QA test suite running against an isolated test PostgreSQL database:

### Commands
- `npm run qa:api`: Boots test server on port 3100, seeds `TEST_` fixtures, executes all 29 API integration tests (< 1 min), and generates `tests/qa/report.md`.
- `npm run qa:api:feature -- <1|2|3|4>`: Executes a single feature subset (`1`: Cancel/Reschedule, `2`: Image/Gallery, `3`: Profile/PIN, `4`: Reviews).
- `npm run qa:ui`: Runs Playwright UI smoke suite (8 smoke tests covering desktop & 375px mobile).
- `npm run qa:all`: Executes both API suite and UI smoke suite sequentially.

### Safety Guard
- Pre-flight check in `tests/qa/config.ts` prevents running tests if `DATABASE_URL` matches `.env.local` or does not contain `test`.
- Automatically backs up `.env.local` during test runs so Next.js connects exclusively to `DATABASE_URL` from `.env.test`.
- Test fixtures use the `TEST_` prefix and are cleaned up before and after each test run.

---

## 14. Standardized Theme & Accessibility Tokens

To guarantee full WCAG 2.1 AA compliance (>= 4.5:1 for normal text, >= 3.0:1 for headings) across both Light and Dark modes:
- **Brand Gold / Accent**:
  - In Dark mode: `#D4A77F` on dark backgrounds (`#080B12`, `#10141F`, `#141926`) provides > 10:1 contrast.
  - In Light mode: `#D4A77F` on `#FFFFFF` provides only 2.18:1 (fails WCAG AA). Standard accessible token: `text-[#8C5E2E] dark:text-[#D4A77F]` (provides 6.03:1 on white).
- **Accessible Status Badges**:
  - Emerald / Success: `bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50`.
  - Amber / Warning: `bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/50`.
  - Rose / Danger: `bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/50`.
- **Containers & Modals**:
  - All cards, drawers, and modal containers must explicitly declare both `bg-white dark:bg-[#141926]` and `border border-[#E5E7EB] dark:border-[#2A2F3A]` to eliminate white-on-white invisible text in Dark mode.
- **Mobile Touch Targets**:
  - Bottom navigation dock buttons and interactive icons enforce a minimum touch target size of 44x44px (`min-h-[44px] min-w-[44px]`).

---

## 15. Turbopack, Tailwind CSS v4 & Standardized Typography System
- **CRITICAL TAILWIND V4 & BUILD RULE**: NEVER alter `"build": "next build"` in `package.json` to `--webpack`. Next.js 16 binds Tailwind CSS v4 to Turbopack (`@tailwindcss/turbopack`). Adding `--webpack` bypasses Turbopack, strips all Tailwind utility classes from the build, and deploys raw unstyled HTML in live environments (Vercel).
- **Global Typography Scale (Inter + DM Sans)**:
  - **Body & Interface**: Inter (`--font-body`) for body text, tables, forms, buttons, sidebar navigation, and dashboard data.
  - **Headings & Sections**: DM Sans (`--font-heading`) for page titles and section headers.
  - **Serif Accent**: Playfair Display (`--font-serif`) for luxury hero highlights (`.hero-italic-gold`).
  - **10-Tier Standard Font Scale**:
    - **Page Title**: `24px` / `600` (DM Sans, responsive `20px` on mobile)
    - **Section Title**: `18px` / `600` (DM Sans, responsive `16px` on mobile)
    - **Card Title**: `15px` / `600` (DM Sans)
    - **Body Text**: `14px` / `400` (Inter)
    - **Table Text**: `13px` / `400` (Inter, `tabular-nums`)
    - **Sidebar Navigation**: `13px` / `500` (Inter)
    - **Form Labels**: `13px` / `500` (Inter)
    - **Buttons**: `13px` / `600` (Inter)
    - **Helper Text**: `12px` / `400` (Inter)
    - **KPI Numbers**: `26px` / `700` (Inter, `tabular-nums`, responsive `22px` on mobile)
  - **Tabular Figures**: `font-variant-numeric: tabular-nums` enforced on `.tabular-nums`, `table`, `th`, `td`, `[data-tabular="true"]`, and `.font-mono` for stable currency (`₹`), dates, and statistics.
  - **Mobile Form Zoom Guard**: Mobile form inputs enforce `16px` minimum font size to eliminate iOS Safari auto-zoom.



