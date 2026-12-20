const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });

async function migrate() {
  const dbName = process.env.DB_NAME || 'swapx';
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    allowPublicKeyRetrieval: true,   // <-- ADD THIS LINE
    multipleStatements: true
  });

  try {
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${dbName}\``);

    // Check if users table already exists (e.g. from Login ZIP)
    const [tables] = await conn.query(
      `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users'`,
      [dbName]
    );

    if (tables.length > 0) {
      // Check current PRIMARY KEY of users
      const [pkRows] = await conn.query(
        `SELECT COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users' AND CONSTRAINT_NAME = 'PRIMARY'`,
        [dbName]
      );
      const pkCol = pkRows[0]?.COLUMN_NAME;

      if (pkCol !== 'usn') {
        console.log('Promoting users.usn to PRIMARY KEY while preserving id as UNIQUE AUTO_INCREMENT...');
        // Ensure id is a regular INT first if needed, then swap PK, then restore AUTO_INCREMENT + UNIQUE
        await conn.query(`ALTER TABLE users MODIFY COLUMN id INT NOT NULL`);
        await conn.query(`ALTER TABLE users DROP PRIMARY KEY, ADD PRIMARY KEY (usn)`);
        await conn.query(`ALTER TABLE users ADD UNIQUE KEY uq_users_id (id)`);
        await conn.query(`ALTER TABLE users MODIFY COLUMN id INT NOT NULL AUTO_INCREMENT`);
      }

      // Add missing columns safely
      const [cols] = await conn.query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'users'`,
        [dbName]
      );
      const colSet = new Set(cols.map((c) => c.COLUMN_NAME));

      const alterations = [];
      if (!colSet.has('is_tutor')) alterations.push(`ADD COLUMN is_tutor TINYINT(1) NOT NULL DEFAULT 0 AFTER is_seller`);
      if (!colSet.has('is_admin')) alterations.push(`ADD COLUMN is_admin TINYINT(1) NOT NULL DEFAULT 0 AFTER is_tutor`);
      if (!colSet.has('profile_image')) alterations.push(`ADD COLUMN profile_image VARCHAR(255) NULL AFTER upi_id`);
      if (!colSet.has('trust_score')) alterations.push(`ADD COLUMN trust_score INT NOT NULL DEFAULT 0 AFTER upi_id`);
      if (!colSet.has('is_active')) alterations.push(`ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER trust_score`);
      if (!colSet.has('updated_at')) alterations.push(`ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at`);

      if (alterations.length > 0) {
        await conn.query(`ALTER TABLE users ${alterations.join(', ')}`);
        console.log('Updated users table columns.');
      }

      // Align collation with unified schema so all foreign keys on users(usn) match
      await conn.query(`ALTER TABLE users CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    }

    // Execute full schema.sql (CREATE TABLE IF NOT EXISTS)
    const schemaPath = path.resolve(__dirname, '..', '..', 'database', 'schema.sql');
    let schemaSql = fs.readFileSync(schemaPath, 'utf8');
    // Replace hardcoded USE swapx; with configured dbName
    schemaSql = schemaSql.replace(/CREATE DATABASE IF NOT EXISTS swapx[\s\S]*?USE swapx;/i, '');
    await conn.query(schemaSql);
    console.log('Unified schema applied.');

    // Incremental non-destructive upgrades for existing tables (Migration 002)
    await conn.query(
      `ALTER TABLE product_offers MODIFY COLUMN offer_status ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED') NOT NULL DEFAULT 'PENDING'`
    );
    await conn.query(
      `ALTER TABLE jpvm_purchases MODIFY COLUMN conversion_rate INT UNSIGNED NOT NULL DEFAULT 1`
    );
    await conn.query(
      `ALTER TABLE file_uploads MODIFY COLUMN entity_type ENUM('PRODUCT_IMAGE', 'PRODUCT_PDF', 'TUTOR_NOTE', 'PROFILE_IMAGE') NOT NULL`
    );

    const [orderCols] = await conn.query(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'orders'`,
      [dbName]
    );
    const orderColSet = new Set(orderCols.map((c) => c.COLUMN_NAME));
    if (!orderColSet.has('offer_id')) {
      await conn.query(`ALTER TABLE orders ADD COLUMN offer_id INT NULL AFTER seller_usn`);
      await conn.query(
        `ALTER TABLE orders ADD CONSTRAINT fk_orders_offer FOREIGN KEY (offer_id) REFERENCES product_offers(offer_id) ON DELETE SET NULL`
      );
      console.log('Added orders.offer_id column.');
    }

    // Incremental non-destructive upgrades for Admin Moderation (Migration 003)
    const addColsIfMissing = async (tableName, definitions) => {
      const [existingCols] = await conn.query(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
        [dbName, tableName]
      );
      const existingSet = new Set(existingCols.map((c) => c.COLUMN_NAME));
      const toAdd = definitions.filter(([col]) => !existingSet.has(col)).map(([, sql]) => `ADD COLUMN ${sql}`);
      if (toAdd.length > 0) {
        await conn.query(`ALTER TABLE \`${tableName}\` ${toAdd.join(', ')}`);
        console.log(`Updated ${tableName} with moderation columns.`);
      }
    };

    await addColsIfMissing('users', [
      ['suspended_reason', 'suspended_reason VARCHAR(500) NULL AFTER is_active'],
      ['suspended_at', 'suspended_at TIMESTAMP NULL AFTER suspended_reason'],
      ['suspended_by', 'suspended_by VARCHAR(15) NULL AFTER suspended_at']
    ]);

    await addColsIfMissing('products', [
      ['moderation_status', "moderation_status ENUM('ACTIVE', 'HIDDEN', 'REMOVED') NOT NULL DEFAULT 'ACTIVE' AFTER notes_pdf_url"],
      ['moderation_reason', 'moderation_reason VARCHAR(500) NULL AFTER moderation_status'],
      ['moderated_by', 'moderated_by VARCHAR(15) NULL AFTER moderation_reason'],
      ['moderated_at', 'moderated_at TIMESTAMP NULL AFTER moderated_by']
    ]);

    await addColsIfMissing('tutor_listings', [
      ['moderation_status', "moderation_status ENUM('ACTIVE', 'HIDDEN', 'REMOVED') NOT NULL DEFAULT 'ACTIVE' AFTER status"],
      ['moderation_reason', 'moderation_reason VARCHAR(500) NULL AFTER moderation_status'],
      ['moderated_by', 'moderated_by VARCHAR(15) NULL AFTER moderation_reason'],
      ['moderated_at', 'moderated_at TIMESTAMP NULL AFTER moderated_by']
    ]);

    // Seed initial demo administrator securely if not already present
    const adminEmail = process.env.ADMIN_EMAIL || 'admin@kletech';
    const adminPassword = process.env.ADMIN_PASSWORD || 'Admin@123';
    const adminUsn = 'ADMINKLETECH1';
    const [existingAdmins] = await conn.query(
      `SELECT usn FROM users WHERE email = ? OR usn = ? LIMIT 1`,
      [adminEmail, adminUsn]
    );
    if (existingAdmins.length === 0) {
      const adminHash = await bcrypt.hash(adminPassword, 10);
      await conn.query(
        `INSERT INTO users
          (usn, email, name, semester, dept, dob, password_hash, is_buyer, is_seller, is_tutor, is_admin, trust_score, is_active)
         VALUES (?, ?, 'SwapX Administrator', 8, 'ADMIN', '1995-01-01', ?, 0, 0, 0, 1, 100, 1)`,
        [adminUsn, adminEmail, adminHash]
      );
      console.log(`Seeded initial admin account (${adminEmail}).`);
    }

    // Provision wallets + 50-token starter grant for any existing users without a wallet
    const starterTokens = Number(process.env.STARTER_GRANT_TOKENS || 50);
    const [existingUsers] = await conn.query(`SELECT usn, name, is_seller, upi_id FROM users`);
    for (const u of existingUsers) {
      await conn.query(
        `INSERT IGNORE INTO jpvm_wallets (usn, available_balance, locked_balance, starter_grant_claimed)
         VALUES (?, ?, 0, 1)`,
        [u.usn, starterTokens]
      );
      const grantKey = `STARTER_GRANT_${u.usn}`;
      await conn.query(
        `INSERT IGNORE INTO jpvm_transactions
          (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, idempotency_key, notes)
         VALUES (NULL, ?, 'STARTER_GRANT', ?, 'COMPLETED', ?, 'Welcome 50-token starter grant')`,
        [u.usn, starterTokens, grantKey]
      );
      if (u.is_seller && u.upi_id) {
        await conn.query(
          `INSERT IGNORE INTO seller_profiles (usn, upi_id, status) VALUES (?, ?, 'ACTIVE')`,
          [u.usn, u.upi_id]
        );
        await conn.query(
          `INSERT IGNORE INTO user_payment_details (usn, upi_id, payee_name) VALUES (?, ?, ?)`,
          [u.usn, u.upi_id, u.name]
        );
      }
    }
    console.log(`Migration complete. Verified ${existingUsers.length} existing user(s).`);
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  migrate().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}

module.exports = { migrate };
