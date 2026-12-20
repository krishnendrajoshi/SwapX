const walletService = require('./walletService');

async function getWallet(req, res, next) {
  try {
    const filter = req.query.filter || 'all';
    const [wallet, transactions] = await Promise.all([
      walletService.getWalletSummary(req.user.usn),
      walletService.getWalletTransactions(req.user.usn, filter)
    ]);
    res.json({
      success: true,
      wallet,
      transactions,
      data: { wallet, transactions }
    });
  } catch (err) {
    next(err);
  }
}

async function getBalance(req, res, next) {
  try {
    const balance = await walletService.getWalletSummary(req.user.usn);
    res.json({ success: true, data: balance, wallet: balance });
  } catch (err) {
    next(err);
  }
}

async function getTransactions(req, res, next) {
  try {
    const filter = req.query.filter || 'all';
    const transactions = await walletService.getWalletTransactions(req.user.usn, filter);
    res.json({ success: true, data: transactions, transactions });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getWallet,
  getBalance,
  getTransactions
};
