# SwapX Unified Database Design

## 1. Design Principles
- **Single Unified MySQL 8.0+ Database**: `swapx`
- **Canonical User Identity**: `users.usn` (`VARCHAR(15) PRIMARY KEY`) is the shared foreign-key target across all modules. `users.email` is `UNIQUE`. Numeric `users.id` is retained as `UNIQUE AUTO_INCREMENT` for non-destructive migration of existing rows.
- **No Duplicate User Tables**: `STUDENT` (Product ZIP) and `users` (Payment ZIP) are retired and unified into `swapx.users`.
- **Non-Destructive Migration**: Existing `swapx.users` rows are preserved via `ALTER TABLE` migrations (`database/migrations/001_unified_schema.sql`).

## 2. Core Tables
1. `users`: `usn` (PK), `id` (UNIQUE AI), `email` (UNIQUE), `name`, `semester`, `dept`, `dob`, `password_hash`, `is_buyer`, `is_seller`, `is_tutor`, `is_admin`, `upi_id`, `trust_score`, `is_active`, `created_at`, `updated_at`.
2. `seller_profiles`: `usn` (PK, FK -> `users.usn`), `mobile`, `address`, `upi_id`, `status` (`ACTIVE`, `SUSPENDED`), `created_at`, `updated_at`.
3. `products`: `product_id` (PK AI), `seller_usn` (FK -> `users.usn`), `product_name`, `category`, `product_type` (`SELL`, `LEND`), `listed_price`, `stock`, `product_status` (`AVAILABLE`, `RESERVED`, `SOLD`, `LENT`), `product_description`, `image_url`, `notes_pdf_url`, `created_at`, `updated_at`.
4. `product_offers`: `offer_id` (PK AI), `product_id` (FK), `buyer_usn` (FK), `seller_usn` (FK), `negotiated_price`, `order_value`, `last_offered_by` (`BUYER`, `SELLER`), `offer_status` (`PENDING`, `CONFIRMED`, `CANCELLED`), `created_at`, `updated_at`.
5. `cart_items`: `cart_item_id` (PK AI), `buyer_usn` (FK), `product_id` (FK), `seller_usn` (FK), `quantity`, `created_at`, `UNIQUE (buyer_usn, product_id)`.
6. `orders`: `order_id` (PK AI), `buyer_usn` (FK), `seller_usn` (FK), `total_amount`, `payment_method` (`TOKENS`, `UPI`, `COD`), `payment_status` (`PENDING`, `VERIFICATION_PENDING`, `VERIFIED`, `FAILED`, `REFUNDED`), `order_status` (`CREATED`, `PAYMENT_PENDING`, `PAYMENT_VERIFIED`, `HANDOVER_PENDING`, `HANDOVER_CONFIRMED`, `COMPLETED`, `CANCELLED`, `DISPUTED`, `REFUNDED`), `upi_ref`, `buyer_handover_confirmed`, `seller_handover_confirmed`, `idempotency_key` (UNIQUE), `created_at`, `updated_at`.
7. `order_items`: `order_item_id` (PK AI), `order_id` (FK), `product_id` (FK), `title`, `unit_price`, `quantity`, `subtotal`.
8. `jpvm_wallets`: `wallet_id` (PK AI), `usn` (UNIQUE, FK -> `users.usn`), `available_balance`, `locked_balance`, `starter_grant_claimed` (`TINYINT(1)`), `created_at`, `updated_at`.
9. `jpvm_purchases`: `purchase_id` (PK AI), `usn` (FK), `money_amount`, `token_amount`, `conversion_rate`, `gateway_order_id` (UNIQUE), `payment_gateway_reference` (UNIQUE), `idempotency_key` (UNIQUE), `payment_status`, `gateway_payload` (JSON), `created_at`, `updated_at`.
10. `jpvm_transactions`: `transaction_id` (PK AI), `sender_usn` (FK), `receiver_usn` (FK), `transaction_type` (`STARTER_GRANT`, `PURCHASE`, `LOCK`, `RELEASE`, `REFUND`, `TRANSFER`), `token_amount`, `transaction_status`, `order_id` (FK), `booking_id` (FK), `idempotency_key` (UNIQUE), `notes`, `created_at`, `updated_at`.
11. `payment_records`: `payment_id` (PK AI), `buyer_usn` (FK), `payee_usn` (FK), `order_id` (FK), `booking_id` (FK), `payment_method`, `payment_amount`, `token_amount`, `payment_reference` (UNIQUE), `upi_id`, `upi_uri`, `provider_reference`, `payment_status`, `created_at`, `updated_at`.
12. `user_payment_details`: `payment_detail_id` (PK AI), `usn` (UNIQUE, FK), `upi_id`, `payee_name`, `created_at`, `updated_at`.
13. `disputes`: `dispute_id` (PK AI), `transaction_id` (UNIQUE, FK), `raised_by_usn` (FK), `against_usn` (FK), `reason`, `dispute_status`, `resolution`, `resolved_by_usn` (FK), `created_at`, `resolved_at`.
14. `tutor_listings`: `tutor_id` (PK AI), `tutor_usn` (FK -> `users.usn`), `subjects` (JSON/TEXT), `bio`, `experience`, `preferred_location`, `session_duration_minutes`, `tokens_per_session`, `status` (`ACTIVE`, `PAUSED`), `created_at`, `updated_at`. (Multiple listings per `tutor_usn` supported.)
15. `tutor_availability`: `availability_id` (PK AI), `tutor_id` (FK -> `tutor_listings.tutor_id`), `day_of_week`, `time_slot`, `is_active`.
16. `tutor_bookings`: `booking_id` (PK AI), `student_usn` (FK), `tutor_usn` (FK), `tutor_id` (FK), `availability_id` (FK), `subject`, `session_date`, `tokens_paid`, `booking_status` (`PENDING`, `ACCEPTED`, `COMPLETED`, `REJECTED`, `CANCELLED`), `payment_status` (`PENDING`, `PAID`, `REFUNDED`), `active_slot_key` (`VARCHAR(120)` UNIQUE when active — prevents double-booking at DB level!), `idempotency_key` (UNIQUE), `created_at`, `updated_at`.
17. `tutor_notes`: `note_id` (PK AI), `tutor_usn` (FK), `tutor_id` (FK), `title`, `subject`, `description`, `file_url`, `file_size`, `created_at`, `updated_at`.
18. `file_uploads`: `file_id` (PK AI), `owner_usn` (FK), `entity_type` (`PRODUCT_IMAGE`, `PRODUCT_PDF`, `TUTOR_NOTE`), `entity_id`, `storage_provider` (`LOCAL`, `S3`), `storage_key`, `file_url`, `mime_type`, `file_size`, `created_at`.
19. `product_messages`: `message_id` (PK AI), `product_id` (FK), `sender_usn` (FK), `receiver_usn` (FK), `message`, `created_at`.
20. `transaction_logs` (Audit & Admin Logs): `log_id` (PK AI), `usn` (FK), `actor_usn` (FK), `action_type`, `entity_type`, `entity_id`, `amount_tokens`, `amount_inr`, `details` (JSON), `ip_address`, `created_at`.
