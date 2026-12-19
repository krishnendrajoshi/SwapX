const { getPool, withTransaction } = require('../../config/db');
const { getPaymentConfig, JPVM_TX_TYPES, TRANSACTION_STATUS } = require('../../config/paymentConfig');
const { AppError } = require('../../middleware/errorMiddleware');

async function ensureWalletExists(conn, usn) {
  await conn.execute(
    `INSERT IGNORE INTO jpvm_wallets (usn, available_balance, locked_balance, starter_grant_claimed)
     VALUES (?, 0, 0, 0)`,
    [usn]
  );
}

/**
 * Grants the 50-token starter grant exactly once per eligible user.
 * Protected by both starter_grant_claimed flag and UNIQUE idempotency_key.
 */
async function grantStarterTokensOnce(conn, usn) {
  const { starterGrantTokens } = getPaymentConfig();
  await ensureWalletExists(conn, usn);

  const [walletRows] = await conn.execute(
    `SELECT wallet_id, available_balance, starter_grant_claimed
     FROM jpvm_wallets WHERE usn = ? FOR UPDATE`,
    [usn]
  );

  if (!walletRows.length || walletRows[0].starter_grant_claimed) {
    return false;
  }

  const idempotencyKey = `STARTER_GRANT_${usn}`;
  const [txInsert] = await conn.execute(
    `INSERT IGNORE INTO jpvm_transactions
      (sender_usn, receiver_usn, transaction_type, token_amount, transaction_status, idempotency_key, notes)
     VALUES (NULL, ?, ?, ?, ?, ?, ?)`,
    [
      usn,
      JPVM_TX_TYPES.STARTER_GRANT,
      starterGrantTokens,
      TRANSACTION_STATUS.COMPLETED,
      idempotencyKey,
      `Welcome ${starterGrantTokens}-token starter grant`
    ]
  );

  if (txInsert.affectedRows === 1) {
    await conn.execute(
      `UPDATE jpvm_wallets
       SET available_balance = available_balance + ?, starter_grant_claimed = 1
       WHERE usn = ?`,
      [starterGrantTokens, usn]
    );
    return true;
  }

  return false;
}

async function getWalletBalance(usn) {
  const pool = getPool();
  await ensureWalletExists(pool, usn);
  let [rows] = await pool.execute(
    `SELECT wallet_id, usn, available_balance, locked_balance, starter_grant_claimed, created_at, updated_at
     FROM jpvm_wallets WHERE usn = ?`,
    [usn]
  );
  if (!rows.length) {
    throw new AppError('Wallet not found', 404);
  }
  if (!rows[0].starter_grant_claimed) {
    const granted = await withTransaction((conn) => grantStarterTokensOnce(conn, usn));
    if (granted) {
      [rows] = await pool.execute(
        `SELECT wallet_id, usn, available_balance, locked_balance, starter_grant_claimed, created_at, updated_at
         FROM jpvm_wallets WHERE usn = ?`,
        [usn]
      );
    }
  }
  return rows[0];
}

async function getWalletSummary(usn) {
  const pool = getPool();
  const wallet = await getWalletBalance(usn);
  const { jpvm } = getPaymentConfig();

  const [purchasedRows] = await pool.execute(
    `SELECT COALESCE(SUM(token_amount), 0) AS total_purchased
     FROM jpvm_purchases WHERE usn = ? AND payment_status = 'VERIFIED'`,
    [usn]
  );

  const [receivedRows] = await pool.execute(
    `SELECT COALESCE(SUM(token_amount), 0) AS total_received
     FROM jpvm_transactions
     WHERE receiver_usn = ?
       AND transaction_status = 'COMPLETED'
       AND transaction_type IN ('STARTER_GRANT', 'PURCHASE', 'LOCK', 'RELEASE', 'TRANSFER', 'REFUND')`,
    [usn]
  );

  const [spentRows] = await pool.execute(
    `SELECT COALESCE(SUM(token_amount), 0) AS total_spent
     FROM jpvm_transactions
     WHERE sender_usn = ?
       AND transaction_status IN ('AWAITING_DELIVERY', 'AWAITING_BUYER_CONFIRMATION', 'COMPLETED', 'DISPUTED')
       AND transaction_type IN ('LOCK', 'TRANSFER')`,
    [usn]
  );

  const available = Number(wallet.available_balance);
  const locked = Number(wallet.locked_balance);
  const totalReceived = Number(receivedRows[0].total_received || 0);
  const totalSpent = Number(spentRows[0].total_spent || 0);

  return {
    walletId: wallet.wallet_id,
    usn: wallet.usn,
    availableBalance: available,
    lockedBalance: locked,
    balance: available,
    total_received: totalReceived,
    total_spent: totalSpent,
    totalPurchased: Number(purchasedRows[0].total_purchased || 0),
    totalReceived,
    totalSpent,
    conversionRate: jpvm.tokensPerInr,
    starterGrantClaimed: Boolean(wallet.starter_grant_claimed),
    updatedAt: wallet.updated_at
  };
}

