const express = require('express');
const orderController = require('./orderController');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.get('/', orderController.getCheckoutSummary);
router.get('/offer/:offerId', orderController.getCheckoutSummary);
router.post('/place-order', orderController.placeOrder);
router.post('/place-offer-order', orderController.placeOrder);

module.exports = router;
