const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getPool, withTransaction } = require('../../config/db');
const { getPaymentConfig, JPVM_TX_TYPES, TRANSACTION_STATUS } = require('../../config/paymentConfig');
const { AppError } = require('../../middleware/errorMiddleware');
const { assertPositiveInt, assertPositiveMoney, requireNonEmptyString } = require('../../utils/validationUtils');
const { calculateTokensFromInr, recordTransactionLog } = require('../../utils/transactionUtils');
const { ensureWalletExists } = require('../wallet/walletService');

function verifyGatewaySignature({ gatewayOrderId, paymentGatewayReference, gatewaySignature }) {
  const { gateway } = getPaymentConfig();
  if (!gateway.isConfigured()) {
    throw new AppError(
      'Payment gateway credentials are not configured on the server. Purchase remains pending verification.',
      503,
      'GATEWAY_NOT_CONFIGURED'
    );
  }
  if (!gatewaySignature || !paymentGatewayReference || !gatewayOrderId) {
    throw new AppError('Missing gatewayOrderId, paymentGatewayReference, or gatewaySignature', 400);
  }
  const expected = crypto
    .createHmac('sha256', gateway.keySecret)
    .update(`${gatewayOrderId}|${paymentGatewayReference}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(String(gatewaySignature), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    throw new AppError('Payment gateway signature verification failed', 400, 'INVALID_GATEWAY_SIGNATURE');
  }
  return true;
}

async function initiateTokenPurchase({ usn, moneyAmount, idempotencyKey, ipAddress = null }) {
  const amountInr = assertPositiveMoney(moneyAmount, 'moneyAmount');
  const { jpvm, gateway } = getPaymentConfig();

  if (amountInr < jpvm.minPurchaseInr || amountInr > jpvm.maxPurchaseInr) {
    throw new AppError(`Purchase amount must be between ₹${jpvm.minPurchaseInr} and ₹${jpvm.maxPurchaseInr}`, 400);
  }

  const key = idempotencyKey
    ? requireNonEmptyString(idempotencyKey, 'idempotencyKey', 128)
    : `jpvm_pur_${usn}_${uuidv4()}`;

  const tokenAmount = calculateTokensFromInr(amountInr);
  const gatewayOrderId = `order_jpvm_${uuidv4().replace(/-/g, '').slice(0, 20)}`;

  return withTransaction(async (conn) => {
    await ensureWalletExists(conn, usn);

    const [existing] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE idempotency_key = ? LIMIT 1`,
      [key]
    );
    if (existing.length) {
      return {
        ...existing[0],
        gatewayConfigured: gateway.isConfigured(),
        idempotentReplay: true
      };
    }

    const [ins] = await conn.execute(
      `INSERT INTO jpvm_purchases
        (usn, money_amount, token_amount, conversion_rate, gateway_order_id, idempotency_key, payment_status)
       VALUES (?, ?, ?, ?, ?, ?, 'CREATED')`,
      [usn, amountInr, tokenAmount, jpvm.tokensPerInr, gatewayOrderId, key]
    );

    await recordTransactionLog(conn, {
      usn,
      actorUsn: usn,
      actionType: 'JPVM_PURCHASE_CREATED',
      entityType: 'jpvm_purchases',
      entityId: ins.insertId,
      amountTokens: tokenAmount,
      amountInr,
      details: { gatewayOrderId },
      ipAddress
    });

    const [rows] = await conn.execute(`SELECT * FROM jpvm_purchases WHERE purchase_id = ?`, [ins.insertId]);
    return {
      ...rows[0],
      gatewayConfigured: gateway.isConfigured(),
      idempotentReplay: false
    };
  });
}

