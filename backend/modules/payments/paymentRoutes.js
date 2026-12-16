const express = require('express');
const paymentService = require('./paymentService');
const { requireAuth } = require('../../middleware/authMiddleware');
const { assertPositiveInt } = require('../../utils/validationUtils');

const router = express.Router();

router.use(requireAuth);

router.post('/upi/details', async (req, res, next) => {
  try {
    const data = await paymentService.upsertUserUpiDetails({
      usn: req.user.usn,
      upiId: req.body.upiId || req.body.upi_id,
      payeeName: req.body.payeeName || req.user.name,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/upi/details', async (req, res, next) => {
  try {
    const data = await paymentService.getUserUpiDetails(req.user.usn);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/upi/generate-qr', async (req, res, next) => {
  try {
    const orderId = assertPositiveInt(req.body.orderId, 'orderId');
    const data = await paymentService.generateOrderUpiQr({
      buyerUsn: req.user.usn,
      orderId,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/upi/submit-reference', async (req, res, next) => {
  try {
    const paymentId = assertPositiveInt(req.body.paymentId, 'paymentId');
    const data = await paymentService.submitUpiReference({
      buyerUsn: req.user.usn,
      paymentId,
      providerReference: req.body.providerReference || req.body.upiRef,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/upi/:paymentId/confirm', async (req, res, next) => {
  try {
    const paymentId = assertPositiveInt(req.params.paymentId, 'paymentId');
    const data = await paymentService.confirmUpiPayment({
      actorUsn: req.user.usn,
      isAdmin: req.user.isAdmin,
      paymentId,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/upi/history', async (req, res, next) => {
  try {
    const data = await paymentService.getMyUpiPayments(req.user.usn);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

module.exports = router;
