const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET missing. Copy .env.example to .env and fill it in.');
  process.exit(1);
}

const { createApp } = require('./app');
const { pool } = require('./config/db');

const PORT = Number(process.env.PORT || 3000);
const app = createApp();

const server = app.listen(PORT, async () => {
  console.log(`SwapX unified server running at http://localhost:${PORT}`);
  try {
    await pool.query('SELECT 1');
    console.log('MySQL connected.');
  } catch (err) {
    console.error('MySQL connection FAILED:', err.code, err.message);
  }
});

module.exports = { app, server };
