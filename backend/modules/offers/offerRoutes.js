const express = require('express');
const { requireAuth } = require('../../middleware/authMiddleware');
const {
  submitOffer,
  directBuy,
  getMyOffers,
  counterOffer,
  acceptOffer,
  rejectOffer
} = require('./offerController');

const router = express.Router();

router.use(requireAuth);
router.post('/', submitOffer);
router.post('/direct-buy', directBuy);
router.get('/my-offers', getMyOffers);
router.patch('/:orderId/counter', counterOffer);
router.patch('/:orderId/accept', acceptOffer);
router.patch('/:orderId/reject', rejectOffer);

module.exports = router;
