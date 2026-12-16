# SwapX API Compatibility Report

## 1. Authentication & Identity Endpoints
| Endpoint | Frontend Expectation | Login ZIP Original | Unified Implementation |
|---|---|---|---|
| `POST /api/signup` | `{ role, email, name, usn, semester, dept, dob, password, upi_id, ...tutor }` -> `{ token, user }` | Same, but no wallet/starter grant or tutor/seller profile | Canonical signup: creates `users`, initializes `jpvm_wallets` + 50-token starter grant, creates `seller_profiles` if seller, creates `tutor_listings` if tutor. Returns `{ token, user }`. |
| `POST /api/login` | `{ email, password, role? }` -> `{ token, user, hasRole }` | `{ role, usn, password }` | Updated to **email + password** login per Part 4. Returns `{ token, user, hasRole }`. |
| `GET /api/me` | `{ user }` | `{ user }` | Returns canonical user with `usn`, `email`, `name`, `semester`, `dept`, `dob`, `isBuyer`, `isSeller`, `isTutor`, `isAdmin`, `upiId`, `trustScore`, `sellerProfile`. |
| `POST /api/add-role` | `{ role, upi_id?, ...tutor? }` -> `{ user }` | Only `buyer`/`seller` | Supports `buyer`, `seller` (creates `seller_profiles`), and `tutor` (requires/unlocks seller capability & creates `tutor_listings`). |

## 2. Product & Offer Field Mapping
Frontend (`script.js`) expects:
- `id` (maps to `product_id`)
- `title` (maps to `product_name`)
- `price` (maps to `listed_price`)
- `stock` (new column `stock`, default `1`)
- `category` (`category`)
- `description` (`product_description`)
- `image_url` (`image_url`)
- `status` (`'Active'` when `product_status === 'AVAILABLE'`, else `product_status`)
- `seller_usn`, `seller_id` (alias for compatibility), `seller_name`, `seller_dept`

The unified Product controller returns **both** the canonical snake_case Product ZIP fields (`product_id`, `product_name`, `listed_price`, `product_type`, `product_status`, `product_description`) **and** the frontend-expected adapter fields (`id`, `title`, `price`, `stock`, `description`, `status`) so both existing Product contracts and the Frontend UI work without conflict.

## 3. Frontend Feature Classification (Part 12)
| Frontend Feature | Classification | Backend Module |
|---|---|---|
| Signup / Login / Logout / Role Upgrade | 2. Supported after integration | `modules/auth` (Login ZIP) |
| Marketplace Browse, Search, Category Filter | 2. Supported after integration | `modules/products` (Product ZIP) |
| Product Details & Delete Listing | 2. Supported after integration | `modules/products` (Product ZIP) |
| Create Product with Image Upload | 2. Supported after integration | `modules/products` + `file_uploads` |
| Offers & Direct Buy (`/api/offers/*`) | 1. Already supported | `modules/offers` (Product ZIP) |
| Token Wallet & Transactions (`/api/wallet`) | 2. Supported after integration | `modules/wallet` (Payment ZIP) |
| JPVM Token Purchase, Transfer, History | 2. Supported after integration | `modules/payments` (Payment ZIP) |
| UPI QR Generation & Reference Verification | 2. Supported after integration | `modules/payments` (Payment ZIP) |
| Disputes & Refunds (`/api/disputes/*`) | 2. Supported after integration | `modules/payments` (Payment ZIP) |
| Admin Wallets, Transactions, Disputes, Logs | 2. Supported after integration | `modules/admin` (Payment ZIP + audit) |
| Seller Onboarding & Profile | 3. New supporting module | `modules/seller` |
| Single-Seller Cart (`/api/cart/*`) | 3. New supporting module | `modules/orders` |
| Checkout, Orders & Campus Handover | 3. New supporting module | `modules/orders` + `modules/payments` |
| Student Tutors, Availability, Bookings, PDF Notes | 3. New supporting module | `modules/tutors` |
| Buyer-Seller Product Chat (`/api/products/:id/messages`) | 3. New supporting module | `modules/messages` |
| Order Tracking (Customer Care) | 3. New supporting module | `modules/orders` |
| Assist Description Button (`generateAiDesc`) | 5. Local UI template helper (not AI) | Frontend local helper, labeled clearly |
| Live Payment Gateway (Razorpay/PSP) | 4. Requires external credentials | Sandbox/pending-verification fallback when unconfigured |
