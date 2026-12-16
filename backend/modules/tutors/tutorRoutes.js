const express = require('express');
const tutorController = require('./tutorController');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.get('/', tutorController.listTutors);
router.post('/listings', requireAuth, tutorController.createTutorListing);
router.get('/:id', tutorController.getTutorById);
router.get('/:id/slots', tutorController.getTutorSlots);

module.exports = router;
