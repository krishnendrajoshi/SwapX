const express = require('express');
const jpvmService = require('./jpvmService');
const { getPaymentConfig } = require('../../config/paymentConfig');
const { requireAuth } = require('../../middleware/authMiddleware');

const router = express.Router();

router.get('/config', (req, res) => {
  const { jpvm, gateway, starterGrantTokens } = getPaymentConfig();
  res.json({
    success: true,
    data: {
      tokensPerInr: jpvm.tokensPerInr,
      minPurchaseInr: jpvm.minPurchaseInr,
      maxPurchaseInr: jpvm.maxPurchaseInr,
      starterGrantTokens,
      gatewayProvider: gateway.provider,
      gatewayConfigured: gateway.isConfigured(),
      demoModeEnabled: jpvm.demoPurchasesEnabled
    }
  });
});

router.use(requireAuth);

router.post('/purchase', async (req, res, next) => {
  try {
    const data = await jpvmService.initiateTokenPurchase({
      usn: req.user.usn,
      moneyAmount: req.body.moneyAmount,
      idempotencyKey: req.body.idempotencyKey,
      ipAddress: req.ip
    });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/demo-purchase', async (req, res, next) => {
  try {
    const data = await jpvmService.demoTokenPurchase({
      usn: req.user.usn,
      moneyAmount: req.body.moneyAmount,
      idempotencyKey: req.body.idempotencyKey || req.headers['x-idempotency-key'],
      ipAddress: req.ip
    });
    res.status(data.idempotentReplay ? 200 : 201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/payment/verify', async (req, res, next) => {
  try {
    const data = await jpvmService.verifyAndCreditPurchase({
      usn: req.user.usn,
      gatewayOrderId: req.body.gatewayOrderId,
      paymentGatewayReference: req.body.paymentGatewayReference,
      gatewaySignature: req.body.gatewaySignature,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/transfer', async (req, res, next) => {
  try {
    const data = await jpvmService.transferTokens({
      senderUsn: req.user.usn,
      receiverUsn: req.body.receiverUsn || req.body.receiver_usn,
      tokenAmount: req.body.tokenAmount,
      idempotencyKey: req.body.idempotencyKey,
      notes: req.body.notes,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/history', async (req, res, next) => {
  try {
    const data = await jpvmService.getPurchaseHistory(req.user.usn);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

module.exports = router;
