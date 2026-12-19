const { getPool, withTransaction } = require('../../config/db');
const { DISPUTE_STATUS, TRANSACTION_STATUS, JPVM_TX_TYPES } = require('../../config/paymentConfig');
const { AppError } = require('../../middleware/errorMiddleware');
const { requireNonEmptyString } = require('../../utils/validationUtils');
const { recordTransactionLog } = require('../../utils/transactionUtils');
const { ensureWalletExists } = require('../wallet/walletService');

async function createDispute({ raisedByUsn, transactionId, reason, ipAddress = null }) {
  const cleanReason = requireNonEmptyString(reason, 'reason', 1000);

  return withTransaction(async (conn) => {
    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [transactionId]
    );
    if (!txRows.length) throw new AppError('Transaction not found', 404);
    const tx = txRows[0];

    if (tx.sender_usn !== raisedByUsn && tx.receiver_usn !== raisedByUsn) {
      throw new AppError('Forbidden: you are not a party to this transaction', 403);
    }

    const againstUsn = tx.sender_usn === raisedByUsn ? tx.receiver_usn : tx.sender_usn;
    if (!againstUsn) {
      throw new AppError('System transactions cannot be disputed', 400);
    }

    const [existing] = await conn.execute(`SELECT dispute_id FROM disputes WHERE transaction_id = ?`, [transactionId]);
    if (existing.length) throw new AppError('A dispute already exists for this transaction', 409);

    const [ins] = await conn.execute(
      `INSERT INTO disputes (transaction_id, raised_by_usn, against_usn, reason, dispute_status)
       VALUES (?, ?, ?, ?, 'OPEN')`,
      [transactionId, raisedByUsn, againstUsn, cleanReason]
    );

    await conn.execute(
      `UPDATE jpvm_transactions SET transaction_status = 'DISPUTED' WHERE transaction_id = ?`,
      [transactionId]
    );
    if (tx.order_id) {
      await conn.execute(
        `UPDATE orders SET order_status = 'DISPUTED' WHERE order_id = ?`,
        [tx.order_id]
      );
      await conn.execute(
        `UPDATE payment_records SET payment_status = 'DISPUTED' WHERE order_id = ? AND payment_method = 'JPVM'`,
        [tx.order_id]
      );
    }

    await recordTransactionLog(conn, {
      usn: raisedByUsn,
      actorUsn: raisedByUsn,
      actionType: 'DISPUTE_OPENED',
      entityType: 'disputes',
      entityId: ins.insertId,
      details: { transactionId, againstUsn },
      ipAddress
    });

    const [rows] = await conn.execute(`SELECT * FROM disputes WHERE dispute_id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function getMyDisputes(usn) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT d.*, ur.name AS raised_by_name, ua.name AS against_name
     FROM disputes d
     JOIN users ur ON ur.usn = d.raised_by_usn
     JOIN users ua ON ua.usn = d.against_usn
     WHERE d.raised_by_usn = ? OR d.against_usn = ?
     ORDER BY d.created_at DESC`,
    [usn, usn]
  );
  return rows;
}

async function getAllDisputesAdmin() {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT d.*, ur.name AS raised_by_name, ua.name AS against_name, t.token_amount, t.transaction_status
     FROM disputes d
     JOIN users ur ON ur.usn = d.raised_by_usn
     JOIN users ua ON ua.usn = d.against_usn
     JOIN jpvm_transactions t ON t.transaction_id = d.transaction_id
     ORDER BY d.created_at DESC`
  );
  return rows;
}

async function resolveDispute({ adminUsn, disputeId, decision, resolutionNote, ipAddress = null }) {
  if (!['RELEASE', 'REFUND'].includes(decision)) {
    throw new AppError('decision must be RELEASE or REFUND', 400);
  }
  const note = requireNonEmptyString(resolutionNote || `Resolved by admin: ${decision}`, 'resolutionNote', 1000);

  return withTransaction(async (conn) => {
    const [dRows] = await conn.execute(`SELECT * FROM disputes WHERE dispute_id = ? FOR UPDATE`, [disputeId]);
    if (!dRows.length) throw new AppError('Dispute not found', 404);
    const dispute = dRows[0];
    if (!['OPEN', 'UNDER_REVIEW'].includes(dispute.dispute_status)) {
      throw new AppError('Dispute is already resolved', 409);
    }

    const [txRows] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE transaction_id = ? FOR UPDATE`,
      [dispute.transaction_id]
    );
    const tx = txRows[0];

    const newDisputeStatus = decision === 'RELEASE' ? DISPUTE_STATUS.RESOLVED_RELEASE : DISPUTE_STATUS.RESOLVED_REFUND;
    const newTxStatus = decision === 'RELEASE' ? TRANSACTION_STATUS.COMPLETED : TRANSACTION_STATUS.REFUNDED;

    // If funds were locked in sender's locked_balance, release or refund them
    if (tx.sender_usn && tx.receiver_usn && tx.transaction_type === JPVM_TX_TYPES.LOCK) {
      await ensureWalletExists(conn, tx.sender_usn);
      await ensureWalletExists(conn, tx.receiver_usn);
      const [sw] = await conn.execute(`SELECT locked_balance FROM jpvm_wallets WHERE usn = ? FOR UPDATE`, [tx.sender_usn]);
      const locked = Number(sw[0].locked_balance);
      if (locked >= Number(tx.token_amount)) {
        await conn.execute(`UPDATE jpvm_wallets SET locked_balance = locked_balance - ? WHERE usn = ?`, [tx.token_amount, tx.sender_usn]);
        const targetUsn = decision === 'RELEASE' ? tx.receiver_usn : tx.sender_usn;
        await conn.execute(`UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`, [tx.token_amount, targetUsn]);
      }
    }

    await conn.execute(
      `UPDATE disputes SET dispute_status = ?, resolution = ?, resolved_by_usn = ?, resolved_at = CURRENT_TIMESTAMP WHERE dispute_id = ?`,
      [newDisputeStatus, note, adminUsn, disputeId]
    );
    await conn.execute(`UPDATE jpvm_transactions SET transaction_status = ? WHERE transaction_id = ?`, [newTxStatus, tx.transaction_id]);
    if (tx.order_id) {
      if (decision === 'RELEASE') {
        await conn.execute(`UPDATE orders SET order_status = 'COMPLETED' WHERE order_id = ?`, [tx.order_id]);
        await conn.execute(`UPDATE payment_records SET payment_status = 'COMPLETED' WHERE order_id = ? AND payment_method = 'JPVM'`, [tx.order_id]);
      } else {
        await conn.execute(`UPDATE orders SET order_status = 'REFUNDED', payment_status = 'REFUNDED' WHERE order_id = ?`, [tx.order_id]);
        await conn.execute(`UPDATE payment_records SET payment_status = 'REFUNDED' WHERE order_id = ? AND payment_method = 'JPVM'`, [tx.order_id]);
      }
    }

    await recordTransactionLog(conn, {
      usn: tx.sender_usn,
      actorUsn: adminUsn,
      actionType: 'DISPUTE_RESOLVED',
      entityType: 'disputes',
      entityId: disputeId,
      amountTokens: Number(tx.token_amount),
      details: { decision, note },
      ipAddress
    });

    const [fresh] = await conn.execute(`SELECT * FROM disputes WHERE dispute_id = ?`, [disputeId]);
    return fresh[0];
  });
}

module.exports = {
  createDispute,
  getMyDisputes,
  getAllDisputesAdmin,
  resolveDispute
};