async function getWalletTransactions(usn, filter = 'all') {
  const pool = getPool();
  let whereClause = '(t.sender_usn = ? OR t.receiver_usn = ?)';
  const params = [usn, usn];

  switch (filter) {
    case 'purchased':
      whereClause = 't.receiver_usn = ? AND t.transaction_type = "PURCHASE"';
      params.length = 0;
      params.push(usn);
      break;
    case 'sent':
      whereClause = 't.sender_usn = ? AND t.transaction_type IN ("LOCK", "TRANSFER")';
      params.length = 0;
      params.push(usn);
      break;
    case 'received':
      whereClause = 't.receiver_usn = ? AND t.transaction_status = "COMPLETED" AND t.transaction_type IN ("STARTER_GRANT", "LOCK", "RELEASE", "TRANSFER", "REFUND")';
      params.length = 0;
      params.push(usn);
      break;
    case 'locked':
      whereClause = '(t.sender_usn = ? OR t.receiver_usn = ?) AND t.transaction_status IN ("AWAITING_DELIVERY", "AWAITING_BUYER_CONFIRMATION", "DISPUTED")';
      break;
    case 'refunded':
      whereClause = '(t.sender_usn = ? OR t.receiver_usn = ?) AND t.transaction_status = "REFUNDED"';
      break;
    default:
      break;
  }

  const [rows] = await pool.execute(
    `SELECT t.*, s.name AS sender_name, r.name AS receiver_name
     FROM jpvm_transactions t
     LEFT JOIN users s ON s.usn = t.sender_usn
     LEFT JOIN users r ON r.usn = t.receiver_usn
     WHERE ${whereClause}
     ORDER BY t.created_at DESC, t.transaction_id DESC
     LIMIT 100`,
    params
  );

  const summary = await getWalletSummary(usn);
  let runningBalance = summary.availableBalance;

  return rows.map((tx) => {
    const isCredit = tx.receiver_usn === usn && tx.sender_usn !== usn;
    const item = {
      ...tx,
      type: isCredit ? 'credit' : 'debit',
      amount: Number(tx.token_amount),
      description: tx.notes || `${tx.transaction_type} (${tx.transaction_status})`,
      balance_after: runningBalance
    };
    if (tx.transaction_status === 'COMPLETED') {
      runningBalance = isCredit
        ? runningBalance - Number(tx.token_amount)
        : runningBalance + Number(tx.token_amount);
    }
    return item;
  });
}

async function getAllWalletsAdmin() {
  const pool = getPool();
  const [rows] = await pool.execute(
    `SELECT w.wallet_id, w.usn, w.available_balance, w.locked_balance, w.starter_grant_claimed,
            w.updated_at, u.name, u.email, u.is_seller, u.is_tutor, u.is_admin
     FROM jpvm_wallets w
     JOIN users u ON u.usn = w.usn
     ORDER BY w.wallet_id ASC`
  );
  return rows;
}

module.exports = {
  ensureWalletExists,
  grantStarterTokensOnce,
  getWalletBalance,
  getWalletSummary,
  getWalletTransactions,
  getAllWalletsAdmin
};
