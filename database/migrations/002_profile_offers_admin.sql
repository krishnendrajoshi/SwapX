-- Migration 002: Profile images, accepted-offer checkout linkage, 1:1 token rate, and admin provisioning.
-- Note: backend/database/migrate.js executes these changes idempotently against existing databases.

-- 1. Add users.profile_image if missing
-- ALTER TABLE users ADD COLUMN profile_image VARCHAR(255) NULL AFTER upi_id;

-- 2. Extend product_offers.offer_status to support COMPLETED (prevents reusing an accepted offer)
-- ALTER TABLE product_offers MODIFY COLUMN offer_status ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED') NOT NULL DEFAULT 'PENDING';

-- 3. Add orders.offer_id FK to product_offers(offer_id)
-- ALTER TABLE orders ADD COLUMN offer_id INT NULL AFTER seller_usn;
-- ALTER TABLE orders ADD CONSTRAINT fk_orders_offer FOREIGN KEY (offer_id) REFERENCES product_offers(offer_id) ON DELETE SET NULL;

-- 4. Update jpvm_purchases.conversion_rate default to 1 (1 SwapX Token = 1 INR)
-- ALTER TABLE jpvm_purchases MODIFY COLUMN conversion_rate INT UNSIGNED NOT NULL DEFAULT 1;

-- 5. Extend file_uploads.entity_type to include PROFILE_IMAGE
-- ALTER TABLE file_uploads MODIFY COLUMN entity_type ENUM('PRODUCT_IMAGE', 'PRODUCT_PDF', 'TUTOR_NOTE', 'PROFILE_IMAGE') NOT NULL;
