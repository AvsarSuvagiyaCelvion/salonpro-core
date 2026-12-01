# Platform Admin Panel Documentation

> **Last verified:** 2026-12-01  
> **Status:** Verified against source code

---

## 1. Purpose and Users
The Platform Admin Panel provides SalonPro platform administrators (`super_admin` and `platform_admin`) with multi-tenant oversight: tenant salon provisioning, subscription and plan configuration, custom domain verification, platform-wide analytics (MRR, churn, total revenue), WhatsApp partner broadcasts, and administrative security controls.

---

## 2. Page Routes Table

| Route | File Path | What It Does | Key Components Used |
|---|---|---|---|
| `/admin/login` | `src/app/admin/login/page.tsx` | Super Admin login form. Protected by IP rate limiting and secure bcrypt password verification. | Admin login form |
| `/admin` | `src/app/admin/page.tsx` | Platform overview dashboard: total salons, active tenants, MRR, total platform appointments, and recent signups. | KPI metric cards |
| `/admin/salons` | `src/app/admin/salons/page.tsx` | Tenant directory: search, inspect salon details, toggle active/inactive status, manually change plan, set/verify custom domains, and dispatch partner broadcasts. | Salons table, broadcast & edit modals |
| `/admin/owners` | `src/app/admin/owners/page.tsx` | Owner accounts directory: inspect registered tenant owners, contact emails, mobile numbers, and linked salon workspaces. | Owners table |
| `/admin/broadcast` | `src/app/admin/broadcast/page.tsx` | WhatsApp Broadcast Hub: sends platform-wide notifications and renewal reminders to registered salon partners with segmentation filters. | Broadcast composer, Salons selector table, History |
| `/admin/plans` | `src/app/admin/plans/page.tsx` | SaaS plan editor: configure Basic, Pro, and Premium plans, monthly prices, staff/service limits, and feature flags. | Plan cards & feature toggles |
| `/admin/analytics` | `src/app/admin/analytics/page.tsx` | SaaS business intelligence: MRR trend charts, plan distribution, and platform growth metrics. | `AreaTrendChart`, `DonutDistributionChart` |
| `/admin/security` | `src/app/admin/security/page.tsx` | Platform security console: manage super admin team accounts, review authentication rate-limiting locks, and audit events. | Security table & invite modal |

---

## 3. API Routes Table

| Endpoint | Methods | File Path | Auth Required | What It Does |
|---|---|---|---|---|
| `/api/admin/auth` | `GET`, `POST` | `src/app/api/admin/auth/route.ts` | None for `POST`; `studiodesk_admin_session` + active DB row for `GET` | Authenticates platform admins using bcrypt password verification (`platform_admins`), supports env bootstrap (`ADMIN_EMAIL`/`ADMIN_PASSWORD`) in dev or initial zero-super-admin production setup, and sets `studiodesk_admin_session` cookie. |
| `/api/admin/logout` | `POST` | `src/app/api/admin/logout/route.ts` | `studiodesk_admin_session` | Clears `studiodesk_admin_session` cookie. |
| `/api/admin/overview` | `GET` | `src/app/api/admin/overview/route.ts` | `studiodesk_admin_session` (`requireAdmin`) | Aggregates high-level metrics (total salons, active salons, revenue, paid volume, total appointments). |
| `/api/admin/salons` | `GET`, `POST` | `src/app/api/admin/salons/route.ts` | `studiodesk_admin_session` (`requireAdmin`) | Lists all tenant salons with plan and owner details, or provisions a new salon manually. |
| `/api/admin/salons/[id]` | `PATCH`, `DELETE` | `src/app/api/admin/salons/[id]/route.ts` | `studiodesk_admin_session` (`PATCH`: `requireAdmin`; `DELETE`: `super_admin`) | Modifies salon plan, toggles active status, verifies custom domain, or purges salon. |
| `/api/admin/plans` | `GET`, `POST` | `src/app/api/admin/plans/route.ts` | `studiodesk_admin_session` (`GET`: `requireAdmin`; `POST`: `super_admin`) | Lists or creates SaaS pricing plans and feature flags. |
| `/api/admin/plans/[id]` | `PATCH`, `DELETE` | `src/app/api/admin/plans/[id]/route.ts` | `studiodesk_admin_session` (`super_admin`) | Updates plan limits, pricing, and feature flags. |
| `/api/admin/admins` | `GET`, `POST`, `DELETE` | `src/app/api/admin/admins/route.ts` | `studiodesk_admin_session` (Role: `super_admin`) | Manages platform administrator accounts in `platform_admins`. |
| `/api/admin/export` | `GET` | `src/app/api/admin/export/route.ts` | `studiodesk_admin_session` (`requireAdmin`) | Exports platform-wide salons directories, SaaS subscription payments, and executive platform overview snapshots as CSV & PDF. Accessible from `/admin`, `/admin/salons`, and `/admin/analytics`. |
| `/api/admin/broadcast` | `GET`, `POST` | `src/app/api/admin/broadcast/route.ts` | `studiodesk_admin_session` (`requireAdmin`) | Lists registered salons (with `u.full_name` owner info) and past admin broadcasts; dispatches bulk WhatsApp broadcasts to filtered salon partners. |
| `/api/admin/impersonate` | `POST` | `src/app/api/admin/impersonate/route.ts` | `studiodesk_admin_session` (`requireAdmin`) | Mints temporary tenant JWT session for any salon owner account and sets `studiodesk_impersonation` cookie so admins can log in without password for support. |
| `/api/admin/exit-impersonation` | `POST` | `src/app/api/admin/exit-impersonation/route.ts` | None / Authenticated | Clears impersonation and tenant session cookies, returning admin back to `/admin/salons`. |

