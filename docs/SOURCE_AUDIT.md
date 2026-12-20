# SwapX Source Audit Report

## 1. Overview
Four source ZIPs were audited before any code integration:
1. `frontend_zip` (`media_1797444145359_88266501.zip`)
2. `feature-login_zip` (`media_1797444145359_7ffdbc0b.zip`)
3. `feature-product_zip` (`media_1797444145359_f04b5e7b.zip`)
4. `feature-payment_zip` (`media_1797444145359_2537d227.zip`)

No code from any `main` branch was inspected or used.

---

## 2. File-by-File Disposition

### A. `frontend_zip` (Frontend Source of Truth)
- **Retained**:
  - `public/index.html` — Landing page with Buyer / Seller / Tutor entry cards.
  - `public/login.html` — Login page (modified minimally to use Email + Password instead of USN + Password per Part 4).
  - `public/signup.html` — Registration and role-upgrade page (preserved, with seller onboarding fields aligned).
  - `public/market.html` — Main SPA shell (Marketplace, Product Details, Cart, Checkout, Seller Hub, Student Tutors, Tutor Detail & Booking, Tutor Dashboard, Profile & Wallet, Customer Care, Chat, Modals).
  - `public/style.css` — Full styling preserved untouched.
  - `public/auth.js` — Adapted for email-based login, centralized API handling, and token storage.
  - `public/script.js` — Adapted to use unified backend APIs, handle expired sessions, and avoid `localStorage` as source of truth for domain data.
- **Excluded (Must NOT be used)**:
  - `server.js`, `db.js`, `migrate.js`, `schema.sql`, `package.json`, `.env.example` (frontend ZIP's own backend/DB/auth).

### B. `feature-login_zip` (Authentication Source of Truth)
- **Retained & Adapted**:
  - `server.js` -> Extracted into `backend/modules/auth/` and `backend/middleware/authMiddleware.js`.
  - `db.js` -> Adapted into `backend/config/db.js`.
  - `schema.sql` -> Canonical `users` table foundation (`usn` as PK, `email` unique, `password_hash`, `is_buyer`, `is_seller`, `upi_id`).
  - Password hashing (`bcryptjs`), `@kletech.ac.in` email validation, USN/UPI/DOB validation, and `jwt.sign`/`jwt.verify` logic retained.
  - Adapted `/api/login` to authenticate via **email + password**, and JWT payload expanded to include `usn`, `email`, `id`, `isBuyer`, `isSeller`, `isTutor`, `isAdmin`.
- **Excluded**:
  - `public/*` (replaced by `frontend_zip/public/*`).

### C. `feature-product_zip` (Product & Offer Backend Source of Truth)
- **Retained & Adapted**:
  - `controllers/productController.js` -> `backend/modules/products/productController.js` (preserved CRUD, filtering, ownership checks, file cleanup; added seller verification & response adapter for frontend fields).
  - `controllers/offerController.js` -> `backend/modules/offers/offerController.js` (preserved offer submission, counter-offer, accept, reject, direct-buy with `FOR UPDATE` locking).
  - `middleware/uploadMiddleware.js` -> `backend/middleware/uploadMiddleware.js` (preserved multer disk storage, MIME & size validation, safe filenames; extended for tutor PDF notes & upload metadata persistence).
  - `routes/productRoutes.js`, `routes/offerRoutes.js` -> Mounted under `/api/products` and `/api/offers`.
- **Excluded / Replaced**:
  - `database/swapx_db.sql` `STUDENT` table (replaced by canonical `users` table).
  - `middleware/authMiddleware.js` (replaced by unified Login-issued JWT middleware).
  - Standalone `server.js`.

### D. `feature-payment_zip` (Payment, Wallet, JPVM, UPI, Disputes, Admin Source of Truth)
- **Retained & Adapted**:
  - `config/paymentConfig.js` -> `backend/config/paymentConfig.js`.
  - `services/walletService.js`, `jpvmService.js`, `paymentService.js`, `qrService.js`, `transactionService.js`, `disputeService.js` -> Migrated to `backend/modules/payments/` and `backend/modules/wallet/`, adapted from numeric `user_id` to canonical `usn` foreign keys referencing `users(usn)`.
  - `controllers/walletController.js`, `jpvmController.js`, `paymentController.js`, `transactionController.js`, `disputeController.js`, `adminController.js`.
  - `routes/walletRoutes.js`, `jpvmRoutes.js`, `paymentRoutes.js`, `transactionRoutes.js`, `disputeRoutes.js`, `adminRoutes.js`.
  - `utils/transactionUtils.js`, `utils/validationUtils.js`.
- **Excluded / Removed**:
  - `controllers/authController.js`, `services/authService.js`, `routes/authRoutes.js`, `middleware/authMiddleware.js` (duplicate authentication system removed).
  - `database/schema.sql` `users`, `products`, `tutoring_sessions`, `orders` (replaced by unified schema).
  - Standalone `app.js`, `server.js`, `public/*`.

---

## 3. Existing Bugs & Security Risks Found in Source ZIPs
1. **Login ZIP**:
   - JWT only contained `{ id }` (numeric ID), incompatible with Product (`usn`) and Payment (`userId, email, role`).
   - `/api/login` accepted `usn` instead of `email`.
   - No `helmet` or rate-limiting on auth endpoints.
   - `users` table had `id` as PK instead of `usn` as PK.
2. **Product ZIP**:
   - `POST /api/products` did not verify `is_seller` / seller onboarding status; any authenticated user could create products.
   - `authMiddleware.js` returned HTTP 403 on expired token instead of 401.
   - `PRODUCT` referenced a separate `STUDENT` table instead of canonical `users`.
   - `stock` field expected by frontend was missing from `PRODUCT`.
3. **Payment ZIP**:
   - Maintained a separate `users` table and separate `authController`/`signToken` with numeric `user_id`.
   - `adminMiddleware` trusted `req.user.role` from JWT without re-checking DB state (we will verify against DB `users.is_admin`).
   - `jpvm_wallets` defaulted to `0` without automatic idempotent 50-token starter grant on registration.
4. **Frontend ZIP**:
   - `login.html` / `auth.js` prompted for USN instead of email on login.
   - `proceedToPayment()` used external `https://api.qrserver.com/...` for QR images instead of backend-generated QR data URLs.
   - `script.js` used `p.seller_id === user.id` in a few places where canonical `seller_usn === user.usn` is safer.
   - Product details view lacked an "Offers / Negotiate" UI hook if desired, and order handover confirmation buttons needed to be exposed in Orders & Seller Hub.
