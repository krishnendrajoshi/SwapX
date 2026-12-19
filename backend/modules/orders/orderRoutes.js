const express = require('express');
const orderController = require('./orderController');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.get('/', orderController.getMyOrders);
router.get('/:id', orderController.getOrderById);
router.post('/:id/confirm-handover', orderController.confirmHandover);
router.post('/:id/mark-received', orderController.markOrderReceived);
router.post('/:id/cancel', orderController.cancelOrder);

module.exports = router;
