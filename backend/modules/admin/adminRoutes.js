const express = require('express');
const { pool, withTransaction } = require('../../config/db');
const { requireAuth, requireAdmin } = require('../../middleware/authMiddleware');
const walletService = require('../wallet/walletService');
const disputeService = require('../payments/disputeService');
const { assertPositiveInt } = require('../../utils/validationUtils');
const { recordTransactionLog } = require('../../utils/transactionUtils');

const router = express.Router();

router.use(requireAuth);
router.use(requireAdmin);

router.get('/students', async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT usn, id, email, name, semester, dept, is_buyer, is_seller, is_tutor, is_admin, trust_score, is_active, created_at
       FROM users ORDER BY created_at DESC`
    );
    res.json({ success: true, data: rows });
  } catch (err) { next(err); }
});

router.patch('/students/:usn/trust-score', async (req, res, next) => {
  try {
    const targetUsn = String(req.params.usn).trim().toUpperCase();
    const score = Number(req.body.trustScore);
    if (!Number.isInteger(score) || score < -1000 || score > 10000) {
      return res.status(400).json({ success: false, error: 'Invalid trustScore integer' });
    }

    const updated = await withTransaction(async (conn) => {
      const [rows] = await conn.execute(`SELECT usn, trust_score FROM users WHERE usn = ? FOR UPDATE`, [targetUsn]);
      if (!rows.length) return null;
      await conn.execute(`UPDATE users SET trust_score = ? WHERE usn = ?`, [score, targetUsn]);
      await recordTransactionLog(conn, {
        usn: targetUsn,
        actorUsn: req.user.usn,
        actionType: 'ADMIN_TRUST_SCORE_UPDATED',
        entityType: 'users',
        entityId: targetUsn,
        details: { oldScore: rows[0].trust_score, newScore: score },
        ipAddress: req.ip
      });
      return { usn: targetUsn, trust_score: score };
    });

    if (!updated) return res.status(404).json({ success: false, error: 'Student not found' });
    res.json({ success: true, data: updated });
  } catch (err) { next(err); }
});

router.get('/wallets', async (req, res, next) => {
  try {
    const data = await walletService.getAllWalletsAdmin();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/transactions', async (req, res, next) => {
  try {
    const [jpvmTransactions] = await pool.execute(
      `SELECT t.*, s.name AS sender_name, r.name AS receiver_name
       FROM jpvm_transactions t
       LEFT JOIN users s ON s.usn = t.sender_usn
       LEFT JOIN users r ON r.usn = t.receiver_usn
       ORDER BY t.created_at DESC LIMIT 200`
    );
    const [upiPayments] = await pool.execute(
      `SELECT pr.*, ub.name AS buyer_name, up.name AS payee_name
       FROM payment_records pr
       JOIN users ub ON ub.usn = pr.buyer_usn
       JOIN users up ON up.usn = pr.payee_usn
       ORDER BY pr.created_at DESC LIMIT 200`
    );
    res.json({ success: true, data: { jpvmTransactions, upiPayments } });
  } catch (err) { next(err); }
});

router.get('/disputes', async (req, res, next) => {
  try {
    const data = await disputeService.getAllDisputesAdmin();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/disputes/:disputeId/resolve', async (req, res, next) => {
  try {
    const disputeId = assertPositiveInt(req.params.disputeId, 'disputeId');
    const data = await disputeService.resolveDispute({
      adminUsn: req.user.usn,
      disputeId,
      decision: req.body.decision,
      resolutionNote: req.body.resolutionNote,
      ipAddress: req.ip
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/logs', async (req, res, next) => {
  try {
    const [logs] = await pool.execute(
      `SELECT l.*, u.name AS user_name, a.name AS actor_name
       FROM transaction_logs l
       LEFT JOIN users u ON u.usn = l.usn
       LEFT JOIN users a ON a.usn = l.actor_usn
       ORDER BY l.created_at DESC LIMIT 200`
    );
    res.json({ success: true, data: logs });
  } catch (err) { next(err); }
});

module.exports = router;
