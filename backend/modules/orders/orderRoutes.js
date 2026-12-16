const express = require('express');
const orderController = require('./orderController');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.get('/', orderController.getMyOrders);
router.get('/:id', orderController.getOrderById);
router.post('/:id/confirm-handover', orderController.confirmHandover);

module.exports = router;
