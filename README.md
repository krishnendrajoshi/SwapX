# SwapX — Unified Campus Marketplace, Student Tutors & JPVM Payment System

SwapX is a unified full-stack Node.js + Express + MySQL 8.0 application for KLE Tech campus students.

## Architecture Overview

- **Backend (`backend/`)**: Modular Express REST API with MySQL (`mysql2/promise`), `bcryptjs` password hashing, JWT authentication with live DB role verification (`requireAuth`, `requireSeller`, `requireTutor`, `requireAdmin`), Multer local file uploads (`backend/uploads/`), `helmet`, `cors`, and rate-limited auth endpoints.
- **Database (`database/`)**: MySQL 8.0+ schema (`users.usn` canonical PK) with non-destructive programmatic migrations (`backend/database/migrate.js`) and versioned migration scripts (`database/migrations/`).
- **Frontend (`frontend/`)**: Unified vanilla HTML/CSS/JS SPA using a single design system (`css/design-system.css`), shared API/UI utilities (`js/api.js`), SwapX SVG favicon (`favicon.svg`), skeleton loaders, dark/light theme toggle, and dedicated Admin Console (`admin.html`).

---

## Folder Structure

```text
SwapX/
├── backend/
│   ├── app.js
│   ├── server.js
│   ├── config/
│   │   ├── db.js
│   │   └── paymentConfig.js          # 1 SwapX Token = ₹1 (JPVM_TOKENS_PER_INR=1)
│   ├── database/
│   │   └── migrate.js                # Non-destructive schema, migration 002, admin seed
│   ├── middleware/
│   │   ├── authMiddleware.js
│   │   ├── errorMiddleware.js
│   │   └── uploadMiddleware.js       # Products (images/PDFs), tutor notes, profile images
│   ├── modules/
│   │   ├── admin/                    # Student trust, wallets, transactions, disputes, logs
│   │   ├── auth/                     # Signup, login (student + admin), profile image, password
│   │   ├── messages/                 # Preserved product messaging API
│   │   ├── offers/                   # Price negotiation (submit, accept, reject, counter, direct-buy)
│   │   ├── orders/                   # Cart, cart checkout, accepted-offer checkout, handover
│   │   ├── payments/                 # JPVM token purchase/verify, independent UPI QR, disputes
│   │   ├── products/                 # Product CRUD + Seller Hub listing edits
│   │   ├── seller/                   # Seller onboarding, inventory, sales orders, UPI verification
│   │   ├── tutors/                   # Tutor listings, weekday-filtered slots, bookings, PDF notes
│   │   └── wallet/                   # JPVM wallet balance, starter grant, ledger history
│   ├── uploads/
│   └── utils/
├── database/
│   ├── schema.sql
│   └── migrations/
│       ├── 001_unified_schema.sql
│       └── 002_profile_offers_admin.sql
├── docs/
├── frontend/
│   ├── favicon.svg
│   ├── index.html
│   ├── login.html                    # Student login + unobtrusive Login as Admin
│   ├── signup.html
│   ├── market.html                   # Unified marketplace, offers, orders, wallet, tutors, profile, support
│   ├── admin.html                    # Admin Dashboard
│   ├── css/design-system.css
│   └── js/
│       ├── api.js
│       ├── auth.js
│       ├── market.js
│       └── admin.js
├── tests/
│   ├── swapx.integration.test.js
│   └── features.integration.test.js
├── .env.example
└── package.json
```

---

## Payment Architecture

SwapX maintains three independent payment methods with **no escrow accounts**:

1. **SwapX Tokens (JPVM — Joint Payment Verification Mechanism)**:
   - Token purchases (`POST /api/jpvm/purchase`, `POST /api/jpvm/payment/verify`) use `1 SwapX Token = ₹1` (`JPVM_TOKENS_PER_INR=1`), idempotency keys, and HMAC-SHA256 gateway signature verification.
   - Marketplace token checkout transfers tokens directly between buyer and seller JPVM wallets and records `jpvm_transactions` + `payment_records`.
2. **UPI Payment**: Independent of JPVM; generates seller UPI QR codes (`qrcode`), records UTR references (`VERIFICATION_PENDING`), and requires seller/admin verification before handover completion.
3. **Cash on Delivery (COD)**: Independent of JPVM; creates `HANDOVER_PENDING` orders completed upon dual-party campus handover confirmation.

---

## Setup, Migration & Running

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment**:
   Copy `.env.example` to `.env` and set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, and `JWT_SECRET`.
3. **Run database migrations** (non-destructive; also seeds the initial admin account):
   ```bash
   node backend/database/migrate.js
   ```
4. **Start the server**:
   ```bash
   node backend/server.js
   ```
   Open `http://localhost:3000`.
5. **Run automated integration tests**:
   ```bash
   node --test tests/*.test.js
   ```

---

## Initial Demo Administrator

- **Login URL**: `http://localhost:3000/login.html` → click **Login as Admin**
- **Username**: `admin@kletech` (configurable via `ADMIN_EMAIL`)
- **Initial Password**: `Admin@123` (configurable via `ADMIN_PASSWORD`, stored as bcrypt hash in `users`, and changeable from the Admin Dashboard's **Admin Password** tab)

---

## External Gateway Credentials (Optional)

- `PAYMENT_GATEWAY_KEY_ID`, `PAYMENT_GATEWAY_KEY_SECRET`, `PAYMENT_GATEWAY_WEBHOOK_SECRET` (Razorpay): Required only for live real-money JPVM token purchase verification. Without these, token purchase requests remain in `CREATED` status and `/api/jpvm/payment/verify` returns `503 GATEWAY_NOT_CONFIGURED`.
- `UPI_VERIFICATION_PROVIDER`, `UPI_VERIFICATION_API_KEY`, `UPI_VERIFICATION_WEBHOOK_SECRET`: Optional automated UPI verification; defaults to `none` (manual seller/admin verification).
