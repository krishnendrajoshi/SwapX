# Assumptions and Decisions

1. **Canonical Primary Key (`usn`) with Backward-Compatible `id`**:
   - The existing `swapx.users` table on this machine already contains 3 user rows with `id` as `PRIMARY KEY` and `usn` as `UNIQUE`.
   - Decision: Use a non-destructive `ALTER TABLE` migration to promote `usn` to `PRIMARY KEY` while keeping `id` as `UNIQUE AUTO_INCREMENT`. All foreign keys across all modules reference `users(usn)`.

2. **Email-Based Login (Part 4)**:
   - `login_zip` and `frontend_zip` originally prompted for `USN` on the login screen.
   - Decision: Per Part 4 ("Users must log in using their email address and password"), `/api/login`, `login.html`, and `auth.js` are updated to authenticate via `email` + `password`.

3. **50-Token Starter Grant Idempotency**:
   - Decision: Every newly registered user receives a `jpvm_wallets` row with `50` tokens, backed by a `STARTER_GRANT` record in `jpvm_transactions` with `idempotency_key = 'STARTER_GRANT_' + usn` (`UNIQUE`) and `starter_grant_claimed = 1`.

4. **Payment Gateway & UPI Verification**:
   - External Razorpay/UPI PSP credentials are not configured in the local environment.
   - Decision: No fake successful payments are fabricated. UPI orders enter `PAYMENT_PENDING` / `VERIFICATION_PENDING` until verified by the seller (for direct UPI) or an authorized admin/webhook. JPVM token purchases require gateway verification or remain `CREATED`/`PENDING`.

5. **Tutoring as a Seller Capability**:
   - Per Part 7, tutoring is a seller capability rather than a separate login system. Users can create multiple tutor listings under the same `usn`, and `POST /api/add-role` with `role: 'tutor'` unlocks tutor capability on the same account.

6. **File Storage**:
   - Local disk storage under `backend/uploads/` (`images/`, `pdfs/`, `notes/`) is used with MIME/extension/size validation, path-traversal protection, and metadata persisted in `file_uploads` so it can later swap to S3-compatible storage.

7. **Frontend `Assist` Button**:
   - `generateAiDesc()` in `frontend/script.js` is a deterministic local template helper, not an external AI service. It is kept as a harmless UI convenience without claiming AI integration.