async function verifyAndCreditPurchase({ usn, gatewayOrderId, paymentGatewayReference, gatewaySignature, ipAddress = null }) {
  verifyGatewaySignature({ gatewayOrderId, paymentGatewayReference, gatewaySignature });

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE gateway_order_id = ? FOR UPDATE`,
      [gatewayOrderId]
    );
    if (!rows.length) throw new AppError('Purchase order not found', 404);

    const purchase = rows[0];
    if (purchase.usn !== usn) throw new AppError('Forbidden', 403);
    if (purchase.payment_status === 'VERIFIED') {
      return { purchase, idempotentReplay: true };
    }

    await ensureWalletExists(conn, usn);
    await conn.execute(
      `UPDATE jpvm_purchases
       SET payment_status = 'VERIFIED', payment_gateway_reference = ?
       WHERE purchase_id = ?`,
      [paymentGatewayReference, purchase.purchase_id]
    );

    await conn.execute(
      `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`,
      [purchase.token_amount, usn]
    );

    await conn.execute(
      `INSERT INTO jpvm_transactions
        (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, idempotency_key, notes)
       VALUES (NULL, ?, ?, ?, ?, ?, ?)`,
      [
        usn,
        JPVM_TX_TYPES.PURCHASE,
        purchase.token_amount,
        TRANSACTION_STATUS.COMPLETED,
        `PURCHASE_${purchase.gateway_order_id}`,
        `Purchased ${purchase.token_amount} tokens (₹${purchase.money_amount})`
      ]
    );

    await recordTransactionLog(conn, {
      usn,
      actorUsn: usn,
      actionType: 'JPVM_PURCHASE_VERIFIED',
      entityType: 'jpvm_purchases',
      entityId: purchase.purchase_id,
      amountTokens: purchase.token_amount,
      amountInr: Number(purchase.money_amount),
      ipAddress
    });

    const [fresh] = await conn.execute(`SELECT * FROM jpvm_purchases WHERE purchase_id = ?`, [purchase.purchase_id]);
    return { purchase: fresh[0], idempotentReplay: false };
  });
}

/**
 * Atomic P2P JPVM token transfer (with idempotency and row-level locking).
 */
async function transferTokens({ senderUsn, receiverUsn, tokenAmount, idempotencyKey, notes = null, ipAddress = null }) {
  const amount = assertPositiveInt(tokenAmount, 'tokenAmount');
  const cleanReceiver = requireNonEmptyString(receiverUsn, 'receiverUsn', 15).toUpperCase();
  if (senderUsn === cleanReceiver) {
    throw new AppError('Cannot transfer tokens to yourself', 400);
  }
  const key = idempotencyKey
    ? requireNonEmptyString(idempotencyKey, 'idempotencyKey', 128)
    : `tx_${senderUsn}_${uuidv4()}`;

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT * FROM jpvm_transactions WHERE idempotency_key = ? LIMIT 1`,
      [key]
    );
    if (existing.length) {
      return { transaction: existing[0], idempotentReplay: true };
    }

    const [recvRows] = await conn.execute(`SELECT usn FROM users WHERE usn = ?`, [cleanReceiver]);
    if (!recvRows.length) throw new AppError('Recipient USN not found', 404);

    await ensureWalletExists(conn, senderUsn);
    await ensureWalletExists(conn, cleanReceiver);

    // Lock wallets in deterministic USN order to avoid deadlocks
    const ordered = [senderUsn, cleanReceiver].sort();
    await conn.execute(`SELECT usn FROM jpvm_wallets WHERE usn IN (?, ?) ORDER BY usn ASC FOR UPDATE`, ordered);

    const [senderWallet] = await conn.execute(`SELECT available_balance FROM jpvm_wallets WHERE usn = ?`, [senderUsn]);
    if (Number(senderWallet[0].available_balance) < amount) {
      throw new AppError('Insufficient token balance', 400, 'INSUFFICIENT_BALANCE');
    }

    await conn.execute(`UPDATE jpvm_wallets SET available_balance = available_balance - ? WHERE usn = ?`, [amount, senderUsn]);
    await conn.execute(`UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`, [amount, cleanReceiver]);

    const [ins] = await conn.execute(
      `INSERT INTO jpvm_transactions
        (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, idempotency_key, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [senderUsn, cleanReceiver, JPVM_TX_TYPES.TRANSFER, amount, TRANSACTION_STATUS.COMPLETED, key, notes || `Token transfer to ${cleanReceiver}`]
    );

    await recordTransactionLog(conn, {
      usn: senderUsn,
      actorUsn: senderUsn,
      actionType: 'JPVM_TRANSFER',
      entityType: 'jpvm_transactions',
      entityId: ins.insertId,
      amountTokens: amount,
      details: { receiverUsn: cleanReceiver },
      ipAddress
    });

    const [fresh] = await conn.execute(`SELECT * FROM jpvm_transactions WHERE transaction_id = ?`, [ins.insertId]);
    return { transaction: fresh[0], idempotentReplay: false };
  });
}

async function demoTokenPurchase({ usn, moneyAmount, idempotencyKey, ipAddress = null }) {
  const { jpvm } = getPaymentConfig();
  if (!jpvm.demoPurchasesEnabled) {
    throw new AppError('Demo token purchases are disabled on this server.', 403, 'DEMO_MODE_DISABLED');
  }

  const amountInr = assertPositiveMoney(moneyAmount, 'moneyAmount');
  if (amountInr < jpvm.minPurchaseInr || amountInr > jpvm.maxPurchaseInr) {
    throw new AppError(`Purchase amount must be between ₹${jpvm.minPurchaseInr} and ₹${jpvm.maxPurchaseInr}`, 400);
  }

  const key = idempotencyKey
    ? requireNonEmptyString(idempotencyKey, 'idempotencyKey', 128)
    : `jpvm_demo_${usn}_${uuidv4()}`;

  const tokenAmount = calculateTokensFromInr(amountInr);
  const demoReference = `DEMO_${uuidv4().replace(/-/g, '').slice(0, 16).toUpperCase()}`;

  return withTransaction(async (conn) => {
    await ensureWalletExists(conn, usn);

    const [existing] = await conn.execute(
      `SELECT * FROM jpvm_purchases WHERE idempotency_key = ? LIMIT 1 FOR UPDATE`,
      [key]
    );
    if (existing.length) {
      if (existing[0].usn !== usn) {
        throw new AppError('Idempotency key conflict', 409, 'IDEMPOTENCY_CONFLICT');
      }
      return {
        ...existing[0],
        paymentType: 'DEMO PURCHASE',
        idempotentReplay: true
      };
    }

    const [ins] = await conn.execute(
      `INSERT INTO jpvm_purchases
        (usn, money_amount, token_amount, conversion_rate, gateway_order_id, payment_gateway_reference, idempotency_key, payment_status, gateway_payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'VERIFIED', ?)`,
      [
        usn,
        amountInr,
        tokenAmount,
        jpvm.tokensPerInr,
        demoReference,
        demoReference,
        key,
        JSON.stringify({ mode: 'DEMO', paymentType: 'DEMO PURCHASE' })
      ]
    );

    await conn.execute(
      `UPDATE jpvm_wallets SET available_balance = available_balance + ? WHERE usn = ?`,
      [tokenAmount, usn]
    );

    await conn.execute(
      `INSERT INTO jpvm_transactions
        (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, idempotency_key, notes)
       VALUES (NULL, ?, ?, ?, ?, ?, ?)`,
      [
        usn,
        JPVM_TX_TYPES.PURCHASE,
        tokenAmount,
        TRANSACTION_STATUS.COMPLETED,
        `DEMO_PUR_${key}`,
        `DEMO PURCHASE: ${tokenAmount} tokens for ₹${amountInr}`
      ]
    );

    await recordTransactionLog(conn, {
      usn,
      actorUsn: usn,
      actionType: 'JPVM_DEMO_PURCHASE_COMPLETED',
      entityType: 'jpvm_purchases',
      entityId: ins.insertId,
      amountTokens: tokenAmount,
      amountInr,
      details: { mode: 'DEMO', demoReference, paymentType: 'DEMO PURCHASE' },
      ipAddress
    });

    const [rows] = await conn.execute(`SELECT * FROM jpvm_purchases WHERE purchase_id = ?`, [ins.insertId]);
    return {
      ...rows[0],
      paymentType: 'DEMO PURCHASE',
      idempotentReplay: false
    };
  });
}

async function getPurchaseHistory(usn) {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT * FROM jpvm_purchases WHERE usn = ? ORDER BY created_at DESC`,
    [usn]
  );
  return rows.map((row) => {
    const isDemo = Boolean(
      (row.gateway_order_id && String(row.gateway_order_id).startsWith('DEMO_')) ||
      (row.payment_gateway_reference && String(row.payment_gateway_reference).startsWith('DEMO_'))
    );
    return {
      ...row,
      payment_type: isDemo ? 'DEMO PURCHASE' : 'GATEWAY'
    };
  });
}

module.exports = {
  initiateTokenPurchase,
  verifyAndCreditPurchase,
  demoTokenPurchase,
  transferTokens,
  getPurchaseHistory
};