---

## 4. Components Used Only by This Panel

| Component | File Path | Purpose |
|---|---|---|
| `AdminLayout` | `src/app/admin/layout.tsx` | Platform sidebar navigation, active admin badge, dark theme toggle, and session logout. |

---

## 5. Database Tables Touched

| Table | Key Columns Touched | Read/Write | Migration File |
|---|---|---|---|
| `platform_admins` | `id`, `email`, `password_hash`, `role`, `is_active`, `last_login_at` | Read / Write | `005_platform_admins_secure.sql` |
| `salons` | `id`, `name`, `slug`, `plan`, `subscription_status`, `custom_domain`, `custom_domain_verified`, `is_active`, `trial_ends_at`, `subscription_ends_at` | Read / Write | `001_initial_schema.sql`, `008_plans_limits.sql` |
| `users` | `id`, `salon_id`, `email`, `role`, `is_active` | Read / Write | `006_users_and_tenant_auth.sql` |
| `plans` | `id`, `slug`, `name`, `price_inr`, `max_staff`, `max_services`, `wa_per_month`, `flags` | Read / Write | `008_plans_limits.sql` |
| `subscription_payments` | `id`, `salon_id`, `amount`, `status`, `created_at` | Read | `011_subscription_payments.sql` |
| `appointments` | `id`, `salon_id`, `created_at` | Read (Aggregated Count) | `001_initial_schema.sql` |
| `invoices` | `id`, `salon_id`, `total` | Read (Aggregated Count) | `001_initial_schema.sql` |
| `auth_rate_limits` | `key`, `failed_attempts`, `locked_until` | Read / Write | `009_auth_rate_limits_and_invoice_counter.sql` |

---

## 6. Main User Flows

### Flow 1: Platform Admin Authentication
1. **Visit `/admin/login`**: IP rate limiting is checked via `checkRateLimit('admin_auth_ip:<ip>', 20, 900)`.
2. **Submit Credentials**: Calls `POST /api/admin/auth`.
   - Checks `platform_admins` table for active matching email (`is_active = true`).
   - Compares password using `bcrypt.compare`.
   - If not in table: in development mode or on initial production setup when zero active `super_admin` records exist, verifies against configured environment variables `ADMIN_EMAIL` and `ADMIN_PASSWORD` (min 8 chars) and provisions the initial `super_admin` row safely.
   - On success: signs JWT with the DB role (`super_admin` or `platform_admin`), sets HTTP-only cookie `studiodesk_admin_session` (8-hour expiration).
3. **Redirect**: Directs admin to `/admin`.

### Flow 2: Custom Domain Verification
1. **Tenant Request**: A Premium salon requests a custom domain (e.g. `booking.glamstudio.com`).
2. **Admin Verification**: Platform admin visits `/admin/salons` and clicks "Plan & Limits" / Edit Subscription on the tenant row.
3. **Verify DNS**: Admin enters the `custom_domain`, checks `Custom Domain DNS Verified` after confirming DNS setup, and saves.
4. **Update DB**: Calls `PATCH /api/admin/salons/[id]` with `{ custom_domain, custom_domain_verified }`.
5. **Proxy Activation**: In `src/proxy.ts`, `resolveCustomDomain` reads the verified domain and maps incoming HTTP traffic to that salon's booking pages.

### Flow 3: Plan Limits & Feature Flag Configuration
1. **Open Plan Editor**: Admin opens `/admin/plans`.
2. **Toggle Flags**: Admin updates feature flags (e.g. toggling `memberships`, `export`, or `customer_cancel`) or changes `max_staff` limit.
3. **Persist**: Calls `PATCH /api/admin/plans/[id]`.
4. **Cache Invalidation**: Triggers `invalidateSalonPlanCache()`, propagating updated entitlements across all tenant workspaces immediately.

