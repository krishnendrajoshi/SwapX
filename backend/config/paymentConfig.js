const PAYMENT_METHODS = Object.freeze({
  JPVM: 'JPVM',
  UPI: 'UPI',
  COD: 'COD'
});

const TRANSACTION_STATUS = Object.freeze({
  PAYMENT_PENDING: 'PAYMENT_PENDING',
  PAYMENT_VERIFICATION_PENDING: 'PAYMENT_VERIFICATION_PENDING',
  PAYMENT_COMPLETED: 'PAYMENT_COMPLETED',
  AWAITING_DELIVERY: 'AWAITING_DELIVERY',
  AWAITING_BUYER_CONFIRMATION: 'AWAITING_BUYER_CONFIRMATION',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  DISPUTED: 'DISPUTED',
  REFUNDED: 'REFUNDED'
});

const JPVM_TX_TYPES = Object.freeze({
  STARTER_GRANT: 'STARTER_GRANT',
  PURCHASE: 'PURCHASE',
  LOCK: 'LOCK',
  RELEASE: 'RELEASE',
  REFUND: 'REFUND',
  TRANSFER: 'TRANSFER'
});

const DISPUTE_STATUS = Object.freeze({
  OPEN: 'OPEN',
  UNDER_REVIEW: 'UNDER_REVIEW',
  RESOLVED_RELEASE: 'RESOLVED_RELEASE',
  RESOLVED_REFUND: 'RESOLVED_REFUND'
});

function getPaymentConfig() {
  const tokensPerInr = Number(process.env.JPVM_TOKENS_PER_INR || 1);
  if (!Number.isInteger(tokensPerInr) || tokensPerInr <= 0) {
    throw new Error('JPVM_TOKENS_PER_INR must be a positive integer');
  }

  return {
    starterGrantTokens: Number(process.env.STARTER_GRANT_TOKENS || 50),
    jpvm: {
      tokensPerInr,
      minPurchaseInr: Number(process.env.JPVM_MIN_PURCHASE_INR || 10),
      maxPurchaseInr: Number(process.env.JPVM_MAX_PURCHASE_INR || 50000),
      demoPurchasesEnabled:
        String(process.env.JPVM_DEMO_PURCHASES_ENABLED || '').toLowerCase() === 'true' ||
        String(process.env.DEMO_TOKEN_PURCHASES || '').toLowerCase() === 'true'
    },
    gateway: {
      provider: process.env.PAYMENT_GATEWAY_PROVIDER || 'razorpay',
      keyId: process.env.PAYMENT_GATEWAY_KEY_ID || '',
      keySecret: process.env.PAYMENT_GATEWAY_KEY_SECRET || '',
      webhookSecret: process.env.PAYMENT_GATEWAY_WEBHOOK_SECRET || '',
      isConfigured() {
        return Boolean(this.keyId && this.keySecret);
      }
    },
    upiVerification: {
      provider: process.env.UPI_VERIFICATION_PROVIDER || 'none',
      apiKey: process.env.UPI_VERIFICATION_API_KEY || '',
      webhookSecret: process.env.UPI_VERIFICATION_WEBHOOK_SECRET || '',
      isConfigured() {
        return Boolean(this.provider && this.provider !== 'none' && this.apiKey);
      }
    }
  };
}

module.exports = {
  PAYMENT_METHODS,
  TRANSACTION_STATUS,
  JPVM_TX_TYPES,
  DISPUTE_STATUS,
  getPaymentConfig
};
