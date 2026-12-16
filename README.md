# SwapX — Unified Campus Marketplace, Student Tutors & JPVM Payment System

SwapX is a unified full-stack Node.js + Express + MySQL 8.0 application integrating:
- **Frontend** (`frontend_zip`): Marketplace, Product Details, Single-Seller Cart, Checkout (Tokens / UPI QR / COD), Seller Hub, Offline Student Tutors & PDF Notes, Token Wallet, Profile, Customer Care, and Buyer-Seller Chat.
- **Authentication** (`feature-login_zip`): Canonical `users` table (`usn` primary key, unique `@kletech.ac.in` email), `bcryptjs` password hashing, and unified JWT claims.
- **Products & Offers** (`feature-product_zip`): Product listings, image/PDF uploads, and offer negotiation (`submit`, `counter`, `accept`, `reject`, `direct-buy`).
- **Payments & JPVM Wallet** (`feature-payment_zip`): Ledger-based JPVM token wallet, 50-token idempotent starter grant, UPI QR generation (`qrcode`), pending-verification payment states, disputes, refunds, and admin audit logging.
- **Supporting Modules**: Seller onboarding (`seller_profiles`), persistent cart/orders with campus handover & trust score updates, multiple tutor listings per USN with double-booking prevention, and product messaging.

---

## Project Structure

```
SWAPX/
├── frontend/                  # HTML, CSS, JS from frontend_zip
├── backend/
│   ├── app.js                 # Unified Express application
│   ├── server.js              # Server entrypoint
│   ├── config/                # DB pool & payment config
│   ├── database/migrate.js    # Non-destructive MySQL migration runner
│   ├── middleware/            # Auth (JWT + DB roles), error handler, Multer uploads
│   ├── modules/
│   │   ├── admin/             # Admin student/trust/wallet/dispute/log endpoints
│   │   ├── auth/              # Login ZIP auth + signup starter grant
│   │   ├── messages/          # Buyer-seller product chat
│   │   ├── offers/            # Product ZIP offer negotiation
│   │   ├── orders/            # Persistent cart, checkout, orders, handover
│   │   ├── payments/          # JPVM, UPI QR, disputes
│   │   ├── products/          # Product ZIP CRUD + response adapter
│   │   ├── seller/            # Seller onboarding & seller dashboard
│   │   ├── tutors/            # Multiple tutor listings, bookings, PDF notes
│   │   └── wallet/            # Ledger-based JPVM wallet & starter grant
│   ├── utils/                 # Validation & transaction logging helpers
│   └── uploads/               # Local file storage (images, pdfs, notes)
├── database/
│   ├── schema.sql             # Complete unified MySQL schema
│   └── migrations/            # Non-destructive migration scripts
├── docs/                      # Audit, API compatibility, DB design, integration plan
├── tests/                     # Automated integration test suite
├── .env.example
└── package.json
```

---

## Setup & Run Instructions

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment**:
   Copy `.env.example` to `.env` and fill in your MySQL credentials (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`) and `JWT_SECRET`.

3. **Initialize / migrate the MySQL database**:
   ```bash
   npm run db:migrate
   ```

4. **Start the application**:
   ```bash
   npm start
   ```
   Then open `http://localhost:3000` in your browser.

5. **Run automated integration tests**:
   ```bash
   npm test
   ```

---

## External Credentials (Optional)
- `PAYMENT_GATEWAY_KEY_ID`, `PAYMENT_GATEWAY_KEY_SECRET`, `PAYMENT_GATEWAY_WEBHOOK_SECRET` (e.g., Razorpay): Required only for live real-money JPVM token purchases. Without these, token purchases remain in `CREATED` state and direct UPI orders remain in `PAYMENT_PENDING` / `VERIFICATION_PENDING` until verified by the seller or admin.
