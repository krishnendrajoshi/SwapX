-- Migration 001: Non-destructive upgrade of canonical users table and unified SwapX tables
-- Safe to run multiple times via backend/database/migrate.js

-- Note: backend/database/migrate.js handles conditional ALTER TABLE statements for users
-- (promoting usn to PRIMARY KEY while preserving id UNIQUE AUTO_INCREMENT and adding new columns),
-- then executes database/schema.sql to create all unified tables,
-- and provisions starter-grant wallets for existing users.
