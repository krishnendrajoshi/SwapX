const express = require('express');
const tutorController = require('./tutorController');
const { requireAuth, requireTutor } = require('../../middleware/authMiddleware');
const { uploadTutorNotePdf } = require('../../middleware/uploadMiddleware');

const router = express.Router();

router.get('/notes', tutorController.listAllNotes);
router.get('/notes/:id/download', tutorController.downloadNote);

router.use(requireAuth, requireTutor);
router.get('/dashboard', tutorController.getTutorDashboard);
router.put('/profile', tutorController.updateTutorProfile);
router.post('/notes', uploadTutorNotePdf, tutorController.uploadNote);
router.put('/notes/:id', tutorController.updateNote);
router.delete('/notes/:id', tutorController.deleteNote);

module.exports = router;
