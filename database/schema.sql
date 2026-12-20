-- SwapX Unified Database Schema (MySQL 8.0+)
-- Canonical User Identity: users.usn (PRIMARY KEY)

CREATE DATABASE IF NOT EXISTS swapx
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE swapx;

-- 1. Canonical Users Table (Login ZIP foundation + unified role/trust flags)
CREATE TABLE IF NOT EXISTS users (
  usn           VARCHAR(15)  NOT NULL PRIMARY KEY,
  id            INT          NOT NULL AUTO_INCREMENT UNIQUE,
  email         VARCHAR(150) NOT NULL UNIQUE,
  name          VARCHAR(100) NOT NULL,
  semester      TINYINT      NOT NULL,
  dept          VARCHAR(20)  NOT NULL,
  dob           DATE         NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  is_buyer      TINYINT(1)   NOT NULL DEFAULT 1,
  is_seller     TINYINT(1)   NOT NULL DEFAULT 0,
  is_tutor      TINYINT(1)   NOT NULL DEFAULT 0,
  is_admin      TINYINT(1)   NOT NULL DEFAULT 0,
  upi_id        VARCHAR(120) NULL,
  profile_image VARCHAR(255) NULL,
  trust_score      INT          NOT NULL DEFAULT 0,
  is_active        TINYINT(1)   NOT NULL DEFAULT 1,
  suspended_reason VARCHAR(500) NULL,
  suspended_at     TIMESTAMP    NULL,
  suspended_by     VARCHAR(15)  NULL,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_users_email (email),
  INDEX idx_users_active (is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Seller Onboarding & Profiles (Part 5)
CREATE TABLE IF NOT EXISTS seller_profiles (
  usn           VARCHAR(15)  NOT NULL PRIMARY KEY,
  mobile        VARCHAR(20)  NULL,
  address       VARCHAR(255) NULL,
  upi_id        VARCHAR(120) NOT NULL,
  status        ENUM('ACTIVE', 'SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_seller_profile_user FOREIGN KEY (usn) REFERENCES users(usn) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Products (Product ZIP)
CREATE TABLE IF NOT EXISTS products (
  product_id          INT            AUTO_INCREMENT PRIMARY KEY,
  seller_usn          VARCHAR(15)    NOT NULL,
  product_name        VARCHAR(150)   NOT NULL,
  category            VARCHAR(50)    NOT NULL,
  product_type        ENUM('SELL', 'LEND') NOT NULL DEFAULT 'SELL',
  listed_price        DECIMAL(10, 2) NOT NULL,
  stock               INT            NOT NULL DEFAULT 1,
  product_status      ENUM('AVAILABLE', 'RESERVED', 'SOLD', 'LENT') NOT NULL DEFAULT 'AVAILABLE',
  product_description TEXT           NULL,
  image_url           VARCHAR(255)   NULL,
  notes_pdf_url       VARCHAR(255)   NULL,
  moderation_status   ENUM('ACTIVE', 'HIDDEN', 'REMOVED') NOT NULL DEFAULT 'ACTIVE',
  moderation_reason   VARCHAR(500)   NULL,
  moderated_by        VARCHAR(15)    NULL,
  moderated_at        TIMESTAMP      NULL,
  created_at          TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_products_price CHECK (listed_price >= 0),
  CONSTRAINT chk_products_stock CHECK (stock >= 0),
  CONSTRAINT fk_product_seller FOREIGN KEY (seller_usn) REFERENCES users(usn) ON DELETE CASCADE,
  INDEX idx_products_seller (seller_usn),
  INDEX idx_products_category (category),
  INDEX idx_products_status (product_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Product Offers / Negotiation (Product ZIP)
CREATE TABLE IF NOT EXISTS product_offers (
  offer_id        INT            AUTO_INCREMENT PRIMARY KEY,
  product_id      INT            NOT NULL,
  buyer_usn       VARCHAR(15)    NOT NULL,
  seller_usn      VARCHAR(15)    NOT NULL,
  negotiated_price DECIMAL(10,2) NULL,
  order_value     DECIMAL(10,2)  NOT NULL,
  last_offered_by ENUM('BUYER', 'SELLER') NOT NULL DEFAULT 'BUYER',
  offer_status    ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED') NOT NULL DEFAULT 'PENDING',
  created_at      TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_offer_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE,
  CONSTRAINT fk_offer_buyer FOREIGN KEY (buyer_usn) REFERENCES users(usn) ON DELETE CASCADE,
  CONSTRAINT fk_offer_seller FOREIGN KEY (seller_usn) REFERENCES users(usn) ON DELETE CASCADE,
  INDEX idx_offer_product (product_id),
  INDEX idx_offer_buyer (buyer_usn),
  INDEX idx_offer_seller (seller_usn),
  INDEX idx_offer_status (offer_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Persistent Single-Seller Cart
CREATE TABLE IF NOT EXISTS cart_items (
  cart_item_id INT         AUTO_INCREMENT PRIMARY KEY,
  buyer_usn    VARCHAR(15) NOT NULL,
  product_id   INT         NOT NULL,
  seller_usn   VARCHAR(15) NOT NULL,
  quantity     INT         NOT NULL DEFAULT 1,
  created_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_cart_qty CHECK (quantity > 0),
  CONSTRAINT uq_cart_buyer_product UNIQUE (buyer_usn, product_id),
  CONSTRAINT fk_cart_buyer FOREIGN KEY (buyer_usn) REFERENCES users(usn) ON DELETE CASCADE,
  CONSTRAINT fk_cart_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE,
  CONSTRAINT fk_cart_seller FOREIGN KEY (seller_usn) REFERENCES users(usn) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Marketplace Orders & Campus Handover Lifecycle (Part 9)
CREATE TABLE IF NOT EXISTS orders (
  order_id                  INT            AUTO_INCREMENT PRIMARY KEY,
  buyer_usn                 VARCHAR(15)    NOT NULL,
  seller_usn                VARCHAR(15)    NOT NULL,
  offer_id                  INT            NULL,
  total_amount              DECIMAL(12, 2) NOT NULL,
  payment_method            ENUM('TOKENS', 'UPI', 'COD') NOT NULL,
  payment_status            ENUM('PENDING', 'VERIFICATION_PENDING', 'VERIFIED', 'FAILED', 'REFUNDED') NOT NULL DEFAULT 'PENDING',
  order_status              ENUM('CREATED', 'PAYMENT_PENDING', 'PAYMENT_VERIFIED', 'HANDOVER_PENDING', 'HANDOVER_CONFIRMED', 'COMPLETED', 'CANCELLED', 'DISPUTED', 'REFUNDED') NOT NULL DEFAULT 'CREATED',
  upi_ref                   VARCHAR(128)   NULL,
  buyer_handover_confirmed  TINYINT(1)     NOT NULL DEFAULT 0,
  seller_handover_confirmed TINYINT(1)     NOT NULL DEFAULT 0,
  idempotency_key           VARCHAR(128)   NOT NULL UNIQUE,
  created_at                TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_orders_total CHECK (total_amount >= 0),
  CONSTRAINT fk_orders_buyer FOREIGN KEY (buyer_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_seller FOREIGN KEY (seller_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_orders_offer FOREIGN KEY (offer_id) REFERENCES product_offers(offer_id) ON DELETE SET NULL,
  INDEX idx_orders_buyer (buyer_usn),
  INDEX idx_orders_seller (seller_usn),
  INDEX idx_orders_status (order_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS order_items (
  order_item_id INT            AUTO_INCREMENT PRIMARY KEY,
  order_id      INT            NOT NULL,
  product_id    INT            NULL,
  title         VARCHAR(150)   NOT NULL,
  unit_price    DECIMAL(10, 2) NOT NULL,
  quantity      INT            NOT NULL,
  subtotal      DECIMAL(12, 2) NOT NULL,
  CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE CASCADE,
  CONSTRAINT fk_order_items_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Tutor Listings, Availability, Bookings & PDF Notes (Part 7)
CREATE TABLE IF NOT EXISTS tutor_listings (
  tutor_id                 INT          AUTO_INCREMENT PRIMARY KEY,
  tutor_usn                VARCHAR(15)  NOT NULL,
  subjects                 TEXT         NOT NULL,
  bio                      TEXT         NOT NULL,
  experience               VARCHAR(255) NULL,
  preferred_location       VARCHAR(150) NOT NULL,
  session_duration_minutes INT          NOT NULL DEFAULT 60,
  tokens_per_session       INT          NOT NULL,
  status                   ENUM('ACTIVE', 'PAUSED') NOT NULL DEFAULT 'ACTIVE',
  moderation_status        ENUM('ACTIVE', 'HIDDEN', 'REMOVED') NOT NULL DEFAULT 'ACTIVE',
  moderation_reason        VARCHAR(500) NULL,
  moderated_by             VARCHAR(15)  NULL,
  moderated_at             TIMESTAMP    NULL,
  created_at               TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at               TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_tutor_tokens CHECK (tokens_per_session > 0),
  CONSTRAINT chk_tutor_duration CHECK (session_duration_minutes > 0),
  CONSTRAINT fk_tutor_user FOREIGN KEY (tutor_usn) REFERENCES users(usn) ON DELETE CASCADE,
  INDEX idx_tutor_usn (tutor_usn),
  INDEX idx_tutor_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tutor_availability (
  availability_id INT          AUTO_INCREMENT PRIMARY KEY,
  tutor_id        INT          NOT NULL,
  day_of_week     VARCHAR(20)  NOT NULL,
  time_slot       VARCHAR(60)  NOT NULL,
  is_active       TINYINT(1)   NOT NULL DEFAULT 1,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_avail_tutor FOREIGN KEY (tutor_id) REFERENCES tutor_listings(tutor_id) ON DELETE CASCADE,
  INDEX idx_avail_tutor (tutor_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tutor_bookings (
  booking_id      INT          AUTO_INCREMENT PRIMARY KEY,
  student_usn     VARCHAR(15)  NOT NULL,
  tutor_usn       VARCHAR(15)  NOT NULL,
  tutor_id        INT          NOT NULL,
  availability_id INT          NOT NULL,
  subject         VARCHAR(120) NOT NULL,
  session_date    DATE         NOT NULL,
  tokens_paid     INT          NOT NULL,
  booking_status  ENUM('PENDING', 'ACCEPTED', 'COMPLETED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  payment_status  ENUM('PENDING', 'PAID', 'REFUNDED') NOT NULL DEFAULT 'PENDING',
  active_slot_key VARCHAR(120) NULL UNIQUE,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  created_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_tb_student FOREIGN KEY (student_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_tb_tutor_user FOREIGN KEY (tutor_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_tb_listing FOREIGN KEY (tutor_id) REFERENCES tutor_listings(tutor_id) ON DELETE RESTRICT,
  CONSTRAINT fk_tb_avail FOREIGN KEY (availability_id) REFERENCES tutor_availability(availability_id) ON DELETE RESTRICT,
  INDEX idx_tb_student (student_usn),
  INDEX idx_tb_tutor (tutor_usn),
  INDEX idx_tb_date (session_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tutor_notes (
  note_id     INT          AUTO_INCREMENT PRIMARY KEY,
  tutor_usn   VARCHAR(15)  NOT NULL,
  tutor_id    INT          NULL,
  title       VARCHAR(150) NOT NULL,
  subject     VARCHAR(100) NOT NULL,
  description TEXT         NULL,
  file_url    VARCHAR(255) NOT NULL,
  file_size   INT          NOT NULL DEFAULT 0,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_note_user FOREIGN KEY (tutor_usn) REFERENCES users(usn) ON DELETE CASCADE,
  CONSTRAINT fk_note_listing FOREIGN KEY (tutor_id) REFERENCES tutor_listings(tutor_id) ON DELETE SET NULL,
  INDEX idx_note_tutor (tutor_usn)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. JPVM Wallets, Purchases, Ledger Transactions, UPI & Disputes (Payment ZIP adapted to USN)
CREATE TABLE IF NOT EXISTS jpvm_wallets (
  wallet_id             INT          AUTO_INCREMENT PRIMARY KEY,
  usn                   VARCHAR(15)  NOT NULL UNIQUE,
  available_balance     INT UNSIGNED NOT NULL DEFAULT 0,
  locked_balance        INT UNSIGNED NOT NULL DEFAULT 0,
  starter_grant_claimed TINYINT(1)   NOT NULL DEFAULT 0,
  created_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_wallet_usn FOREIGN KEY (usn) REFERENCES users(usn) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS jpvm_purchases (
  purchase_id               INT            AUTO_INCREMENT PRIMARY KEY,
  usn                       VARCHAR(15)    NOT NULL,
  money_amount              DECIMAL(12, 2) NOT NULL,
  token_amount              INT UNSIGNED   NOT NULL,
  conversion_rate           INT UNSIGNED   NOT NULL DEFAULT 1,
  gateway_order_id          VARCHAR(128)   NOT NULL UNIQUE,
  payment_gateway_reference VARCHAR(128)   NULL UNIQUE,
  idempotency_key           VARCHAR(128)   NOT NULL UNIQUE,
  payment_status            ENUM('CREATED', 'PENDING', 'VERIFIED', 'FAILED') NOT NULL DEFAULT 'CREATED',
  gateway_payload           JSON           NULL,
  created_at                TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at                TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_purchase_money CHECK (money_amount > 0),
  CONSTRAINT chk_purchase_tokens CHECK (token_amount > 0),
  CONSTRAINT fk_purchase_usn FOREIGN KEY (usn) REFERENCES users(usn) ON DELETE RESTRICT,
  INDEX idx_purchase_usn (usn),
  INDEX idx_purchase_status (payment_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS jpvm_transactions (
  transaction_id     INT          AUTO_INCREMENT PRIMARY KEY,
  sender_usn         VARCHAR(15)  NULL,
  receiver_usn       VARCHAR(15)  NULL,
  transaction_type   ENUM('STARTER_GRANT', 'PURCHASE', 'LOCK', 'RELEASE', 'REFUND', 'TRANSFER') NOT NULL,
  token_amount       INT UNSIGNED NOT NULL,
  transaction_status ENUM('PAYMENT_PENDING', 'AWAITING_DELIVERY', 'AWAITING_BUYER_CONFIRMATION', 'COMPLETED', 'CANCELLED', 'DISPUTED', 'REFUNDED') NOT NULL,
  order_id           INT          NULL,
  booking_id         INT          NULL,
  idempotency_key    VARCHAR(128) NOT NULL UNIQUE,
  notes              VARCHAR(255) NULL,
  created_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_jpvm_tx_amount CHECK (token_amount > 0),
  CONSTRAINT fk_jpvm_tx_sender FOREIGN KEY (sender_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_jpvm_tx_receiver FOREIGN KEY (receiver_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_jpvm_tx_order FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE SET NULL,
  CONSTRAINT fk_jpvm_tx_booking FOREIGN KEY (booking_id) REFERENCES tutor_bookings(booking_id) ON DELETE SET NULL,
  INDEX idx_jpvm_tx_sender (sender_usn),
  INDEX idx_jpvm_tx_receiver (receiver_usn),
  INDEX idx_jpvm_tx_status (transaction_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS payment_records (
  payment_id         INT            AUTO_INCREMENT PRIMARY KEY,
  buyer_usn          VARCHAR(15)    NOT NULL,
  payee_usn          VARCHAR(15)    NOT NULL,
  order_id           INT            NULL,
  booking_id         INT            NULL,
  payment_method     ENUM('UPI', 'JPVM', 'COD') NOT NULL,
  payment_amount     DECIMAL(12, 2) NOT NULL,
  token_amount       INT UNSIGNED   NULL,
  payment_reference  VARCHAR(128)   NOT NULL UNIQUE,
  upi_id             VARCHAR(120)   NULL,
  upi_uri            TEXT           NULL,
  provider_reference VARCHAR(128)   NULL,
  payment_status     ENUM('PAYMENT_PENDING', 'PAYMENT_VERIFICATION_PENDING', 'PAYMENT_COMPLETED', 'AWAITING_DELIVERY', 'AWAITING_BUYER_CONFIRMATION', 'COMPLETED', 'CANCELLED', 'DISPUTED', 'REFUNDED') NOT NULL DEFAULT 'PAYMENT_PENDING',
  created_at         TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_payment_amount CHECK (payment_amount >= 0),
  CONSTRAINT fk_payment_buyer FOREIGN KEY (buyer_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_payee FOREIGN KEY (payee_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_payment_order FOREIGN KEY (order_id) REFERENCES orders(order_id) ON DELETE SET NULL,
  CONSTRAINT fk_payment_booking FOREIGN KEY (booking_id) REFERENCES tutor_bookings(booking_id) ON DELETE SET NULL,
  INDEX idx_payment_buyer (buyer_usn),
  INDEX idx_payment_payee (payee_usn),
  INDEX idx_payment_status (payment_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_payment_details (
  payment_detail_id INT          AUTO_INCREMENT PRIMARY KEY,
  usn               VARCHAR(15)  NOT NULL UNIQUE,
  upi_id            VARCHAR(120) NOT NULL,
  payee_name        VARCHAR(120) NOT NULL,
  created_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_upi_usn FOREIGN KEY (usn) REFERENCES users(usn) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS disputes (
  dispute_id     INT         AUTO_INCREMENT PRIMARY KEY,
  transaction_id INT         NOT NULL UNIQUE,
  raised_by_usn  VARCHAR(15) NOT NULL,
  against_usn    VARCHAR(15) NOT NULL,
  reason         TEXT        NOT NULL,
  dispute_status ENUM('OPEN', 'UNDER_REVIEW', 'RESOLVED_RELEASE', 'RESOLVED_REFUND') NOT NULL DEFAULT 'OPEN',
  resolution     TEXT        NULL,
  resolved_by_usn VARCHAR(15) NULL,
  created_at     TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at    TIMESTAMP   NULL,
  CONSTRAINT fk_dispute_tx FOREIGN KEY (transaction_id) REFERENCES jpvm_transactions(transaction_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dispute_raised FOREIGN KEY (raised_by_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_dispute_against FOREIGN KEY (against_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  CONSTRAINT fk_dispute_admin FOREIGN KEY (resolved_by_usn) REFERENCES users(usn) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. File Upload Metadata (Part 11)
CREATE TABLE IF NOT EXISTS file_uploads (
  file_id          INT          AUTO_INCREMENT PRIMARY KEY,
  owner_usn        VARCHAR(15)  NOT NULL,
  entity_type      ENUM('PRODUCT_IMAGE', 'PRODUCT_PDF', 'TUTOR_NOTE', 'PROFILE_IMAGE') NOT NULL,
  entity_id        INT          NULL,
  storage_provider VARCHAR(30)  NOT NULL DEFAULT 'LOCAL',
  storage_key      VARCHAR(255) NOT NULL,
  file_url         VARCHAR(255) NOT NULL,
  mime_type        VARCHAR(100) NOT NULL,
  file_size        INT          NOT NULL,
  created_at       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_file_owner FOREIGN KEY (owner_usn) REFERENCES users(usn) ON DELETE CASCADE,
  INDEX idx_file_owner (owner_usn)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Buyer-Seller Product Messages
CREATE TABLE IF NOT EXISTS product_messages (
  message_id   INT         AUTO_INCREMENT PRIMARY KEY,
  product_id   INT         NOT NULL,
  sender_usn   VARCHAR(15) NOT NULL,
  receiver_usn VARCHAR(15) NOT NULL,
  message      TEXT        NOT NULL,
  created_at   TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_msg_product FOREIGN KEY (product_id) REFERENCES products(product_id) ON DELETE CASCADE,
  CONSTRAINT fk_msg_sender FOREIGN KEY (sender_usn) REFERENCES users(usn) ON DELETE CASCADE,
  CONSTRAINT fk_msg_receiver FOREIGN KEY (receiver_usn) REFERENCES users(usn) ON DELETE CASCADE,
  INDEX idx_msg_product (product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Transaction & Admin Audit Logs (Part 10 & 15)
CREATE TABLE IF NOT EXISTS transaction_logs (
  log_id        INT            AUTO_INCREMENT PRIMARY KEY,
  usn           VARCHAR(15)    NULL,
  actor_usn     VARCHAR(15)    NULL,
  action_type   VARCHAR(80)    NOT NULL,
  entity_type   VARCHAR(50)    NOT NULL,
  entity_id     VARCHAR(64)    NULL,
  amount_tokens INT            NULL,
  amount_inr    DECIMAL(12, 2) NULL,
  details       JSON           NULL,
  ip_address    VARCHAR(64)    NULL,
  created_at    TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_log_usn FOREIGN KEY (usn) REFERENCES users(usn) ON DELETE SET NULL,
  CONSTRAINT fk_log_actor_usn FOREIGN KEY (actor_usn) REFERENCES users(usn) ON DELETE SET NULL,
  INDEX idx_log_usn (usn),
  INDEX idx_log_action (action_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Admin Moderation Audit Logs
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  audit_id    INT          AUTO_INCREMENT PRIMARY KEY,
  admin_usn   VARCHAR(15)  NOT NULL,
  action      VARCHAR(80)  NOT NULL,
  target_type ENUM('USER', 'PRODUCT', 'ORDER', 'FILE', 'TUTOR', 'DISPUTE', 'SYSTEM') NOT NULL,
  target_id   VARCHAR(64)  NOT NULL,
  reason      VARCHAR(500) NULL,
  details     JSON         NULL,
  ip_address  VARCHAR(64)  NULL,
  created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_audit_admin FOREIGN KEY (admin_usn) REFERENCES users(usn) ON DELETE RESTRICT,
  INDEX idx_audit_admin (admin_usn),
  INDEX idx_audit_action (action),
  INDEX idx_audit_target (target_type, target_id),
  INDEX idx_audit_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
