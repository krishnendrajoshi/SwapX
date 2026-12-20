const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { PAYMENT_METHODS, TRANSACTION_STATUS } = require('../../config/paymentConfig');
const { AppError } = require('../../middleware/errorMiddleware');
const { validateUpiId, requireNonEmptyString, assertPositiveMoney } = require('../../utils/validationUtils');
const { recordTransactionLog } = require('../../utils/transactionUtils');
const { generateUpiQrDataUrl } = require('./qrService');

async function upsertUserUpiDetails({ usn, upiId, payeeName, ipAddress = null }) {
  const validUpi = validateUpiId(upiId);
  const validName = requireNonEmptyString(payeeName, 'payeeName', 120);

  return withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO user_payment_details (usn, upi_id, payee_name)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE upi_id = VALUES(upi_id), payee_name = VALUES(payee_name)`,
      [usn, validUpi, validName]
    );
    await conn.execute(`UPDATE users SET upi_id = ? WHERE usn = ?`, [validUpi, usn]);

    await recordTransactionLog(conn, {
      usn,
      actorUsn: usn,
      actionType: 'UPI_DETAILS_SAVED',
      entityType: 'user_payment_details',
      entityId: usn,
      details: { upiId: validUpi, payeeName: validName },
      ipAddress
    });

    const [rows] = await conn.execute(
      `SELECT payment_detail_id, usn, upi_id, payee_name, created_at, updated_at
       FROM user_payment_details WHERE usn = ?`,
      [usn]
    );
    const qr = await generateUpiQrDataUrl({
      upiId: rows[0].upi_id,
      payeeName: rows[0].payee_name,
      note: 'SwapX Direct UPI'
    });
    return { ...rows[0], ...qr };
  });
}

async function getUserUpiDetails(usn) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT payment_detail_id, usn, upi_id, payee_name, created_at, updated_at
     FROM user_payment_details WHERE usn = ?`,
    [usn]
  );
  if (!rows.length) return null;
  const qr = await generateUpiQrDataUrl({
    upiId: rows[0].upi_id,
    payeeName: rows[0].payee_name,
    note: 'SwapX Direct UPI'
  });
  return { ...rows[0], ...qr };
}

/**
 * Generates a UPI QR for a specific order (never trusts frontend amount).
 */
async function generateOrderUpiQr({ buyerUsn, orderId, ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [orderRows] = await conn.execute(
      `SELECT o.*, u.name AS seller_name, COALESCE(sp.upi_id, u.upi_id) AS seller_upi
       FROM orders o
       JOIN users u ON u.usn = o.seller_usn
       LEFT JOIN seller_profiles sp ON sp.usn = o.seller_usn
       WHERE o.order_id = ? FOR UPDATE`,
      [orderId]
    );
    if (!orderRows.length) throw new AppError('Order not found', 404);
    const order = orderRows[0];
    if (order.buyer_usn !== buyerUsn) throw new AppError('Forbidden', 403);

    const upiId = order.seller_upi;
    if (!upiId) throw new AppError('Seller has not registered a UPI ID', 400, 'PAYEE_UPI_NOT_FOUND');

    const validAmount = assertPositiveMoney(order.total_amount, 'total_amount');

    const [existingPayment] = await conn.execute(
      `SELECT * FROM payment_records
       WHERE order_id = ? AND payment_method = 'UPI' AND payment_status = 'PAYMENT_PENDING'
       ORDER BY payment_id DESC LIMIT 1 FOR UPDATE`,
      [orderId]
    );

    const paymentReference = existingPayment.length
      ? existingPayment[0].payment_reference
      : `SWPX-UPI-${uuidv4().replace(/-/g, '').slice(0, 14).toUpperCase()}`;

    const { upiUri, qrDataUrl } = await generateUpiQrDataUrl({
      upiId,
      payeeName: order.seller_name,
      amountInr: validAmount,
      transactionRef: paymentReference,
      note: `SwapX Order #${orderId}`
    });

    let paymentId;
    if (existingPayment.length) {
      paymentId = existingPayment[0].payment_id;
      await conn.execute(
        `UPDATE payment_records SET upi_id = ?, upi_uri = ? WHERE payment_id = ?`,
        [upiId, upiUri, paymentId]
      );
    } else {
      const [ins] = await conn.execute(
        `INSERT INTO payment_records
          (buyer_usn, payee_usn, order_id, payment_method, payment_amount, payment_reference, upi_id, upi_uri, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          buyerUsn,
          order.seller_usn,
          orderId,
          PAYMENT_METHODS.UPI,
          validAmount,
          paymentReference,
          upiId,
          upiUri,
          TRANSACTION_STATUS.PAYMENT_PENDING
        ]
      );
      paymentId = ins.insertId;
    }

    await recordTransactionLog(conn, {
      usn: buyerUsn,
      actorUsn: buyerUsn,
      actionType: 'UPI_QR_GENERATED',
      entityType: 'payment_records',
      entityId: paymentId,
      amountInr: validAmount,
      details: { orderId, paymentReference },
      ipAddress
    });

    return {
      paymentId,
      paymentReference,
      upiId,
      upiUri,
      qrDataUrl,
      paymentStatus: TRANSACTION_STATUS.PAYMENT_PENDING
    };
  });
}

/**
 * Submits a buyer's UTR/UPI reference. Keeps status as PAYMENT_VERIFICATION_PENDING (never auto-confirms).
 */
async function submitUpiReference({ buyerUsn, paymentId, providerReference, ipAddress = null }) {
  const ref = requireNonEmptyString(providerReference, 'providerReference', 128);
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM payment_records WHERE payment_id = ? FOR UPDATE`, [paymentId]);
    if (!rows.length) throw new AppError('Payment record not found', 404);
    const pr = rows[0];
    if (pr.buyer_usn !== buyerUsn) throw new AppError('Forbidden', 403);
    if (pr.payment_status !== TRANSACTION_STATUS.PAYMENT_PENDING) {
      throw new AppError(`Cannot submit reference in status ${pr.payment_status}`, 409);
    }

    await conn.execute(
      `UPDATE payment_records
       SET provider_reference = ?, payment_status = ?
       WHERE payment_id = ?`,
      [ref, TRANSACTION_STATUS.PAYMENT_VERIFICATION_PENDING, paymentId]
    );

    if (pr.order_id) {
      await conn.execute(
        `UPDATE orders SET upi_ref = ?, payment_status = 'VERIFICATION_PENDING' WHERE order_id = ?`,
        [ref, pr.order_id]
      );
    }

    await recordTransactionLog(conn, {
      usn: buyerUsn,
      actorUsn: buyerUsn,
      actionType: 'UPI_REFERENCE_SUBMITTED',
      entityType: 'payment_records',
      entityId: paymentId,
      details: { providerReference: ref },
      ipAddress
    });

    return { paymentId, paymentStatus: TRANSACTION_STATUS.PAYMENT_VERIFICATION_PENDING, providerReference: ref };
  });
}

