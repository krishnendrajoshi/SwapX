# SwapX Integration Plan

## Phase 1: Project Structure & Configuration
- Create unified project layout in `c:\trail_swapX`:
  - `frontend/` (copied from `frontend_zip/SwapX/public/`)
  - `backend/` (`server.js`, `app.js`, `config/`, `middleware/`, `services/`, `modules/`)
  - `database/` (`schema.sql`, `migrations/001_unified_schema.sql`, `seeds/`)
  - `docs/`, `tests/`, `.env.example`, `package.json`, `README.md`.

## Phase 2: Database Migration
- Run non-destructive migration `001_unified_schema.sql` on `swapx` database to alter `users` (making `usn` PK while keeping `id` UNIQUE AI) and create all unified tables.
- Provision `jpvm_wallets` + 50-token starter grant for any existing users.

## Phase 3: Backend Module Integration
1. `modules/auth`: Login ZIP auth adapted for email login, unified JWT (`usn`, `email`, `id`, `isBuyer`, `isSeller`, `isTutor`, `isAdmin`), signup wallet + 50-token starter grant, and role addition.
2. `modules/seller`: Seller onboarding (`seller_profiles`), profile read/update, `requireSeller` middleware.
3. `modules/products` & `modules/offers`: Product ZIP controllers/routes with `users(usn)`, `requireSeller`, `file_uploads` metadata, and frontend-compatible response adapter.
4. `modules/wallet` & `modules/payments`: Payment ZIP services/controllers adapted to `usn` FKs, ledger-based atomic transactions, UPI QR generation via `qrcode`, honest pending-verification states, disputes, and refunds.
5. `modules/orders`: Persistent single-seller cart, checkout (`TOKENS`, `UPI`, `COD`), order lifecycle, campus handover confirmation, and trust score updates.
6. `modules/tutors`: Multiple tutor listings per `tutor_usn`, availability slots, double-booking-proof slot reservation with atomic JPVM token transfer, and PDF study notes.
7. `modules/messages`: Persistent buyer-seller product messaging.
8. `modules/admin`: Admin management of students, trust scores, payment records, disputes, and audit logs.

## Phase 4: Frontend Integration
- Update `frontend/login.html` and `frontend/auth.js` for email-based login.
- Update `frontend/script.js` to use unified API contracts, handle 401 session expiry, render backend-generated UPI QR codes, support campus handover confirmation, and remove `localStorage` as domain truth.

## Phase 5: Testing & Verification
- Automated API & integration tests covering Auth, Seller, Products, Offers, Tutors, Wallet/Payments, Orders/Handover, and Admin.
- End-to-end verification against live Express server + MySQL.
