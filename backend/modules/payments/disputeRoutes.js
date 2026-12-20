const express = require('express');
const disputeService = require('./disputeService');
const { requireAuth } = require('../../middleware/authMiddleware');
const { assertPositiveInt } = require('../../utils/validationUtils');

const router = express.Router();

router.use(requireAuth);

router.post('/create', async (req, res, next) => {
  try {
    const transactionId = assertPositiveInt(req.body.transactionId, 'transactionId');
    const data = await disputeService.createDispute({
      raisedByUsn: req.user.usn,
      transactionId,
      reason: req.body.reason,
      ipAddress: req.ip
    });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/', async (req, res, next) => {
  try {
    const data = await disputeService.getMyDisputes(req.user.usn);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

module.exports = router;
