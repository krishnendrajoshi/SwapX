const express = require('express');
const sellerController = require('./sellerController');
const { requireAuth, requireSeller } = require('../../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.post('/onboard', sellerController.onboardOrUpdateSeller);
router.get('/profile', requireSeller, sellerController.getSellerProfile);
router.put('/profile', requireSeller, sellerController.onboardOrUpdateSeller);
router.get('/products', requireSeller, sellerController.getSellerProducts);
router.get('/orders', requireSeller, sellerController.getSellerOrders);
router.post('/orders/:orderId/verify-payment', requireSeller, sellerController.verifySellerOrderPayment);

module.exports = router;