---

## 7. Business Rules and Edge Cases
- **Two-Tier Admin RBAC**: Platform administrators operate under two distinct tiers:
  - **`super_admin` (Full Root)**: Root platform authority. Exclusively permitted to manage administrator accounts (`/admin/security`, `/api/admin/admins`), create/modify/delete SaaS pricing tiers and feature flags (`/admin/plans`, `/api/admin/plans`), and permanently purge salon workspaces.
  - **`platform_admin` (Salons & Analytics)**: Operational partner tier. Can view platform analytics, inspect and manage salons, toggle active status, adjust salon trial/subscription expiry, and impersonate owners for technical support. Strictly blocked (`HTTP 403 Forbidden`) from viewing or modifying platform administrators, security credentials, or SaaS plan pricing structures.
- **Environment Bootstrap**: In development mode or on a fresh database with zero active `super_admin` records, `ADMIN_EMAIL` and `ADMIN_PASSWORD` (>= 8 chars) from `.env.local` / environment variables safely provision the first `super_admin` into `platform_admins`. Once an active `super_admin` exists in production, authentication strictly uses `platform_admins` DB credentials.
- **Live DB Role & Status Enforcement**: `requireAdmin()` (`src/lib/api-auth.ts`) and `GET /api/admin/auth` re-query `platform_admins` (`is_active` and `role`) on every check to revoke access immediately when deactivated or demoted.
- **Deactivating a Salon**: Setting `is_active = false` immediately prevents salon owners/staff from logging in (`SALON_INACTIVE` error) and disables public customer booking for that slug.
- **Trial Extensions**: Super admins can manually extend `trial_ends_at` or override `subscription_status` to `'active'` directly from the salon edit modal.
- **Responsive Mobile Layout & Typography**: Admin KPI statistics (Overview, Plans, Analytics) render as a 2x2 responsive grid on mobile screens (`grid-cols-2 lg:grid-cols-4`) to eliminate excessive vertical scroll on small devices (e.g. 320px–375px). Action buttons (`Public Page ↗`, `Owner ERP ➔`, `Public Booking ↗`) enforce `inline-flex shrink-0 whitespace-nowrap` to prevent arrow glyphs from wrapping onto subsequent lines. Tenant URLs are displayed with clean root-relative routing (`/[slug]`).
- **High-Performance Lateral Queries & Instant Prefetch**: `/api/admin/salons` and `/api/admin/overview` use optimized PostgreSQL lateral joins (`LEFT JOIN LATERAL`) for salon metrics (staff, services, customers, appointments, revenue), eliminating Cartesian multiplication. Navigation links enforce `prefetch={true}` with skeleton loaders for instantaneous directory tab switching. One-click owner impersonation (`handleImpersonate`) is available directly on both `/admin` overview and `/admin/salons`.

---

## 8. Shared Dependencies
- `src/lib/api-auth.ts`: `requireAdmin`.
- `src/lib/auth.ts`: `ADMIN_COOKIE_NAME` (`studiodesk_admin_session`), `verifyAdminSessionToken`, `createAdminSessionToken`.
- `src/lib/plan.ts`: `invalidateSalonPlanCache`.
- `src/proxy.ts`: Intercepts all requests to `/admin/*` and redirects unauthenticated requests to `/admin/login`.

---

## 9. Cross-Panel Effects
- **Deactivating a Tenant**: Instantly locks out the owner panel (`/app/*`) and turns public booking (`/[slug]`) to a 404 / closed page.
- **Upgrading a Plan**: Immediately unlocks gated modules in the Owner Panel (e.g., custom logo upload, VIP memberships, and advanced reports).
- **Custom Domain Verification**: Allows customer traffic from third-party domains to render the salon booking wizard directly.

---

## 10. Known Gaps / TODO / UNVERIFIED Items
- Automated DNS lookup/verification via Cloudflare or AWS Route53 API is UNVERIFIED / currently done manually by the super admin.
- Direct tenant impersonation (logging into a tenant's dashboard as owner from the admin panel) is supported via `POST /api/admin/impersonate` and exited via `POST /api/admin/exit-impersonation`.

---

## 11. "Where to Look First" Cheat Sheet
- **Admin authentication & login logic**: `src/app/api/admin/auth/route.ts`
- **Tenant management API**: `src/app/api/admin/salons/route.ts` & `src/app/api/admin/salons/[id]/route.ts`
- **Plan feature flags & pricing**: `src/app/api/admin/plans/route.ts`
- **Super admin layout & navigation**: `src/app/admin/layout.tsx`

