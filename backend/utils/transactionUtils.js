const { getPaymentConfig } = require('../config/paymentConfig');

function calculateTokensFromInr(amountInr) {
  const { jpvm } = getPaymentConfig();
  return Math.round(Number(amountInr) * jpvm.tokensPerInr);
}

async function recordTransactionLog(conn, {
  usn = null,
  actorUsn = null,
  actionType,
  entityType,
  entityId = null,
  amountTokens = null,
  amountInr = null,
  details = null,
  ipAddress = null
}) {
  await conn.execute(
    `INSERT INTO transaction_logs
      (usn, actor_usn, action_type, entity_type, entity_id, amount_tokens, amount_inr, details, ip_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      usn,
      actorUsn,
      actionType,
      entityType,
      entityId !== null ? String(entityId) : null,
      amountTokens,
      amountInr,
      details ? JSON.stringify(details) : null,
      ipAddress
    ]
  );
}

module.exports = {
  calculateTokensFromInr,
  recordTransactionLog
};
