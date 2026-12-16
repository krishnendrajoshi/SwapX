const express = require('express');
const rateLimit = require('express-rate-limit');
const authController = require('./authController');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many authentication attempts. Please try again later.' }
});

router.post('/signup', authLimiter, authController.signup);
router.post('/login', authLimiter, authController.login);
router.get('/me', requireAuth, authController.getMe);
router.post('/add-role', requireAuth, authController.addRole);

module.exports = router;