/**
 * Only the payee (seller) or an admin can confirm receipt of a direct UPI payment.
 */
async function confirmUpiPayment({ actorUsn, isAdmin = false, paymentId, ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM payment_records WHERE payment_id = ? FOR UPDATE`, [paymentId]);
    if (!rows.length) throw new AppError('Payment record not found', 404);
    const pr = rows[0];

    if (!isAdmin && pr.payee_usn !== actorUsn) {
      throw new AppError('Forbidden: only the payee or an admin can verify UPI receipt', 403);
    }
    if (!['PAYMENT_PENDING', 'PAYMENT_VERIFICATION_PENDING'].includes(pr.payment_status)) {
      throw new AppError(`Payment already in status ${pr.payment_status}`, 409);
    }

    await conn.execute(
      `UPDATE payment_records SET payment_status = 'PAYMENT_COMPLETED' WHERE payment_id = ?`,
      [paymentId]
    );

    if (pr.order_id) {
      await conn.execute(
        `UPDATE orders
         SET payment_status = 'VERIFIED',
             order_status = CASE WHEN order_status IN ('CREATED', 'PAYMENT_PENDING') THEN 'HANDOVER_PENDING' ELSE order_status END
         WHERE order_id = ?`,
        [pr.order_id]
      );
    }

    await recordTransactionLog(conn, {
      usn: pr.buyer_usn,
      actorUsn,
      actionType: 'UPI_PAYMENT_VERIFIED',
      entityType: 'payment_records',
      entityId: paymentId,
      amountInr: Number(pr.payment_amount),
      ipAddress
    });

    return { paymentId, paymentStatus: 'PAYMENT_COMPLETED' };
  });
}

async function getMyUpiPayments(usn) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT pr.*, ub.name AS buyer_name, up.name AS payee_name
     FROM payment_records pr
     JOIN users ub ON ub.usn = pr.buyer_usn
     JOIN users up ON up.usn = pr.payee_usn
     WHERE (pr.buyer_usn = ? OR pr.payee_usn = ?) AND pr.payment_method = 'UPI'
     ORDER BY pr.created_at DESC`,
    [usn, usn]
  );
  return rows;
}

module.exports = {
  upsertUserUpiDetails,
  getUserUpiDetails,
  generateOrderUpiQr,
  submitUpiReference,
  confirmUpiPayment,
  getMyUpiPayments
};
