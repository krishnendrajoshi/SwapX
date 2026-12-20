const express = require('express');
const tutorController = require('./tutorController');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.use(requireAuth);
router.post('/', tutorController.createBooking);
router.get('/my', tutorController.getMyBookings);
router.post('/:id/accept', (req, res, next) => tutorController.transitionBooking(req, res, next, 'accept'));
router.post('/:id/reject', (req, res, next) => tutorController.transitionBooking(req, res, next, 'reject'));
router.post('/:id/complete', (req, res, next) => tutorController.transitionBooking(req, res, next, 'complete'));
router.post('/:id/cancel', (req, res, next) => tutorController.transitionBooking(req, res, next, 'cancel'));

module.exports = router;
