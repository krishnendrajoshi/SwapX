const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const { pool } = require('./config/db');
const { uploadsBaseDir } = require('./middleware/uploadMiddleware');
const { notFoundHandler, errorHandler } = require('./middleware/errorMiddleware');

const authRoutes = require('./modules/auth/authRoutes');
const sellerRoutes = require('./modules/seller/sellerRoutes');
const productRoutes = require('./modules/products/productRoutes');
const offerRoutes = require('./modules/offers/offerRoutes');
const messageRoutes = require('./modules/messages/messageRoutes');
const cartRoutes = require('./modules/orders/cartRoutes');
const checkoutRoutes = require('./modules/orders/checkoutRoutes');
const orderRoutes = require('./modules/orders/orderRoutes');
const walletRoutes = require('./modules/wallet/walletRoutes');
const jpvmRoutes = require('./modules/payments/jpvmRoutes');
const paymentRoutes = require('./modules/payments/paymentRoutes');
const disputeRoutes = require('./modules/payments/disputeRoutes');
const tutorRoutes = require('./modules/tutors/tutorRoutes');
const tutorDashRoutes = require('./modules/tutors/tutorDashRoutes');
const tutorBookingRoutes = require('./modules/tutors/tutorBookingRoutes');
const adminRoutes = require('./modules/admin/adminRoutes');

function createApp() {
  const app = express();
  app.set('trust proxy', 1);   // <-- ADD THIS LINE

  app.use(helmet({
    contentSecurityPolicy: false // Frontend uses inline onclick handlers and Google Fonts / FontAwesome CDNs
  }));

  app.use(cors({
    origin: process.env.FRONTEND_URL || true,
    credentials: true
  }));

  app.use(express.json({
    limit: '2mb',
    verify: (req, res, buf) => {
      req.rawBody = buf.toString('utf8');
    }
  }));
  app.use(express.urlencoded({ extended: true }));

  // Serve frontend from frontend_zip
  const frontendDir = path.resolve(__dirname, '..', 'frontend');
  app.use(express.static(frontendDir));

  // Serve uploaded files
  app.use('/uploads', express.static(uploadsBaseDir));

  // Health check
  app.get('/api/health', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ success: true, status: 'ok', db: 'connected' });
    } catch (err) {
      res.status(500).json({ success: false, status: 'error', db: 'disconnected' });
    }
  });

  // Mount unified modules
  app.use('/api', authRoutes);
  app.use('/api/seller', sellerRoutes);
  app.use('/api/products', productRoutes);
  app.use('/api/products', messageRoutes);
  app.use('/api/offers', offerRoutes);
  app.use('/api/cart', cartRoutes);
  app.use('/api/checkout', checkoutRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/wallet', walletRoutes);
  app.use('/api/jpvm', jpvmRoutes);
  app.use('/api/payment', paymentRoutes);
  app.use('/api/disputes', disputeRoutes);
  app.use('/api/tutors', tutorRoutes);
  app.use('/api/tutor', tutorDashRoutes);
  app.use('/api/tutor-bookings', tutorBookingRoutes);
  app.use('/api/admin', adminRoutes);

  app.use('/api', notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
